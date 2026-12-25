// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Plane } from './capture';
import { CONTRAST_FLOOR, STRAND_FITS, strandDetail, strandKernels, strandLuma, strandMix, strandPixel, strandScales, strandTensor, strandWeights } from './strands';

const plane = (w: number, h: number, f: (i: number, j: number) => number): Plane => ({
  w, h, data: Float64Array.from({ length: w * h }, (_, k) => f(k % w, Math.floor(k / w))),
});
const rms = (p: Plane, x0: number, x1: number, y0: number, y1: number) => {
  let s = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += p.data[y * p.w + x] ** 2; n++; }
  return Math.sqrt(s / n);
};

describe('strand detail', () => {
  it('has sampled kernels with the derivative moments', () => {
    for (const s of [0.5, 1.1, 2.8]) {
      const { r, g, d1, d2 } = strandKernels(s);
      let sg = g[0], m1 = 0, sd2 = d2[0], m2 = 0;
      for (let x = 1; x <= r; x++) { sg += 2 * g[x]; m1 += 2 * x * d1[x]; sd2 += 2 * d2[x]; m2 += 2 * x * x * d2[x]; }
      expect(sg).toBeCloseTo(1, 12); expect(m1).toBeCloseTo(1, 12); expect(sd2).toBeCloseTo(0, 12); expect(m2).toBeCloseTo(2, 12);
    }
  });

  it('matches an independent version (scipy, edges clamped) inside the image', () => {
    const y = plane(72, 64, (i, j) => 0.25 + 0.08 * Math.sin(0.9 * i + 0.35 * j) + 0.03 * Math.sin(2.1 * i - 0.7 * j) + (i > 40 ? 0.1 : 0));
    const points = [[36, 32], [30, 28], [44, 36], [26, 34]];
    const expected = {
      6400: { faithful: [0.005718024117730104, -0.0345978329157188, -0.03242721485684821, -0.035091555116756316], matched: [-0.02136324602388678, -0.08905233758241991, 0.005224264497932656, -0.08444591472607833] },
      9000: { faithful: [0.006107174119225387, -0.040974678233555606, -0.03643430303824857, -0.04139470948116868], matched: [-0.01658481474202693, -0.06063984239758163, 0.01319760046194554, -0.05667544944068546] },
    };
    for (const iso of [6400, 9000] as const) {
      const d = strandDetail(y, iso);
      points.forEach(([x, py], k) => {
        // The app's weights are the fit rounded to four decimals.
        expect(d.faithful.data[py * 72 + x]).toBeCloseTo(expected[iso].faithful[k], 4);
        expect(d.matched.data[py * 72 + x]).toBeCloseTo(expected[iso].matched[k], 4);
      });
    }
  });

  it('leaves flat and unstructured areas nearly alone, and works on strands', () => {
    const flat = strandDetail(plane(64, 64, () => 0.3), 6400);
    expect(Math.max(...flat.faithful.data.map(Math.abs))).toBeLessThan(1e-12);
    // Fine stripes (strands) along y: a strong delta, steered by the tensor.
    const stripes = plane(64, 64, i => 0.3 + 0.03 * Math.sin(2 * Math.PI * 0.27 * i));
    const d = strandDetail(stripes, 6400);
    expect(rms(d.matched, 16, 48, 16, 48)).toBeGreaterThan(0.01);
    // The same stripes turned 90 degrees give the same strength: the filter is steered.
    const turned = strandDetail(plane(64, 64, (_, j) => 0.3 + 0.03 * Math.sin(2 * Math.PI * 0.27 * j)), 6400);
    expect(rms(turned.matched, 16, 48, 16, 48)).toBeCloseTo(rms(d.matched, 16, 48, 16, 48), 3);
    const t = strandTensor(stripes);
    expect(t.coh[32 * 64 + 32]).toBeGreaterThan(0.99);
    expect(t.c2[32 * 64 + 32]).toBeCloseTo(1, 3); // across-strand direction is x
  });

  it('interpolates the fits in log ISO and holds the nearest outside them', () => {
    expect(strandWeights(6400, 'faithful')).toEqual({ alpha: [...STRAND_FITS.faithful[6400].alpha], beta: [...STRAND_FITS.faithful[6400].beta] });
    expect(strandWeights(800, 'faithful').beta).toEqual([...STRAND_FITS.faithful[800].beta]);
    expect(strandWeights(200, 'faithful').alpha).toEqual([...STRAND_FITS.faithful[400].alpha]);
    expect(strandWeights(3200, 'matched').alpha).toEqual([...STRAND_FITS.matched[3200].alpha]);
    expect(strandWeights(25600, 'matched').alpha).toEqual([...STRAND_FITS.matched[12800].alpha]);
    const mid = strandWeights(Math.sqrt(6400 * 12800), 'faithful').alpha[0];
    expect(mid).toBeCloseTo((STRAND_FITS.faithful[6400].alpha[0] + STRAND_FITS.faithful[12800].alpha[0]) / 2, 10);
    const low = strandWeights(Math.sqrt(400 * 800), 'faithful').beta[2];
    expect(low).toBeCloseTo((STRAND_FITS.faithful[400].beta[2] + STRAND_FITS.faithful[800].beta[2]) / 2, 10);
    expect(strandWeights(0, 'faithful')).toEqual(strandWeights(6400, 'faithful'));
  });

  it('has Matched fits from ISO 200 up', () => {
    expect(strandWeights(800, 'matched')).toEqual({ alpha: [...STRAND_FITS.matched[800].alpha], beta: [...STRAND_FITS.matched[800].beta] });
    expect(strandWeights(100, 'matched').alpha).toEqual([...STRAND_FITS.matched[200].alpha]);
    const mid = strandWeights(Math.sqrt(1600 * 3200), 'matched').beta[0];
    expect(mid).toBeCloseTo((STRAND_FITS.matched[1600].beta[0] + STRAND_FITS.matched[3200].beta[0]) / 2, 10);
  });

  it('maps the slider: 0 off, 1 faithful, 2 matched, linear between', () => {
    expect(strandMix(0)).toEqual({ faithful: 0, matched: 0 });
    expect(strandMix(1)).toEqual({ faithful: 1, matched: 0 });
    expect(strandMix(2)).toEqual({ faithful: 0, matched: 1 });
    expect(strandMix(1.5)).toEqual({ faithful: 0.5, matched: 0.5 });
    expect(strandMix(3)).toEqual({ faithful: 0, matched: 1 });
  });

  it('drops scales too fine for a shrunken preview', () => {
    expect(strandScales(1)).toHaveLength(7);
    expect(strandScales(0.5).map(s => s.k)).toEqual([3, 4, 5, 6]);
  });

  it("adds the delta along the denoised pixel's colour and never below 10% of it", () => {
    const luma = strandLuma([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    const den = [0.2, 0.4, 0.1];
    const yd = den[0] * luma[0] + den[1] * luma[1] + den[2] * luma[2];
    const k = CONTRAST_FLOOR;
    const lum = (c: number[]) => c[0] * luma[0] + c[1] * luma[1] + c[2] * luma[2];
    // A bright pixel takes the delta almost along its own colour, with its luminance exact.
    const up = strandPixel(den, den, luma, 0.05, 1, k);
    expect(lum(up)).toBeCloseTo(yd + 0.05, 12);
    expect(up).toEqual(den.map((c) => c + (0.05 * (c + k)) / (yd + k)));
    // Darkening: never more than 90%.
    expect(lum(strandPixel(den, den, luma, -10, 1, k))).toBeCloseTo(0.1 * yd, 12);
    expect(lum(strandPixel(den, den, luma, -0.05, 1, k))).toBeCloseTo(yd - 0.05, 12);
    // A near-black or slightly negative pixel (as a denoiser leaves beside a catchlight) gets grey, not its colour multiplied.
    const neg = [-0.02, 0.001, 0.03];
    const out = strandPixel(neg, neg, luma, 0.3, 1, k);
    expect(Math.max(...out.map((c, i) => Math.abs(c - neg[i])))).toBeLessThan(0.3 * (0.03 + k) / k + 1e-12);
    expect(strandPixel(neg, neg, luma, -0.3, 1, k)).toEqual(neg);
    expect(strandPixel([0.5, 0.5, 0.5], den, luma, 0.05, 0, k)).toEqual([0.5, 0.5, 0.5]);
  });

});
