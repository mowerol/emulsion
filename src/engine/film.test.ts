// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { filmCorrection, filmExposure, filmPrint, filmPrintBlend, filmPrintRange, filmTextureData, parseFilm, FilmError } from './film';
import { blacksPrint } from './blacks';
import { adaptiveWhiteValue } from './adaptivetone';
import type { Vec3 } from '../film/stocks';
import fixture from './fixtures/film-gold200.json';

const load = (name: string) => { const b = readFileSync(`public/looks/film/${name}.film`); return parseFilm(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

describe('Film stage (darktable spektrafilm, baked)', () => {
  const gold = load('kodak_gold_200');

  it('reads a baked stock', () => {
    expect(gold.meta.film).toBe('kodak_gold_200');
    expect(gold.meta.print).toBe('kodak_portra_endura');
    expect(gold.meta.n).toBe(65);
    expect(gold.a.length).toBe(65 ** 3 * 3);
    expect(() => parseFilm(new ArrayBuffer(16))).toThrow(FilmError);
  });

  it('matches darktable’s engine per pixel within one 8-bit step', () => {
    let worst = 0;
    for (const [x, want] of fixture.cases as [Vec3, Vec3][]) {
      const got = filmPrint(gold, x);
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(got[k] - want[k]) * 255);
    }
    expect(worst).toBeLessThan(1);
  });

  it('renders a grey ramp as a rising, near-neutral print with a paper black', () => {
    const ramp = Array.from({ length: 13 }, (_, i) => filmPrint(gold, [2 ** (i - 10), 2 ** (i - 10), 2 ** (i - 10)] as Vec3));
    for (let i = 1; i < ramp.length; i++) expect(ramp[i][1]).toBeGreaterThan(ramp[i - 1][1]);
    expect(ramp[0][1]).toBeGreaterThan(0.02);
    const grey = filmPrint(gold, [0.18, 0.18, 0.18]);
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThan(0.06);
  });

  it('takes Blacks on the stock’s print, as the camera profile’s print does', () => {
    const profile: Vec3 = [0.3, 0.3, 0.3];
    const dark = filmPrint(gold, [2 ** -10, 2 ** -10, 2 ** -10]), mid = filmPrint(gold, [0.18, 0.18, 0.18]);
    const blend = (film: Vec3, amount: number, blacks: number, white = 1) => filmPrintBlend(profile, film, amount, { blacks, white });
    expect(blend(dark, 1, 0)).toEqual(dark);
    expect(blend(dark, 1, -60)).toEqual(blacksPrint(dark, -60));
    // The paper's black deepens or opens; white is unchanged.
    expect(blend(dark, 1, -60)[1]).toBeLessThan(dark[1] * 0.8);
    expect(blend(dark, 1, 60)[1]).toBeGreaterThan(dark[1] * 1.2);
    for (const v of blend([1, 1, 1], 1, -100)) expect(v).toBeCloseTo(1, 12);
    // Amount blends the stock's print with Blacks into the profile's (which carries its own).
    const half = blend(mid, 0.5, -40), f = blacksPrint(mid, -40);
    for (let k = 0; k < 3; k++) expect(half[k]).toBeCloseTo(profile[k] + 0.5 * (f[k] - profile[k]), 12);
  });

  it('takes positive Whites’ print stretch on the stock’s print, before Blacks', () => {
    const profile: Vec3 = [0.3, 0.3, 0.3], bright = filmPrint(gold, [0.9, 0.9, 0.9]), dark = filmPrint(gold, [2 ** -10, 2 ** -10, 2 ** -10]);
    const white = 1.25;
    const got = filmPrintBlend(profile, bright, 1, { blacks: 0, white });
    for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(adaptiveWhiteValue(bright[k], white), 12);
    expect(got[1]).toBeGreaterThan(bright[1]);
    // Below middle grey the stretch leaves the print alone, so Blacks sees the same shadows.
    expect(filmPrintBlend(profile, dark, 1, { blacks: -60, white })).toEqual(blacksPrint(dark, -60));
    const both = filmPrintBlend(profile, bright, 1, { blacks: -60, white });
    expect(both).toEqual(blacksPrint(bright.map(v => adaptiveWhiteValue(v, white)) as Vec3, -60));
  });

  it('inhibits more where a layer is denser', () => {
    const low = filmCorrection(gold, filmExposure(gold, [0.01, 0.01, 0.01]));
    const high = filmCorrection(gold, filmExposure(gold, [0.5, 0.5, 0.5]));
    for (let k = 0; k < 3; k++) expect(high[k]).toBeGreaterThan(low[k]);
  });

  it('packs both lattices and the curves into one texture', () => {
    const t = filmTextureData(gold);
    expect(t.depth).toBe(131);
    expect(t.data.length).toBe(65 * 65 * 131 * 4);
    const n = 65, curves = 65 * 65 * 130;
    expect(t.data[(curves + 255) * 4 + 1]).toBeCloseTo(gold.meta.couplers.curvesBefore[255 * 3 + 1], 5);
    expect(t.data[(curves + 256) * 4]).toBeCloseTo(gold.meta.couplers.curvesNorm[0], 5);
    expect(t.data[(n * n * n) * 4]).toBe(gold.b[0]);
  });
});

import { withLook } from '../film/looks';
import { defaultRecipe, filmStructureOf, normalizeRecipe } from '../film/recipe';
describe('picking a film stock', () => {
  it('turns on its couplers’ spread and its scatter, as darktable’s defaults', () => {
    const r = withLook(defaultRecipe('neutral'), 'film', 'gold200');
    expect(r.filmStructure).toBe(100);
    expect(filmStructureOf(r)).toEqual({ edges: 100, softness: 100 });
    expect(withLook(defaultRecipe('neutral'), 't3mujinpack', 'gold200').filmStructure).toBe(0);
    // A saved Film edges/softness pair gives way to the stock's own structure.
    expect(filmStructureOf(withLook(normalizeRecipe({ filmEdges: 150, filmSoftness: 0 })!, 'film', 'gold200'))).toEqual({ edges: 100, softness: 100 });
  });
});

import { PACK } from '../film/looks';
describe('Spectral Film', () => {
  it('has a baked file for every film, each rendering a rising grey ramp', () => {
    const files = Object.values(PACK.film.looks).map(l => l!.file);
    expect(files.length).toBe(22);
    for (const file of files) {
      const f = load(file.replace(/\.film$/, ''));
      const ramp = [-8, -5, -3, -1, 1, 3].map(ev => filmPrint(f, [0.18 * 2 ** ev, 0.18 * 2 ** ev, 0.18 * 2 ** ev] as Vec3)[1]);
      for (let i = 1; i < ramp.length; i++) expect(ramp[i], file).toBeGreaterThan(ramp[i - 1]);
    }
  }, 60_000);
});

import { lutBase } from '../film/looks';
describe('Spectral Film in the Look editor', () => {
  it('is not offered as a base LUT', () => {
    expect(lutBase('film', 'gold200')).toBeNull();
    expect(lutBase('t3mujinpack', 'gold200')).not.toBeNull();
  });
});

describe('the print\'s range on the histogram', () => {
  it('puts a negative\'s paper black and white inside the frame', () => {
    const { black, white } = filmPrintRange(load('kodak_portra_400'));
    expect(black * 255).toBeGreaterThan(10);
    expect(black * 255).toBeLessThan(20);
    expect(white * 255).toBeGreaterThan(210);
    expect(white * 255).toBeLessThan(225);
  });
  it('gives a slide scanned with levels a wider range than its print', () => {
    const neg = filmPrintRange(load('kodak_portra_400'));
    const b = readFileSync('public/looks/film/v2/fujifilm_velvia_100.film');
    const slide = filmPrintRange(parseFilm(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
    expect(slide.black).toBeLessThan(neg.black);
    expect(slide.white).toBeGreaterThan(neg.white);
    expect([neg.slide, slide.slide]).toEqual([false, true]);
  });
  it('opens towards 0 and 1 as Amount falls', () => {
    const f = load('kodak_portra_400');
    const full = filmPrintRange(f), half = filmPrintRange(f, 0.5);
    expect(half.black).toBeCloseTo(full.black / 2, 6);
    expect(1 - half.white).toBeCloseTo((1 - full.white) / 2, 6);
    expect(filmPrintRange(f, 0)).toEqual({ black: 0, white: 1, slide: false });
  });
});
