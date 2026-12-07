// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { srgbEotf, srgbOetf } from './color';
import { SCAN_USM_AMOUNT, scanUsmApply, scanUsmChange, scanUsmKernel, scanUsmSigma } from './scanusm';

describe('scanner sharpening (darktable spektrafilm sf_unsharp_mask3)', () => {
  it("follows darktable's preview scale and minimum sigma", () => {
    expect(scanUsmSigma(1)).toBeCloseTo(0.7);
    // Never larger than at 1:1.
    expect(scanUsmSigma(2)).toBeCloseTo(0.7);
    expect(scanUsmSigma(0.5)).toBeCloseTo(0.35);
    // 0.7 × 0.42 = 0.294 < 0.3: the blur is the image, so no change.
    expect(scanUsmSigma(0.42)).toBeNull();
    expect(scanUsmSigma(0.25)).toBeNull();
  });

  it('builds dt_gaussian_kernel_1d', () => {
    const k = scanUsmKernel(0.7);
    // radius (int)(3 × 0.7 + 0.5) = 2
    expect(k.length).toBe(5);
    expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    const e1 = Math.exp(-1 / (2 * 0.49)), e2 = Math.exp(-4 / (2 * 0.49)), s = 1 + 2 * e1 + 2 * e2;
    expect(k[2]).toBeCloseTo(1 / s, 6);
    expect(k[1]).toBeCloseTo(e1 / s, 6);
    expect(k[0]).toBeCloseTo(e2 / s, 6);
    // A small sigma still gets radius 1.
    expect(scanUsmKernel(0.1).length).toBe(3);
  });

  it('leaves flat areas alone and overshoots both sides of an edge', () => {
    const w = 9, h = 3, rgb = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) rgb[(y * w + x) * 3 + c] = x < 4 ? 0.2 : 0.6;
    const d = scanUsmChange(rgb, w, h, 0.7);
    const at = (x: number, y = 1, c = 0) => d[(y * w + x) * 3 + c];
    expect(at(0)).toBeCloseTo(0, 7);
    expect(at(8)).toBeCloseTo(0, 7);
    expect(at(3)).toBeLessThan(0);
    expect(at(4)).toBeGreaterThan(0);
    // The edge is antisymmetric about its middle.
    expect(at(3)).toBeCloseTo(-at(4), 6);
    // At the dark side: D − blur(D) = −0.4 (k[3] + k[4]), times the amount.
    const k = scanUsmKernel(0.7);
    expect(at(3)).toBeCloseTo(-SCAN_USM_AMOUNT * 0.4 * (k[3] + k[4]), 6);
  });

  it('clamps at the image edges, so a single bright pixel in a corner stays positive', () => {
    const w = 4, h = 4, rgb = new Float32Array(w * h * 3);
    rgb.fill(0.1);
    rgb[0] = 1;
    const d = scanUsmChange(rgb, w, h, 0.7);
    const k = scanUsmKernel(0.7), corner = (k[2] + k[1] + k[0]) ** 2;
    expect(d[0]).toBeCloseTo(SCAN_USM_AMOUNT * (1 - (0.1 + 0.9 * corner)), 5);
    expect(d[1]).toBeCloseTo(0, 7);
  });

  it('does nothing below the minimum sigma', () => {
    const rgb = Float32Array.from({ length: 27 }, (_, i) => (i * 37) % 11 / 10);
    expect([...scanUsmChange(rgb, 3, 3, 0.29)].every(v => v === 0)).toBe(true);
  });

  it('adds the change to the decoded scan and leaves an overshoot below black unclamped', () => {
    const [r, g, b] = scanUsmApply([srgbOetf(0.18), srgbOetf(0.5), srgbOetf(0.01)], [0.02, -0.1, -0.05]);
    expect(srgbEotf(r)).toBeCloseTo(0.2, 6);
    expect(srgbEotf(g)).toBeCloseTo(0.4, 6);
    expect(srgbEotf(b)).toBeCloseTo(-0.04, 6);
    // No change, no difference, also for a scan already below 0 (a saturated colour).
    expect(scanUsmApply([0.3, 0.6, -0.02], [0, 0, 0]).map(v => +v.toFixed(6))).toEqual([0.3, 0.6, -0.02]);
  });
});
