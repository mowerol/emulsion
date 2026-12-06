// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { filmPrint, parseFilm } from './film';
import { couplerSpread, filmEdgesGain } from './filmdev';
import { srgbOetf } from './color';
import type { Vec3 } from '../film/stocks';

const f32 = (name: string) => { const b = readFileSync(`src/engine/fixtures/${name}`); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const load = (name: string) => { const b = readFileSync(`public/looks/film/${name}.film`); return parseFilm(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const W = 64, H = 40;

describe('Film edges (darktable spektrafilm couplers, spatial part)', () => {
  const gold = load('kodak_gold_200');
  const input = f32('film-edges.in.f32');
  const enc = (v: number) => 255 * srgbOetf(Math.max(0, v));

  it('spreads the inhibitor as darktable: 20 µm, plus a 3 % tail of 200 µm', () => {
    const bank = couplerSpread(gold, 6);
    expect(bank[0].sigma).toBeCloseTo(20 / 6, 5);
    expect(bank.reduce((a, b) => a + b.weight, 0)).toBeCloseTo(0.97 + 0.03 * 0.9999, 5);
  });

  // Measured: the effect is up to 7.8 steps at the edges (Gold 200); this approach leaves 1.3 at
  // most, 0.16 on average. Provia 100F is a reversal film, with darktable's receiver term.
  for (const [name, limit] of [['kodak_gold_200', 1.6], ['fujifilm_provia_100f', 1.6]] as const) {
    it(`on ${name}, lands on darktable’s spatial render through the stock’s own per-pixel couplers`, () => {
      const film = load(name), perPixel = f32(`film-edges.${name}.perpixel.f32`), spread = f32(`film-edges.${name}.spread.f32`);
      const gain = filmEdgesGain(input, W, H, 50, film, 1, true);
      let effect = 0, error = 0, sum = 0;
      for (let i = 0; i < W * H; i++) {
        const x = [0, 1, 2].map(k => input[3 * i + k] * gain[3 * i + k]) as Vec3;
        const got = filmPrint(film, x);
        for (let k = 0; k < 3; k++) {
          const want = enc(spread[3 * i + k]);
          effect = Math.max(effect, Math.abs(want - enc(perPixel[3 * i + k])));
          const e = Math.abs(255 * got[k] - want);
          error = Math.max(error, e); sum += e;
        }
      }
      expect(effect).toBeGreaterThan(3);
      expect(error).toBeLessThan(limit);
      expect(sum / (W * H * 3)).toBeLessThan(0.3);
    });
  }

  it('does nothing at amount 0 or on a flat field', () => {
    expect([...filmEdgesGain(input, W, H, 50, gold, 0, false)].every(v => v === 1)).toBe(true);
    const flat = new Float32Array(16 * 16 * 3).fill(0.18);
    for (const v of filmEdgesGain(flat, 16, 16, 50, gold, 1, false)) expect(v).toBeCloseTo(1, 3);
  });
});

import { SLIDER } from '../film/recipe';
describe('Film structure slider', () => {
  it('runs to 100, the film’s own amount', () => {
    expect(SLIDER.filmStructure.max).toBe(100);
  });
});

import { filmCorrection, filmDevelop, filmExposure } from './film';
import { blur3, exposedFor, filmStructureLight, scatterOf } from './filmdev';
import { scatterImage } from './scatter';
describe('Film structure on the light the film sees (film version 2)', () => {
  // A small scene with edges and colour, at the OM-3's pixel pitch.
  const w = 72, h = 56, pixelUm = 36000 / 5220;
  const scene = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c: Vec3 = [0.12, 0.1, 0.08];
    if (x > 18 && x < 44 && y > 10 && y < 40) c = [0.9, 0.35, 0.12];
    if (x > 50 && y > 20) c = [0.03, 0.06, 0.2];
    if ((x >> 1) % 2 && y < 8) c = c.map(v => v * 3) as Vec3;
    scene.set(c, 3 * (y * w + x));
  }
  const at = (a: Float32Array, i: number) => [a[3 * i], a[3 * i + 1], a[3 * i + 2]] as Vec3;

  it('inverts the film’s exposure table', () => {
    const gold = load('kodak_gold_200');
    for (const x of [[0.18, 0.18, 0.18], [0.9, 0.3, 0.1], [0.02, 0.05, 0.2]] as Vec3[]) {
      const target = filmExposure(gold, x).map((v, k) => v + [0.03, -0.02, 0.05][k]) as Vec3;
      const got = filmExposure(gold, exposedFor(gold, target, x));
      for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(target[k], 4);
    }
  });

  it('stays finite and dark from no light (a Fit source undershoots below zero at hard edges)', () => {
    const gold = load('kodak_gold_200');
    const dark = filmExposure(gold, [0, 0, 0]);
    for (const guess of [[0, 0, 0], [0, 0.03, 0.02], [0.04, 0, 0.03]] as Vec3[]) for (const lift of [0.05, 0.3, 1]) {
      const got = exposedFor(gold, dark.map(v => v + lift) as Vec3, guess);
      for (const v of got) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeLessThan(10); }
    }
  });

  it('inverts a black and white film’s table, whose layers all see the same light', () => {
    // Its three layers are one sensitivity, so the Jacobian has rank 1: Newton's 3 × 3 step is
    // singular (on the GPU, fused rounding left it just non-zero and threw pixels far off: white
    // and black dots), and the light moves along grey instead.
    for (const name of ['kodak_doublex', 'kodak_trix']) {
      const film = load(name);
      for (const g of [0.0005, 0.01, 0.18, 2, 8]) for (const shift of [-0.3, 0.05, 0.4]) {
        const x: Vec3 = [g * 1.1, g, g * 0.85];
        const target = filmExposure(film, x).map(v => v + shift) as Vec3;
        const got = exposedFor(film, target, x);
        const e = filmExposure(film, got);
        for (let k = 0; k < 3; k++) expect(e[k]).toBeCloseTo(target[k], 3);
        // Its colour is kept: only the level moves.
        expect(got[0] / got[1]).toBeCloseTo(x[0] / x[1], 6);
      }
    }
  });

  it('on a stock, its own per-pixel couplers then develop darktable’s spatial result', () => {
    for (const [name, softness] of [['kodak_gold_200', 0], ['fujifilm_velvia_100', 0], ['kodak_gold_200', 1], ['fujifilm_velvia_100', 0.6]] as const) {
      const film = load(name);
      const light = filmStructureLight(scene, w, h, pixelUm, film, { softness, softnessScale: 1, edges: 1 }, true);
      // darktable: the layers' raw exposure scattered (sf_halation stage 1), its log (sf_sim_lograw),
      // then curve(e - blur(c(e))), the per-pixel couplers replaced by their spread.
      let raw: Float32Array = new Float32Array(w * h * 3);
      for (let i = 0; i < w * h; i++) raw.set(filmExposure(film, at(scene, i)).map(v => 10 ** v), 3 * i);
      if (softness) raw = scatterImage(raw, w, h, pixelUm, { ...scatterOf(film), amount: softness, scale: 1 });
      const e = raw.map(v => Math.log10(Math.max(v, 0) + 1e-10)), c = new Float32Array(w * h * 3);
      for (let i = 0; i < w * h; i++) c.set(filmCorrection(film, at(e, i)), 3 * i);
      const spread = new Float32Array(c.length);
      for (const comp of couplerSpread(film, pixelUm)) { const b = blur3(c, w, h, comp.sigma); for (let i = 0; i < c.length; i++) spread[i] += comp.weight * b[i]; }
      let worst = 0;
      for (let i = 0; i < w * h; i++) {
        const want = filmDevelop(film, at(e, i), at(spread, i)), got = filmPrint(film, at(light, i));
        for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(got[k] - want[k]) * 255);
      }
      expect(worst).toBeLessThan(0.05);
    }
  });

  it('is the old light gain under a look that is not a stock, and nothing at 0', () => {
    const portra = load('kodak_portra_400');
    const light = filmStructureLight(scene, w, h, pixelUm, portra, { softness: 0, softnessScale: 1, edges: 0.7 }, false);
    const gain = filmEdgesGain(scene, w, h, pixelUm, portra, 0.7, false);
    for (let i = 0; i < light.length; i++) expect(light[i]).toBeCloseTo(scene[i] * gain[i], 6);
    expect(filmStructureLight(scene, w, h, pixelUm, portra, { softness: 0, softnessScale: 1, edges: 0 }, false)).toEqual(scene);
  });
});
