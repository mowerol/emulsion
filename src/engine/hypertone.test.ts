// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { filmPrint, parseFilm, type FilmData } from './film';
import { scanFinish, scanLattice, scanUniforms, type FilmScanData, type ScanLevels } from './filmscan';
import { blur, hypertoneAlpha, hypertoneMap, hypertoneShift, hypertoneSigma, hypertoneUniforms, hypertoneY0, luminance } from './hypertone';
import { COLORCHECKER, scanSample } from './scanauto';
import type { Vec3 } from '../film/stocks';

const scanned = (name: string): FilmData => {
  const b = readFileSync(`public/looks/film/${name}.film`), film = parseFilm(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const scan = JSON.parse(readFileSync(`public/looks/film/scan/${name}.json`, 'utf8')) as FilmScanData;
  return { ...film, b: scanLattice(scan, film.meta.densityB, film.meta.n), scan };
};
const gold = scanned('kodak_gold_200');

/** Full width at half maximum of the blurred impulse along its row, in µm on the 36 mm frame. */
function fwhmUm(w: number): number {
  const h = 9, y = new Float32Array(w * h);
  const cx = w >> 1, cy = h >> 1;
  for (let j = 0; j < h; j++) y[j * w + cx] = 1;
  const row = blur(y, w, h, hypertoneSigma(w)).subarray(cy * w, cy * w + w);
  const half = row[cx] / 2;
  let i = cx;
  while (row[i + 1] > half) i++;
  // Linear interpolation of the crossing between i and i + 1.
  const x = i + (row[i] - half) / (row[i] - row[i + 1]);
  return 2 * (x - cx) * 36000 / w;
}

describe('Hypertone (US6101273)', () => {
  it('maps the slider to the slope: 100 is the patent rate 1/4', () => {
    expect(hypertoneAlpha(0)).toBe(-0);
    expect(hypertoneAlpha(100)).toBeCloseTo(-0.75, 12);
    expect(1 + hypertoneAlpha(100)).toBeCloseTo(0.25, 12);
    expect(hypertoneAlpha(50)).toBeCloseTo(-0.375, 12);
  });

  it('blurs with a 1 mm full width at half maximum at any resolution', () => {
    for (const w of [256, 512, 1024]) expect(Math.abs(fwhmUm(w) - 1000)).toBeLessThan(36000 / w);
  });

  it('leaves a flat frame at Y0 alone and moves any other flat frame by α·(Y − Y0)', () => {
    const w = 64, h = 40, d = new Float32Array(w * h * 3);
    const y0 = 0.9, alpha = hypertoneAlpha(100);
    for (const level of [0.4, 0.9, 1.5]) {
      d.fill(level);
      const map = hypertoneMap(d, w, h);
      for (const v of map) expect(v).toBeCloseTo(level, 5);
      expect(hypertoneShift(map[0], alpha, y0)).toBeCloseTo(alpha * (level - y0), 5);
    }
  });

  it('compresses large areas by the rate and keeps fine detail', () => {
    // Two halves 1.2 D apart in luminance, with a fine ripple of ±0.05 D (2 px period) on both.
    const w = 512, h = 64, d = new Float32Array(w * h * 3);
    const at = (i: number) => (i < w / 2 ? 0.3 : 1.5) + (i % 2 ? 0.05 : -0.05);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) d.fill(at(i), 3 * (j * w + i), 3 * (j * w + i) + 3);
    const map = hypertoneMap(d, w, h), alpha = hypertoneAlpha(100), y0 = 0.9;
    const out = (i: number) => at(i) + hypertoneShift(map[(h >> 1) * w + i], alpha, y0);
    // Far from the edge (3σ is about 18 px at 512 px; 60 px in), the halves end 1.2·(1 + α) apart.
    const lo = (out(60) + out(61)) / 2, hi = (out(w - 62) + out(w - 61)) / 2;
    expect(hi - lo).toBeCloseTo(1.2 * 0.25, 2);
    // The ripple survives whole: the blur removes it from the map.
    expect(Math.abs(out(61) - out(60))).toBeCloseTo(0.1, 2);
  });

  it('is the identity when the slider is 0', () => {
    const scan = gold.scan!, levels: ScanLevels = { a: [1, 1, 1], b: [0.05, -0.02, 0.1] };
    for (const x of COLORCHECKER) {
      const d = scanSample(gold, x);
      expect(scanFinish(scan, d, levels, hypertoneShift(1.7, hypertoneAlpha(0), 0.8))).toEqual(scanFinish(scan, d, levels));
    }
  });

  it('places Y0 at the light-skin patch, between 18 % grey and white', () => {
    const y0 = hypertoneY0(gold);
    expect(y0).toBeCloseTo(luminance(scanSample(gold, COLORCHECKER[1])), 12);
    expect(y0).toBeGreaterThan(luminance(scanSample(gold, [0.18, 0.18, 0.18])));
    expect(y0).toBeLessThan(luminance(scanSample(gold, [0.9, 0.9, 0.9])));
    // Auto levels' offsets move Y0 with the frame.
    expect(hypertoneY0(gold, { a: [1, 1, 1], b: [0.1, 0.1, 0.1] })).toBeCloseTo(y0 + 0.1, 12);
  });

  it("folds into negadoctor's uniforms as the shader computes the corrected density", () => {
    const scan = gold.scan!, levels: ScanLevels = { a: [1, 1, 1], b: [0.05, -0.02, 0.1] };
    const alpha = hypertoneAlpha(70), y0 = hypertoneY0(gold, levels), yb = 1.4;
    const u = scanUniforms(scan, levels), h = hypertoneUniforms(scan, alpha);
    const p = scan.negadoctor, k1 = p.wbHigh.map(w => w / p.dmax), k0 = p.wbHigh.map((w, c) => w * p.offset * p.wbLow[c]);
    const d: Vec3 = [0.6, 0.8, 0.7], shift = hypertoneShift(yb, alpha, y0);
    for (let c = 0; c < 3; c++) {
      const shader = u.uScanOffset[c] - u.uScanSlope[c] * d[c] - h.uScanHtGain[c] * (yb - y0);
      const reference = k1[c] * -(levels.a[c] * d[c] + levels.b[c] + shift) + k0[c];
      expect(shader).toBeCloseTo(reference, 12);
    }
  });

  it('brightens the dark side and darkens the bright side of a high-contrast scene', () => {
    const alpha = hypertoneAlpha(100), dark: Vec3 = [0.02, 0.02, 0.02], bright: Vec3 = [2, 2, 2];
    const y0 = hypertoneY0(gold);
    const shiftOf = (x: Vec3) => hypertoneShift(luminance(scanSample(gold, x)), alpha, y0);
    const g = (x: Vec3, s: number) => filmPrint(gold, x, undefined, s)[1];
    expect(g(dark, shiftOf(dark))).toBeGreaterThan(g(dark, 0));
    expect(g(bright, shiftOf(bright))).toBeLessThan(g(bright, 0));
  });
});
