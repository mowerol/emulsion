import { describe, expect, it } from 'vitest';
import { WHITE_KNOTS, WHITE_LOWER, WHITE_RAISE, WHITE_KEEP_FROM, bandAt, localToneRgb, whiteBands, whiteTemplate } from './whitellf';
import { highlightBands, localToneFactors } from './highlightllf';
import { bandLevel, photoWhite, shadowBandLift, shadowLiftRgb, shadowFactors } from './shadowllf';
import { NEUTRAL_CURVE, sigmoid } from './tone';
import type { ToneAnalysis } from './adaptivetone';

/** An analysis whose white (99.5th percentile) lies `white` stops above grey. */
const withWhite = (white: number): ToneAnalysis => {
  const a: ToneAnalysis = [-8, -3, -1, 0];
  a[3] = white - photoWhite([0, 0, 0, 0]);
  return a;
};
const change = (level: number, whites: number, white = 3, highlights = 0) => shadowBandLift(level, localToneFactors(0, highlights, withWhite(white), whites));
const Y = (c: readonly number[]) => 0.2627 * c[0] + 0.678 * c[1] + 0.0593 * c[2];
const P = (v: number) => sigmoid(Math.max(v, 0), NEUTRAL_CURVE);

describe('Whites slider (processing 3)', () => {
  it('reads its templates piecewise linearly, 0 below them and held above', () => {
    WHITE_KNOTS.forEach((d, i) => {
      expect(whiteTemplate(d, true)).toBeCloseTo(WHITE_RAISE[i], 12);
      expect(whiteTemplate(d, false)).toBeCloseTo(WHITE_LOWER[i], 12);
    });
    expect(whiteTemplate(WHITE_KNOTS[0] - 3, true)).toBe(0);
    expect(whiteTemplate(WHITE_KNOTS[WHITE_KNOTS.length - 1] + 3, false)).toBe(WHITE_LOWER[WHITE_LOWER.length - 1]);
    expect(whiteTemplate((WHITE_KNOTS[3] + WHITE_KNOTS[4]) / 2, true)).toBeCloseTo((WHITE_RAISE[3] + WHITE_RAISE[4]) / 2, 12);
  });

  it('raises and lowers in the right direction, more towards white', () => {
    for (let i = 1; i < WHITE_RAISE.length; i++) {
      expect(WHITE_RAISE[i]).toBeGreaterThanOrEqual(WHITE_RAISE[i - 1]);
      expect(WHITE_LOWER[i]).toBeLessThanOrEqual(WHITE_LOWER[i - 1]);
    }
    expect(WHITE_RAISE[0]).toBe(0);
    expect(WHITE_LOWER[0]).toBe(0);
  });

  it('reads band values between the bands\' levels', () => {
    const b = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    expect(bandAt(b, bandLevel(3))).toBeCloseTo(3, 12);
    expect(bandAt(b, bandLevel(3) + 0.25)).toBeCloseTo(3.25, 12);
    expect(bandAt(b, bandLevel(0) - 5)).toBe(0);
    expect(bandAt(b, bandLevel(8) + 5)).toBe(8);
  });

  it('changes nothing at 0', () => {
    expect(whiteBands(0)).toEqual(new Array(9).fill(0));
    expect(localToneFactors(0, 0, withWhite(3), 0)).toEqual(localToneFactors(0, 0, withWhite(3)));
    for (const b of [-6, -2, 0, 2, 5]) expect(Math.abs(change(b, 0))).toBeLessThan(0.01);
  });

  it('is linear in the slider: +-50 is half of +-100 (lowering\'s step limit aside)', () => {
    const full = whiteBands(100), half = whiteBands(50);
    full.forEach((v, i) => expect(half[i]).toBeCloseTo(v / 2, 12));
    const down = whiteBands(-100), halfDown = whiteBands(-50);
    down.forEach((v, i) => expect(Math.abs(halfDown[i] - v / 2)).toBeLessThan(0.07));
  });

  it('sits at fixed levels, whatever the photo\'s white', () => {
    expect(localToneFactors(0, 0, withWhite(2), 70)).toEqual(localToneFactors(0, 0, withWhite(5), 70));
  });

  it('acts on the top: little below grey, the most at the top', () => {
    expect(Math.abs(change(-2.5, 100))).toBeLessThan(0.1);
    expect(Math.abs(change(-2.5, -100))).toBeLessThan(0.05);
    expect(Math.abs(change(-1, -100))).toBeLessThan(0.1);
    expect(change(3, 100)).toBeGreaterThan(change(0, 100) + 0.5);
    expect(change(3, -100)).toBeLessThan(change(0, -100) - 0.5);
    expect(change(3, 100)).toBeLessThanOrEqual(3);
    expect(change(3, -100)).toBeGreaterThanOrEqual(-3);
  });

  it('keeps bright areas in tonal order when lowering, alone and with Highlights', () => {
    for (const white of [1.5, 3, 6]) for (const highlights of [0, -50, -100]) for (const whites of [-50, -100]) {
      const f = localToneFactors(0, highlights, withWhite(white), whites);
      for (let b = -3; b < 7; b += 0.05) expect(b + 0.05 + shadowBandLift(b + 0.05, f) - b - shadowBandLift(b, f)).toBeGreaterThan(0.3 * 0.05);
    }
  });

  it('reads the level after Highlights\' change', () => {
    const a = withWhite(3), h = highlightBands(-100, a);
    const after = whiteBands(-100, h), plain = whiteBands(-100);
    // Highlights pulled the top down, so Whites starts higher and does less there.
    expect(after[8]).toBeGreaterThan(plain[8]);
    expect(after.every((v, i) => v >= plain[i] - 1e-12)).toBe(true);
  });

  it('shares one instance with Shadows and Highlights', () => {
    const f = localToneFactors(100, -100, withWhite(3), 100);
    expect(shadowBandLift(-5, f)).toBeGreaterThan(2);
    expect(localToneFactors(100, -100, withWhite(3), 0)).toEqual(localToneFactors(100, -100, withWhite(3)));
  });
});

describe('Whites keeps colour when raising', () => {
  const lift = (x: [number, number, number], base: number, whites: number) => localToneRgb(x, base, localToneFactors(0, 0, withWhite(3), whites), whites);

  it('leaves greys, lowering and the tones below grey as the plain gain', () => {
    const f = localToneFactors(0, 0, withWhite(3), 100);
    const grey: [number, number, number] = [0.6, 0.6, 0.6];
    const plainGrey = shadowLiftRgb(grey, 1.7, f);
    lift(grey, 1.7, 100).forEach((v, i) => expect(v).toBeCloseTo(plainGrey[i], 6));
    const dark: [number, number, number] = [0.05, 0.02, 0.01];
    expect(lift(dark, -2, 100)).toEqual(shadowLiftRgb(dark, -2, f));
    const down = localToneFactors(0, 0, withWhite(3), -100);
    const c: [number, number, number] = [0.9, 0.4, 0.2];
    expect(localToneRgb(c, 2, down, -100)).toEqual(shadowLiftRgb(c, 2, down));
  });

  it('keeps each channel\'s ratio to luminance in the neutral print', () => {
    const x: [number, number, number] = [0.5, 0.25, 0.12];
    const base = Math.log2(Y(x) / 0.18);
    const out = lift(x, base, 100);
    expect(Y(out)).toBeGreaterThan(Y(x));
    const plain = shadowLiftRgb(x, base, localToneFactors(0, 0, withWhite(3), 100));
    const k = P(Y(plain)) / P(Y(x));
    if (Math.max(...x.map((c) => k * P(c))) < WHITE_KEEP_FROM) out.forEach((v, i) => expect(P(v)).toBeCloseTo(k * P(x[i]), 6));
    // Saturation in the print: the plain gain greys it, keeping colour does not.
    const sat = (c: readonly number[]) => (Math.max(...c.map(P)) - Math.min(...c.map(P))) / Math.max(...c.map(P));
    expect(sat(out)).toBeGreaterThan(sat(plain));
    expect(sat(out)).toBeLessThanOrEqual(sat(x) + 1e-9);
  });

  it('hands back to the print\'s roll-off as the brightest channel reaches white', () => {
    const f = localToneFactors(0, 0, withWhite(3), 100);
    const x: [number, number, number] = [6, 1.5, 0.4];
    const base = Math.log2(Y(x) / 0.18);
    expect(lift(x, base, 100)).toEqual(shadowLiftRgb(x, base, f));
  });

  it('is the plain stage when Whites is not raising', () => {
    const f = shadowFactors(80);
    const x: [number, number, number] = [0.02, 0.01, 0.005];
    expect(localToneRgb(x, -3, f, 0)).toEqual(shadowLiftRgb(x, -3, f));
  });
});
