import { describe, expect, it } from 'vitest';
import { SHADOW_STRENGTH, shadowBandLift, shadowBase, shadowFactors, shadowGuide, shadowLevel, shadowLiftRgb, shadowScale } from './shadowllf';

const srgbOetf = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);

describe('Shadows slider', () => {
  it('scales the bands from 0 to the strength at 100, rising all the way', () => {
    expect(shadowScale(0)).toBe(0);
    expect(shadowScale(100)).toBeCloseTo(SHADOW_STRENGTH, 9);
    for (let s = 5; s <= 100; s += 5) expect(shadowScale(s)).toBeGreaterThan(shadowScale(s - 5));
  });

  // darktable's least-squares band fit reproduces flat bands within about 0.01 stops; the
  // develop pass skips Shadows at 0 altogether.
  it('lifts nothing at 0, within darktable\'s band fit', () => {
    const f = shadowFactors(0);
    for (const b of [-8, -4, -2, 0, 2]) expect(Math.abs(shadowBandLift(b, f))).toBeLessThan(0.01);
  });

  it('lifts deep shadows most, little at grey, nothing well above it', () => {
    const f = shadowFactors(100);
    expect(shadowBandLift(-5, f)).toBeGreaterThan(2);
    expect(shadowBandLift(-5, f)).toBeLessThanOrEqual(3);
    expect(shadowBandLift(0, f)).toBeLessThan(0.5);
    expect(Math.abs(shadowBandLift(3, f))).toBeLessThan(0.1);
  });
});

describe('Shadows base (darktable local Laplacian, detail removed)', () => {
  const w = 96, h = 64;
  const q = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) q[y * w + x] = (x < w / 2 ? -5 : 1) + 0.3 * Math.sin(x * 2.1 + y * 1.3);
  const base = shadowBase(q, w, h);
  const at = (a: Float32Array, x: number, y: number) => a[y * w + x];

  it('keeps a large edge where it is', () => {
    expect(at(base, 80, 32) - at(base, 15, 32)).toBeGreaterThan(5);
    expect(at(base, w / 2 + 1, 32) - at(base, w / 2 - 2, 32)).toBeGreaterThan(4);
  });

  it('removes fine texture inside a region', () => {
    let spreadQ = 0, spreadB = 0;
    for (let x = 8; x < 40; x++) { spreadQ = Math.max(spreadQ, Math.abs(at(q, x, 32) - at(q, 20, 32))); spreadB = Math.max(spreadB, Math.abs(at(base, x, 32) - at(base, 20, 32))); }
    expect(spreadB).toBeLessThan(spreadQ / 4);
  });

  it('is reproduced by its guide away from edges', () => {
    const [a, b] = shadowGuide(q, base, w, h);
    for (const [x, y] of [[15, 32], [80, 32], [20, 10]]) expect(a[y * w + x] * at(q, x, y) + b[y * w + x]).toBeCloseTo(at(base, x, y), 1);
  });
});

describe('Shadows lift on a pixel', () => {
  it('keeps the ratios of the encoded channels (one gain on encoded RGB)', () => {
    const c: [number, number, number] = [0.01, 0.004, 0.002];
    const out = shadowLiftRgb(c, shadowLevel(c), shadowFactors(80));
    const r0 = srgbOetf(c[0]) / srgbOetf(c[1]), r1 = srgbOetf(out[0]) / srgbOetf(out[1]);
    expect(r1).toBeCloseTo(r0, 6);
    expect(out[1]).toBeGreaterThan(c[1]);
  });

  it('leaves a pixel alone at 0', () => {
    const c: [number, number, number] = [0.02, 0.03, 0.01];
    shadowLiftRgb(c, shadowLevel(c), shadowFactors(0)).forEach((v, i) => expect(v / c[i]).toBeCloseTo(1, 2));
  });
});
