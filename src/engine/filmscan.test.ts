// SPDX-License-Identifier: GPL-3.0-or-later
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { balanceDensity, balanceTransmittance, LEVELS_OFF, negadoctor, scanDensity, scanEncode, scanFinish, scanLattice, scannerTransmittance, scanPixel, scanUniforms, SCAN_WAVELENGTHS, type FilmScanData, type Negadoctor } from './filmscan';
import { filmCorrection, filmDensity, filmExposure, filmPrint, parseFilm, type FilmData } from './film';
import { canScanFilm, recipeLookFile, withLook } from '../film/looks';
import { defaultRecipe, normalizeRecipe } from '../film/recipe';
import { applyCopiedSettings } from '../film/copysettings';
import { applyPreset } from '../film/presets';
import type { Vec3 } from '../film/stocks';

const film = (name: string): FilmData => { const b = readFileSync(`public/looks/film/${name}.film`); return parseFilm(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const scanData = (name: string): FilmScanData => JSON.parse(readFileSync(`public/looks/film/scan/${name}.json`, 'utf8'));
const SCANNED = readdirSync('public/looks/film/scan').filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''));
/** The film's density for a scene colour, as the Film stage develops it per pixel. */
const density = (f: FilmData, x: Vec3): Vec3 => { const e = filmExposure(f, x); return filmDensity(f, e, filmCorrection(f, e)); };
const Y = (v: Vec3) => 0.2627 * v[0] + 0.678 * v[1] + 0.0593 * v[2];

describe('Film Scan data', () => {
  it('covers the eleven colour negatives printed on paper, each complete', () => {
    expect(SCANNED.sort()).toEqual(['fujifilm_c200', 'fujifilm_pro_400h', 'fujifilm_xtra_400', 'kodak_ektar_100', 'kodak_gold_200', 'kodak_portra_160', 'kodak_portra_400', 'kodak_portra_800', 'kodak_portra_800_push1', 'kodak_portra_800_push2', 'kodak_ultramax_400']);
    for (const name of SCANNED) {
      const s = scanData(name);
      expect(s).toMatchObject({ version: 1, film: name });
      expect(s.statusM.length).toBe(SCAN_WAVELENGTHS * 3);
      expect(s.dye.length).toBe(SCAN_WAVELENGTHS * 3);
      expect(s.base.length).toBe(SCAN_WAVELENGTHS);
      // Status M, normalised per channel as spektrafilm's load_densitometer_data does.
      for (let c = 0; c < 3; c++) expect(s.statusM.filter((_, i) => i % 3 === c).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
      // The matrix keeps equal channels equal.
      for (let r = 0; r < 3; r++) expect(s.matrix[3 * r] + s.matrix[3 * r + 1] + s.matrix[3 * r + 2]).toBeCloseTo(1, 5);
    }
  });
});

describe('Film Scan (Status M read, grey balance, negadoctor)', () => {
  const gold = film('kodak_gold_200'), goldScan = scanData('kodak_gold_200');

  it('reads the unexposed film as its base: an orange mask, bluest channel densest', () => {
    const t = scannerTransmittance(goldScan, density(gold, [0, 0, 0]));
    expect(t[0]).toBeGreaterThan(t[1]);
    expect(t[1]).toBeGreaterThan(t[2]);
    expect(t).toEqual(goldScan.negadoctor.dmin.map(v => expect.closeTo(v, 5)));
  });

  it('ports negadoctor’s pixel maths (commit_params and _process_pixel) unchanged', () => {
    const p: Negadoctor = { dmin: [1.13, 0.49, 0.27], wbHigh: [1, 1.1, 0.9], wbLow: [1, 0.95, 1.05], dmax: 1.6, offset: -0.05, gamma: 4, softClip: 0.75, black: 0.0755, exposure: 0.9245 };
    const t: Vec3 = [0.2, 0.05, 0.02];
    // negadoctor.c, term by term in its own order.
    const want = [0, 1, 2].map(c => {
      const wbHigh = p.wbHigh[c] / p.dmax, offset = p.wbHigh[c] * p.offset * p.wbLow[c], black = -p.exposure * (1 + p.black);
      const logDensity = Math.log2(p.dmin[c] / Math.max(t[c], 2.3283064365386963e-10)) * -0.3010299956;
      const ten = 10 ** (wbHigh * logDensity + offset);
      const print = Math.max(-(p.exposure * ten + black), 0) ** p.gamma;
      return print > p.softClip ? p.softClip + (1 - 2 ** (-(print - p.softClip) / (1 - p.softClip) * 1.44269504)) * (1 - p.softClip) : print;
    });
    negadoctor(p, t).forEach((v, c) => expect(v).toBeCloseTo(want[c], 6));
    // Above the gloss threshold the highlight rolls off below 1.
    const bright = negadoctor({ ...p, exposure: 1.1 }, [0.05, 0.05, 0.05]);
    expect(Math.max(...bright)).toBeGreaterThan(p.softClip);
    expect(Math.max(...bright)).toBeLessThan(1);
  });

  it('maps each channel onto the green density of its own grey, exactly along the ramp', () => {
    const ramp = goldScan.greyRamp;
    for (let i = 0; i < ramp.length / 3; i += 7) {
      const d = balanceDensity(ramp, [ramp[3 * i], ramp[3 * i + 1], ramp[3 * i + 2]]);
      expect(d[0]).toBeCloseTo(ramp[3 * i + 1], 9);
      expect(d[2]).toBeCloseTo(ramp[3 * i + 1], 9);
    }
  });

  it('scans every stock’s greys neutral, from the ColorChecker black to its white, rising', () => {
    for (const name of SCANNED) {
      const f = film(name), s = scanData(name);
      let last = 0;
      for (let stops = Math.log2(0.031 / 0.18); stops <= Math.log2(0.9 / 0.18) + 1e-9; stops += 0.25) {
        const v = 0.18 * 2 ** stops;
        const out = scanPixel(s, density(f, [v, v, v]));
        const enc = out.map(scanEncode);
        expect((Math.max(...enc) - Math.min(...enc)) * 255, `${name} at ${stops.toFixed(2)} stops`).toBeLessThan(1);
        expect(Y(out)).toBeGreaterThan(last);
        last = Y(out);
      }
    }
  });

  it('keeps middle grey within a stop of the stock’s own print, a little brighter', () => {
    for (const name of SCANNED) {
      const f = film(name), s = scanData(name);
      const lin = (e: number) => (e <= 0.04045 ? e / 12.92 : ((e + 0.055) / 1.055) ** 2.4);
      const print = Y(filmPrint(f, [0.18, 0.18, 0.18]).map(lin) as Vec3);
      const ratio = Y(scanPixel(s, density(f, [0.18, 0.18, 0.18]))) / print;
      expect(ratio, name).toBeGreaterThan(1);
      expect(ratio, name).toBeLessThan(2);
    }
  });

  it('builds the lattice B the Film stage reads: the balanced density at each point', () => {
    const n = 9, domain = gold.meta.densityB;
    const lattice = scanLattice(goldScan, domain, n);
    expect(lattice.length).toBe(n ** 3 * 3);
    for (const [r, g, b] of [[0, 0, 0], [4, 2, 7], [8, 8, 8], [1, 6, 3]]) {
      const at = (k: number, i: number) => domain.lo[k] + (domain.hi[k] - domain.lo[k]) * i / (n - 1);
      const want = scanDensity(goldScan, scannerTransmittance(goldScan, [at(0, r), at(1, g), at(2, b)]));
      const o = 3 * ((b * n + g) * n + r);
      for (let k = 0; k < 3; k++) expect(lattice[o + k]).toBeCloseTo(want[k], 5);
    }
  });

  it('splits the scan without changing it: the balanced density, then negadoctor and the matrix', () => {
    // The scan as built before the split (balanceTransmittance, negadoctor, matrix), on the same densities.
    const before = (s: FilmScanData, cmy: Vec3): Vec3 => {
      const v = negadoctor(s.negadoctor, balanceTransmittance(s, scannerTransmittance(s, cmy))), m = s.matrix;
      return [0, 1, 2].map(r => m[3 * r] * v[0] + m[3 * r + 1] * v[1] + m[3 * r + 2] * v[2]) as Vec3;
    };
    for (const name of ['kodak_gold_200', 'fujifilm_c200', 'kodak_portra_800_push2']) {
      const f = film(name), s = scanData(name);
      for (let i = 0; i < 40; i++) {
        const x: Vec3 = [0.18 * 2 ** ((i % 7) - 4), 0.18 * 2 ** (((i * 3) % 9) - 5), 0.18 * 2 ** (((i * 5) % 8) - 4)];
        const cmy = density(f, x);
        const want = before(s, cmy), got = scanPixel(s, cmy);
        for (let k = 0; k < 3; k++) expect(got[k], `${name} ${x}`).toBeCloseTo(want[k], 9);
        expect(scanFinish(s, scanDensity(s, scannerTransmittance(s, cmy)), LEVELS_OFF)).toEqual(got);
      }
    }
  });

  it('finishes the lattice’s density within 0.4 of an 8-bit step of the scan computed directly', () => {
    const scanned: FilmData = { ...gold, b: scanLattice(goldScan, gold.meta.densityB, gold.meta.n), scan: goldScan };
    let worst = 0;
    for (let i = 0; i < 64; i++) {
      const y = 2 ** (-9 + ((i * 7) % 12));
      const x: Vec3 = [y * (0.1 + ((i * 13) % 10) / 10), y * (0.1 + ((i * 29) % 10) / 10), y * (0.1 + ((i * 17) % 10) / 10)];
      const direct = scanPixel(goldScan, density(gold, x)).map(scanEncode);
      filmPrint(scanned, x).forEach((v, k) => { worst = Math.max(worst, Math.abs(v - direct[k]) * 255); });
    }
    expect(worst).toBeLessThan(0.4);
  });

  it('folds Auto levels into negadoctor’s uniforms: the shader’s form equals scanFinish', () => {
    const levels = { a: [1.08, 1, 0.93] as Vec3, b: [0.05, -0.2, 0.11] as Vec3 };
    const u = scanUniforms(goldScan, levels);
    const [exposure, top, gamma, clip] = u.uScanTone;
    for (const d of [[0.1, 0.4, 0.2], [1.2, 1.0, 1.4], [2.4, 2.2, 2.0]] as Vec3[]) {
      const v = [0, 1, 2].map(c => {
        const print = Math.max(top - exposure * 10 ** (u.uScanOffset[c] - u.uScanSlope[c] * d[c]), 0), g = print ** gamma;
        return g > clip ? clip + (1 - Math.exp((clip - g) / (1 - clip))) * (1 - clip) : g;
      });
      const m = u.uScanMatrix, want = scanFinish(goldScan, d, levels);
      for (let r = 0; r < 3; r++) expect(m[3 * r] * v[0] + m[3 * r + 1] * v[1] + m[3 * r + 2] * v[2]).toBeCloseTo(want[r], 9);
    }
  });
});

describe('Film Scan in recipes', () => {
  const gold = withLook(defaultRecipe(), 'film', 'gold200');

  it('resolves a scanned colour negative to its scan file, and only those', () => {
    expect(recipeLookFile(gold)).toBe('film/kodak_gold_200.film');
    expect(recipeLookFile({ ...gold, filmOutput: 'scan' })).toBe('film/scan/kodak_gold_200.film');
    expect(canScanFilm(gold)).toBe(true);
    for (const stock of ['provia100f', 'vision500t', 'doublex'] as const) {
      const r = withLook(defaultRecipe(), 'film', stock);
      expect(canScanFilm(r), stock).toBe(false);
      expect(recipeLookFile({ ...r, filmOutput: 'scan' })).toBe(recipeLookFile(r));
    }
    expect(canScanFilm(defaultRecipe())).toBe(false);
    expect(canScanFilm({ ...gold, lookEnabled: false })).toBe(false);
  });

  it('saves Auto levels, carries it with the Look in Copy settings and presets, and opens anything else as off', () => {
    const auto = { ...gold, filmOutput: 'scan' as const, scanAuto: true as const };
    expect(normalizeRecipe(JSON.parse(JSON.stringify(auto)))!.scanAuto).toBe(true);
    expect(normalizeRecipe({ ...auto, scanAuto: 'yes' })!.scanAuto).toBeUndefined();
    expect(normalizeRecipe(JSON.parse(JSON.stringify(gold)))!.scanAuto).toBeUndefined();
    expect(applyCopiedSettings({ recipe: auto, groups: ['Look'] }, defaultRecipe()).scanAuto).toBe(true);
    expect(applyCopiedSettings({ recipe: gold, groups: ['Look'] }, auto).scanAuto).toBeUndefined();
    expect(applyCopiedSettings({ recipe: auto, groups: ['Sharpening'] }, defaultRecipe()).scanAuto).toBeUndefined();
    expect(applyPreset({ version: 1, id: '00000000-0000-0000-0000-000000000000', name: 'Scan', groups: ['Treatment'], recipe: auto }, defaultRecipe()).scanAuto).toBe(true);
  });

  it('saves Hypertone, carries it with the Look, and opens anything else as off', () => {
    const ht = { ...gold, filmOutput: 'scan' as const, scanHypertone: 60 };
    expect(normalizeRecipe(JSON.parse(JSON.stringify(ht)))!.scanHypertone).toBe(60);
    expect(normalizeRecipe({ ...ht, scanHypertone: 250 })!.scanHypertone).toBe(100);
    for (const bad of [0, -5, '60', null]) expect(normalizeRecipe({ ...ht, scanHypertone: bad })!.scanHypertone).toBeUndefined();
    expect(applyCopiedSettings({ recipe: ht, groups: ['Look'] }, defaultRecipe()).scanHypertone).toBe(60);
    expect(applyCopiedSettings({ recipe: ht, groups: ['Sharpening'] }, defaultRecipe()).scanHypertone).toBeUndefined();
    expect(applyPreset({ version: 1, id: '00000000-0000-0000-0000-000000000000', name: 'Scan', groups: ['Treatment'], recipe: ht }, defaultRecipe()).scanHypertone).toBe(60);
  });

  it('saves Scan, opens anything else as Print', () => {
    expect(normalizeRecipe(JSON.parse(JSON.stringify({ ...gold, filmOutput: 'scan' })))!.filmOutput).toBe('scan');
    expect(normalizeRecipe({ ...gold, filmOutput: 'print' })!.filmOutput).toBeUndefined();
    expect(normalizeRecipe(JSON.parse(JSON.stringify(gold)))!.filmOutput).toBeUndefined();
  });
});
