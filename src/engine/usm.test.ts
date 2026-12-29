// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { EDGE_BLUR, L_SCALE, MASK_RANGE, edgeMask, edgeStrength, encodedBrightness, neighbourhoodMask, thresholdMultiply, unsharpMask, usmAtScale, usmKernel, usmParams } from './usm';
import type { Plane } from './capture';

const plane = (w: number, h: number, f: (i: number, j: number) => number): Plane => ({
  w, h, data: Float64Array.from({ length: w * h }, (_, k) => f(k % w, Math.floor(k / w))),
});

describe("RawTherapee's unsharp mask", () => {
  it("follows RawTherapee's default threshold curve", () => {
    expect(thresholdMultiply(10, 100)).toBe(0);
    expect(thresholdMultiply(20, 100)).toBe(0);
    expect(thresholdMultiply(50, 100)).toBeCloseTo(50);
    expect(thresholdMultiply(80, 100)).toBe(100);
    expect(thresholdMultiply(1200, 100)).toBe(100);
    expect(thresholdMultiply(1600, 100)).toBeCloseTo(50);
    expect(thresholdMultiply(2000, 100)).toBe(0);
    expect(thresholdMultiply(50, -100)).toBeCloseTo(-50);
  });

  it("uses gaussianBlur's kernels: none below 0.25, three taps below 0.6", () => {
    expect(usmKernel(0.2)).toEqual([1]);
    const k = usmKernel(0.5);
    expect(k).toHaveLength(3);
    // RawTherapee's 3x3 kernel at sigma 0.5 is the outer product of this one.
    const c1 = Math.exp(-0.5 / 0.25);
    expect(k[0] * k[0]).toBeCloseTo(Math.exp(-1 / 0.25) / (1 + 4 * (c1 + Math.exp(-1 / 0.25))), 12);
    expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(usmKernel(1).length).toBeGreaterThan(3);
  });

  it('maps the sliders onto its parameters, its defaults at 20 and 10', () => {
    expect(usmParams(20, 0.5, 10)).toEqual({ amount: 200, radius: 0.5, contrast: 20 });
  });

  it('steepens an edge both ways and leaves flat areas alone', () => {
    // A vertical edge from L* 40 to L* 60.
    const L = plane(24, 12, (i) => (i < 12 ? 0.4 : 0.6));
    const { delta } = unsharpMask(L, usmParams(20, 0.5, 10));
    const d = (i: number) => delta.data[6 * 24 + i];
    expect(d(11)).toBeLessThan(0);
    expect(d(12)).toBeGreaterThan(0);
    expect(d(11)).toBeCloseTo(-d(12), 6);
    expect(d(3)).toBe(0);
    expect(d(20)).toBe(0);
    // Amount 200: the difference from the 3-tap blur, doubled (the edge is far above the threshold ramp).
    const k = usmKernel(0.5);
    expect(d(12)).toBeCloseTo(2 * (0.6 - (k[0] * 0.4 + (k[1] + k[2]) * 0.6)) * mask(L, 12), 6);
  });

  it('does nothing when the radius is too small for the size, or the amount is zero', () => {
    const L = plane(16, 8, (i) => (i < 8 ? 0.3 : 0.7));
    // Radius 0.5 seen at a third of full size is under RawTherapee's 0.25 cut-off.
    expect(Math.max(...unsharpMask(L, usmParams(20, 0.5, 10), 1 / 3).delta.data.map(Math.abs))).toBe(0);
    expect(Math.max(...unsharpMask(L, usmParams(0, 0.5, 10)).delta.data.map(Math.abs))).toBe(0);
  });

  it('keeps tiny differences below the threshold curve unsharpened', () => {
    // A step of 15 RawTherapee units, under the curve's bottom left of 20.
    const L = plane(16, 8, (i) => (i < 8 ? 0.5 : 0.5 + 15 / L_SCALE));
    expect(Math.max(...unsharpMask(L, usmParams(100, 1, 0)).delta.data.map(Math.abs))).toBe(0);
  });

  it('masks low-contrast texture and sharpens everywhere with masking at zero', () => {
    // Faint noise (about L* 0.3) next to a strong edge.
    const L = plane(48, 16, (i, j) => (i < 32 ? 0.5 + 0.003 * Math.sin(i * 2.1 + j * 1.3) : 0.9));
    const masked = unsharpMask(L, usmParams(50, 0.5, 50)).mask;
    const open = unsharpMask(L, usmParams(50, 0.5, 0)).mask;
    expect(masked.data[8 * 48 + 8]).toBeLessThan(0.05);
    // The mask is blurred by 2 px, so a lone edge peaks below 1.
    expect(masked.data[8 * 48 + 31]).toBeGreaterThan(0.5);
    expect(open.data.every((v) => v === 1)).toBe(true);
  });
});

describe('the neighbourhood threshold (sharpenVersion 2)', () => {
  // Texture of a given strength (L* / 100) with an even local contrast.
  const texture = (amp: number) => plane(48, 32, (i, j) => 0.5 + amp * Math.sin(i * 1.9) * Math.sin(j * 2.3));
  const kept = (amp: number, masking: number) => unsharpMask(texture(amp), usmParams(20, 1, masking, 2)).mask.data[16 * 48 + 24];

  it('maps Masking onto a threshold in L*, and leaves edits without the version on the contrast mask', () => {
    expect(usmParams(20, 0.5, 50, 2)).toEqual({ amount: 200, radius: 0.5, contrast: 0, threshold: MASK_RANGE / 2 });
    expect(usmParams(20, 0.5, 50)).toEqual({ amount: 200, radius: 0.5, contrast: 100 });
  });

  it('keeps 1 - threshold / local detail, and nothing under the threshold', () => {
    const diff = plane(40, 40, (i, j) => ((i + j) % 2 ? 0.02 : -0.02)); // 2 L* everywhere
    expect(neighbourhoodMask(diff, 0.5).data[20 * 40 + 20]).toBeCloseTo(0.75, 6);
    expect(neighbourhoodMask(diff, 1.5).data[20 * 40 + 20]).toBeCloseTo(0.25, 6);
    expect(neighbourhoodMask(diff, 2.5).data[20 * 40 + 20]).toBe(0);
  });

  it('depends on the ratio of detail to Masking, so it eases off instead of switching', () => {
    expect(kept(0.02, 10)).toBeCloseTo(kept(0.04, 20), 6);
    const shares = [5, 10, 20, 30].map((m) => kept(0.03, m));
    expect(shares).toEqual([...shares].sort((a, b) => b - a));
    expect(shares[0]).toBeGreaterThan(0.7);
    expect(kept(0.002, 10)).toBe(0);
  });

  it('sharpens everywhere at Masking 0, as before', () => {
    const L = texture(0.03);
    const now = unsharpMask(L, usmParams(40, 0.8, 0, 2)), before = unsharpMask(L, usmParams(40, 0.8, 0));
    expect(now.delta.data).toEqual(before.delta.data);
    expect(now.mask.data.every((v) => v === 1)).toBe(true);
  });
});

describe('the edge mask (sharpenVersion 3)', () => {
  const kept = (L: Plane, masking: number, radius = 0.8, scale = 1) => unsharpMask(L, usmParams(20, radius, masking, 3), scale).mask;
  const step = (size: number) => plane(48, 24, (i) => (i < 24 ? 0.5 : 0.5 + size));

  it('maps Masking onto the edge strength, and 0 onto no mask', () => {
    expect(usmParams(15, 0.8, 0, 3)).toEqual({ amount: 150, radius: 0.8, contrast: 0 });
    expect(usmParams(15, 0.8, 50, 3)).toEqual({ amount: 150, radius: 0.8, contrast: 0, edge: { k: edgeStrength(50), blur: EDGE_BLUR } });
    const k = [0, 10, 25, 50, 75, 100].map(edgeStrength);
    expect(k[0]).toBe(0);
    expect(k).toEqual([...k].sort((a, b) => a - b));
    expect(k[5]).toBeCloseTo(0.15, 6);
  });

  it('encodes lightness as sRGB does', () => {
    expect(encodedBrightness(0)).toBe(0);
    expect(encodedBrightness(1)).toBeCloseTo(1, 6);
    // Y 0.18 is L* 49.496 and sRGB 0.4614.
    expect(encodedBrightness(0.49496)).toBeCloseTo(0.4614, 4);
  });

  it("is Perona and Malik's function of the largest minus the smallest neighbour", () => {
    // An even ramp: the blurs leave it alone away from the ends, and 3 pixels span two steps.
    const slope = 0.004;
    const L = plane(60, 24, (i) => 0.4 + slope * i);
    const g = encodedBrightness(0.4 + 31 * slope) - encodedBrightness(0.4 + 29 * slope);
    expect(edgeMask(L, { k: 0.01, blur: EDGE_BLUR }).data[12 * 60 + 30]).toBeCloseTo(1 - Math.exp(-((g / 0.01) ** 2)), 4);
  });

  it('keeps strong edges nearly whole while flat areas and faint texture go', () => {
    const edge = kept(step(0.4), 50).data;
    expect(edge[12 * 48 + 24]).toBeGreaterThan(0.95);
    expect(edge[12 * 48 + 6]).toBe(0);
    const faint = plane(48, 32, (i, j) => 0.5 + 0.003 * Math.sin(i * 1.9) * Math.sin(j * 2.3));
    expect(kept(faint, 50).data[16 * 48 + 24]).toBeLessThan(0.02);
    const shares = [10, 25, 50, 75, 100].map((m) => kept(step(0.05), m).data[12 * 48 + 24]);
    expect(shares).toEqual([...shares].sort((a, b) => b - a));
  });

  it('comes from the photo, so Radius does not change it', () => {
    expect(kept(step(0.1), 40, 0.5).data).toEqual(kept(step(0.1), 40, 2).data);
  });

  it('gives an edge about the same mask in a reduced preview', () => {
    // A soft edge 16 px wide at full size, and the same edge at half size.
    const ramp = (x: number) => 0.4 + 0.2 * Math.min(Math.max((x - 40) / 16, 0), 1);
    const full = kept(plane(96, 24, (i) => ramp(i + 0.5)), 40).data[12 * 96 + 48];
    const half = kept(plane(48, 24, (i) => ramp(2 * i + 1)), 40, 0.8, 0.5).data[12 * 48 + 24];
    expect(full).toBeGreaterThan(0.1);
    expect(half).toBeCloseTo(full, 1);
    expect(usmAtScale(usmParams(20, 0.8, 50, 3), 0.5).edge).toEqual({ k: edgeStrength(50) * 2, blur: EDGE_BLUR / 2 });
    for (const p of [usmParams(20, 0.8, 50, 2), usmParams(20, 0.8, 50), usmParams(20, 0.8, 0, 3)]) expect(usmAtScale(p, 0.5)).toEqual(p);
  });

  it('sharpens everywhere at Masking 0, as every version does', () => {
    const L = plane(48, 32, (i, j) => 0.5 + 0.03 * Math.sin(i * 1.9) * Math.sin(j * 2.3));
    const [now, v2, v1] = ([3, 2, undefined] as const).map((v) => unsharpMask(L, usmParams(40, 0.8, 0, v)).delta.data);
    expect(now).toEqual(v2);
    expect(now).toEqual(v1);
  });
});

function mask(L: Plane, i: number) {
  return unsharpMask(L, usmParams(20, 0.5, 10)).mask.data[6 * L.w + i];
}
