import { describe, expect, it } from 'vitest';
import { HIGHLIGHT_WIDE, highlightBands, highlightScale, localToneFactors, photoWhite } from './highlightllf';
import { shadowBandLift, shadowFactors } from './shadowllf';
import type { ToneAnalysis } from './adaptivetone';

/** An analysis whose white (99.5th percentile) lies `white` stops above grey. */
const withWhite = (white: number): ToneAnalysis => {
  const a: ToneAnalysis = [-8, -3, -1, 0];
  a[3] = white - photoWhite([0, 0, 0, 0]);
  return a;
};
const pull = (level: number, highlights: number, white = 2) => shadowBandLift(level, localToneFactors(0, highlights, withWhite(white)));

describe('Highlights slider (processing 3)', () => {
  it('reads the photo\'s white in stops above grey', () => {
    expect(photoWhite(withWhite(2.5))).toBeCloseTo(2.5, 9);
  });

  it('follows the reference\'s concave slider law, from 0 to 1', () => {
    expect(highlightScale(0)).toBe(0);
    expect(highlightScale(-100)).toBe(1);
    expect(highlightScale(-50)).toBeCloseTo(0.533, 9);
    expect(highlightScale(50)).toBe(0);
    for (let h = -5; h >= -100; h -= 5) expect(highlightScale(h)).toBeGreaterThan(highlightScale(h + 5));
    expect(highlightScale(-25)).toBeGreaterThan(0.25);
  });

  it('changes nothing at 0, within darktable\'s band fit', () => {
    for (const b of [-6, -2, 0, 2, 5]) expect(Math.abs(pull(b, 0))).toBeLessThan(0.01);
  });

  it('starts at grey: nothing a stop below it, gently at grey, more towards white', () => {
    expect(Math.abs(pull(-1.5, -100))).toBeLessThan(0.03);
    expect(pull(0, -100)).toBeLessThan(-0.1);
    expect(pull(0, -100)).toBeGreaterThan(-0.35);
    expect(pull(1.5, -100, 6)).toBeLessThan(pull(0, -100, 6));
    expect(pull(3, -100, 6)).toBeLessThan(pull(1.5, -100, 6));
    expect(pull(5, -100, 6)).toBeGreaterThanOrEqual(-3);
  });

  it('keeps large bright areas in order: the curve\'s slope stays at 0.25 or more', () => {
    for (const white of [1.5, 3, 6]) {
      const f = localToneFactors(0, -100, withWhite(white));
      for (let b = -3; b < 7; b += 0.05) expect(b + 0.05 + shadowBandLift(b + 0.05, f) - b - shadowBandLift(b, f)).toBeGreaterThan(0.25 * 0.05);
    }
  });

  it('eases off towards the photo\'s own white', () => {
    expect(pull(2, -100, 2)).toBeGreaterThan(pull(2, -100, 5) + 0.1);
  });

  it('adds a small photo-wide pull only for photos with more range than the print shows', () => {
    const below = highlightBands(-100, withWhite(HIGHLIGHT_WIDE.from - 0.5));
    expect(below.slice(0, 4)).toEqual([0, 0, 0, 0]);
    const wide = highlightBands(-100, withWhite(HIGHLIGHT_WIDE.from + HIGHLIGHT_WIDE.range + 1));
    for (const b of wide.slice(0, 4)) expect(b).toBeCloseTo(HIGHLIGHT_WIDE.pull, 9);
    expect(Math.abs(HIGHLIGHT_WIDE.pull)).toBeLessThanOrEqual(0.5);
  });

  it('shares one instance with Shadows: alone, each is its own fit', () => {
    expect(localToneFactors(100, 0, withWhite(3))).toEqual(shadowFactors(100));
    const f = localToneFactors(100, -100, withWhite(2));
    expect(shadowBandLift(-5, f)).toBeGreaterThan(2);
    expect(shadowBandLift(2, f)).toBeLessThan(-0.5);
  });

  it('leaves positive values to processing 2', () => {
    expect(localToneFactors(0, 60, withWhite(3))).toEqual(localToneFactors(0, 0, withWhite(3)));
  });
});
