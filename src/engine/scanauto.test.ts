// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { filmPrint, filmUniforms, parseFilm, type FilmData } from './film';
import { LEVELS_OFF, scanLattice, scanUniforms, type FilmScanData, type ScanLevels } from './filmscan';
import { COLORCHECKER, greyCandidates, scanAuto, scanAutoStock, scanSample, SCAN_AUTO_SIZE } from './scanauto';
import type { Vec3 } from '../film/stocks';

const scanned = (name: string): FilmData => {
  const b = readFileSync(`public/looks/film/${name}.film`), film = parseFilm(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const scan = JSON.parse(readFileSync(`public/looks/film/scan/${name}.json`, 'utf8')) as FilmScanData;
  return { ...film, b: scanLattice(scan, film.meta.densityB, film.meta.n), scan };
};
const gold = scanned('kodak_gold_200'), stock = scanAutoStock(gold);
const W = SCAN_AUTO_SIZE, H = SCAN_AUTO_SIZE;
const BLACK = 0.031, WHITE = 0.9;

/** A prescan: scene light per pixel (exposed `stops` from normal, each channel times `light`) through the film. */
function prescan(scene: (x: number, y: number) => Vec3, stops = 0, light: Vec3 = [1, 1, 1], film = gold): Float32Array {
  const out = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = scene(x, y).map((c, k) => c * light[k] * 2 ** stops) as Vec3;
    out.set(scanSample(film, v), 3 * (y * W + x));
  }
  return out;
}
/** Greys from the ColorChecker black to its white, log-spaced across the frame. */
const greyRamp = (x: number): Vec3 => { const v = BLACK * (WHITE / BLACK) ** (x / (W - 1)); return [v, v, v]; };
/** Encoded scan of scene light, 0-255. */
const render = (x: Vec3, levels: ScanLevels = LEVELS_OFF, film = gold) => filmPrint(film, x, levels).map(v => v * 255);
const balanced = (d: Float32Array, levels: ScanLevels, i: number): Vec3 => [0, 1, 2].map(c => levels.a[c] * d[3 * i + c] + levels.b[c]) as Vec3;

describe('Auto levels: the stock constants', () => {
  it('derives Lth and the hue tolerance from the ColorChecker on the stock', () => {
    expect(COLORCHECKER).toHaveLength(24);
    // The neutrals are near-grey scene light; 18 % reflectance's patch (D4) about 0.19.
    expect(COLORCHECKER[21][1]).toBeCloseTo(0.19, 2);
    expect(stock.satFloor).toBeLessThan(stock.lth);
    expect(stock.lth).toBeGreaterThan(5);
    expect(stock.lth).toBeLessThan(25);
    expect(stock.hueTol).toBeGreaterThan(0.05);
    expect(stock.hueTol).toBeLessThan(0.35);
    expect(stock.dpr).toBeCloseTo(scanSample(gold, [0.18, 0.18, 0.18])[1], 9);
  });
});

describe('Auto levels (US6665434 light-source correction, US6160634 subject density)', () => {
  it('levels a grey scene at any exposure from -2 to +2 stops: no colour change, mid grey within 3 8-bit steps', () => {
    const normal = render([0.18, 0.18, 0.18], scanAuto(prescan(greyRamp), W, H, stock));
    for (let stops = -2; stops <= 2; stops += 0.5) {
      const d = prescan(greyRamp, stops), r = scanAuto(d, W, H, stock);
      expect(r.alpha, `${stops}`).toBe(0);
      expect(r.a).toEqual([1, 1, 1]);
      // b is the exposure shift alone, the same on every channel.
      for (const b of r.b) expect(b).toBeCloseTo(r.shift, 12);
      let g = 0;
      for (let i = 0; i < W * H; i++) g += d[3 * i + 1];
      expect(r.shift).toBeCloseTo(stock.dpr - g / (W * H), 9);
      const mid = render([0.18 * 2 ** stops, 0.18 * 2 ** stops, 0.18 * 2 ** stops], r);
      // The patent levels the frame's mean density, not mid grey's exposure: the film's toe and
      // shoulder leave mid grey within 3 steps (2.8 at +2 stops on Gold 200), against 20 to 60 without Auto.
      const off = render([0.18 * 2 ** stops, 0.18 * 2 ** stops, 0.18 * 2 ** stops]);
      mid.forEach((v, k) => {
        expect(Math.abs(v - normal[k]), `${stops} stops, channel ${k}`).toBeLessThan(3);
        if (stops) expect(Math.abs(off[k] - normal[k]), `${stops} stops off, channel ${k}`).toBeGreaterThan(10 * Math.abs(v - normal[k]));
      });
    }
  });

  it('removes a light source’s cast above the patent’s gate, within 0.01 D', () => {
    const d = prescan(greyRamp);
    for (let i = 0; i < W * H; i++) d[3 * i] += 0.4;
    const r = scanAuto(d, W, H, stock);
    expect(r.t).toBeCloseTo(1, 5);
    expect(r.h).toBeGreaterThan(0.3);
    expect(r.alpha).toBe(1);
    for (let i = 0; i < W * H; i += 97) {
      const v = balanced(d, r, i);
      expect(Math.abs(v[0] - v[1])).toBeLessThan(0.01);
      expect(Math.abs(v[2] - v[1])).toBeLessThan(0.01);
    }
  });

  it('leaves a small cast, below H = 0.15, as the patent leaves daylight frames', () => {
    const d = prescan(greyRamp);
    for (let i = 0; i < W * H; i++) d[3 * i] += 0.1;
    const r = scanAuto(d, W, H, stock);
    expect(r.h).toBeLessThan(0.15);
    expect(r.alpha).toBe(0);
    expect(r.b[0]).toBeCloseTo(r.b[2], 12);
  });

  it('corrects a grey scene lit by tungsten-like light, through the film', () => {
    // About 1.3 stops warmer red to blue than daylight.
    const light: Vec3 = [1.55, 1, 0.62];
    const d = prescan(greyRamp, 0, light), r = scanAuto(d, W, H, stock);
    expect(r.t).toBeGreaterThan(0.6);
    expect(r.alpha).toBeGreaterThan(0);
    const before = prescan(() => [0.18 * light[0], 0.18, 0.18 * light[2]], 0).slice(0, 3) as unknown as Vec3;
    const after = [0, 1, 2].map(c => before[c] + r.b[c]);
    const spread = (v: ArrayLike<number>) => Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2]);
    expect(spread(after)).toBeLessThan(spread(before) * (1 - r.alpha) + 0.03);
  });

  it('gives a frame that is mostly one saturated colour no colour correction', () => {
    const green = COLORCHECKER[13], sky = COLORCHECKER[2];
    const scene = (x: number, y: number): Vec3 => (y < 0.7 * H ? green : y < 0.9 * H ? sky : greyRamp(x));
    for (const stops of [-1, 0, 1]) {
      const r = scanAuto(prescan(scene, stops), W, H, stock);
      expect(r.alpha, `${stops}`).toBe(0);
      expect(r.b[0]).toBeCloseTo(r.b[1], 12);
      expect(r.b[2]).toBeCloseTo(r.b[1], 12);
    }
  });

  it('grows saturated regions into neighbours of their hue, leaving the greys as candidates', () => {
    // A red disc whose edge fades into grey over a few pixels, on a grey ramp.
    const red = COLORCHECKER[14];
    const scene = (x: number, y: number): Vec3 => {
      const r = Math.hypot(x - 64, y - 64), t = Math.min(1, Math.max(0, (34 - r) / 6));
      return greyRamp(x).map((g, k) => g + t * (red[k] - g)) as Vec3;
    };
    const d = prescan(scene), grey = greyCandidates(d, W, H, stock);
    // The disc and its fading edge are out, the grey background is in.
    expect(grey[64 * W + 64]).toBe(0);
    expect(grey[64 * W + 64 + 32]).toBe(0);
    expect(grey[5 * W + 5]).toBe(1);
    expect(grey[120 * W + 120]).toBe(1);
    // Without growing (an unreachable hue tolerance) the faint edge would count as grey.
    const plain = greyCandidates(d, W, H, { ...stock, hueTol: 0 });
    let grown = 0;
    for (let i = 0; i < W * H; i++) grown += plain[i] - grey[i];
    expect(grown).toBeGreaterThan(0);
  });

  it('with Auto off, is the fixed scan exactly', () => {
    for (const x of [[0.18, 0.18, 0.18], [0.6, 0.1, 0.05], [0.02, 0.04, 0.3]] as Vec3[]) expect(filmPrint(gold, x, LEVELS_OFF)).toEqual(filmPrint(gold, x));
    expect(filmUniforms(gold, 1)).toMatchObject(scanUniforms(gold.scan!, LEVELS_OFF));
  });

  it('keeps tone monotonic, with no new clipping from the ColorChecker black to its white', () => {
    for (const stops of [-2, -1, 0, 1, 2]) {
      const r = scanAuto(prescan(greyRamp, stops), W, H, stock);
      let last = -1;
      for (let s = Math.log2(BLACK / 0.18); s <= Math.log2(WHITE / 0.18) + 1e-9; s += 0.125) {
        const v = 0.18 * 2 ** (s + stops), g = render([v, v, v], r)[1];
        expect(g, `${stops} stops, ${s.toFixed(2)}`).toBeGreaterThan(last);
        expect(g).toBeGreaterThan(0.5);
        expect(g).toBeLessThan(254.5);
        last = g;
      }
    }
  });
});
