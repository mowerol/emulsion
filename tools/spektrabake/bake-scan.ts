// SPDX-License-Identifier: GPL-3.0-or-later
// Bakes the Scan route's data for each colour negative (public/looks/film/scan/<film>.json), read by
// src/engine/filmscan.ts. Plan: docs/plans/film-scan.md.
//   node tools/spektrabake/bake-scan.ts            (after tools/spektrabake/build.sh)
// What comes from where:
// - Status M: spektrafilm 63e0b34's digitised table, resampled as its load_densitometer_data does
//   (np.interp, which holds the end values; negatives to 0; each channel normalised to sum 1).
// - Dye and base spectra: the stock's profile in darktable's data pack 0.3.3, as the engine reads it.
// - Grey balance: the stock's neutral grey ramp as Status M reads it (filmscan.ts balanceDensity).
// - negadoctor: Dmin is the stock's unexposed film (its Dmin picker on the film's clear edge); its
//   D max, offset, paper black and print exposure pickers (negadoctor.c apply_auto_*), in its order,
//   on a reference scene exposed on the stock: a ColorChecker's white (90 %) and black (3.1 %); the
//   shadow and highlight balance solved to keep those neutral (1 after the grey balance); paper
//   grade and gloss from its "color film" preset (init_presets).
// - The matrix: per stock, least squares on chromaticity from the scan's channels to the stock's
//   print (darktable's engine, `spektrabake scanfit`), over scene colours 2 stops either side of
//   grey in each channel, each row summing to 1 so equal channels stay neutral.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { balancedTransmittance, negadoctor, RAMP_STOPS, scannerTransmittance, SCAN_WAVELENGTHS, type FilmScanData, type Negadoctor } from '../../src/engine/filmscan.ts';

type Vec3 = [number, number, number];
const here = dirname(fileURLToPath(import.meta.url));
const cache = join(here, '.cache');
const outDir = join(here, '../../public/looks/film/scan');

/** Colour negatives printed on photographic paper. Cinema negatives (printed on 2383) want a printing-density (ADX) read, and black-and-white a mono inversion: not in this version. */
export const SCAN_FILMS = ['fujifilm_c200', 'fujifilm_pro_400h', 'fujifilm_xtra_400', 'kodak_ektar_100', 'kodak_gold_200', 'kodak_portra_160', 'kodak_portra_400', 'kodak_portra_800', 'kodak_portra_800_push1', 'kodak_portra_800_push2', 'kodak_ultramax_400'];

const WL = Array.from({ length: SCAN_WAVELENGTHS }, (_, i) => 380 + 5 * i);

function statusM(): number[] {
  const out = new Array(SCAN_WAVELENGTHS * 3).fill(0);
  ['r', 'g', 'b'].forEach((ch, c) => {
    const rows = readFileSync(join(cache, `status_M/responsivity_${ch}.csv`), 'utf8').trim().split('\n').map(l => l.split(',').map(Number)).sort((a, b) => a[0] - b[0]);
    const interp = (x: number) => {
      if (x <= rows[0][0]) return rows[0][1];
      if (x >= rows[rows.length - 1][0]) return rows[rows.length - 1][1];
      let i = 1; while (rows[i][0] < x) i++;
      const [x0, y0] = rows[i - 1], [x1, y1] = rows[i];
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    };
    const v = WL.map(w => Math.max(0, interp(w)));
    const sum = v.reduce((a, b) => a + b, 0);
    v.forEach((y, l) => { out[3 * l + c] = y / sum; });
  });
  return out;
}

function profile(film: string) {
  const d = JSON.parse(readFileSync(join(cache, `pack/profiles/${film}.json`), 'utf8'));
  const cd = d.data.channel_density as (number | null)[][], bd = d.data.base_density as (number | null)[];
  if (cd.length !== SCAN_WAVELENGTHS || bd.length !== SCAN_WAVELENGTHS || bd.some(v => Array.isArray(v))) throw new Error(`${film}: unexpected spectra`);
  return { dye: cd.flatMap(r => r.map(v => (v === null || !Number.isFinite(v) ? null : v))), base: bd.map(v => (v === null || !Number.isFinite(v) ? null : v)) };
}

/** darktable's engine on scene colours (linear Rec.2020): film density and the finished print. */
function scanfit(film: string, scene: Vec3[]): { cmy: Vec3; print: Vec3 }[] {
  const tmp = join(cache, 'scanfit');
  mkdirSync(tmp, { recursive: true });
  const inp = join(tmp, `${film}.in.f32`), outp = join(tmp, `${film}.out.f32`);
  writeFileSync(inp, Buffer.from(Float32Array.from(scene.flat()).buffer));
  execFileSync(join(cache, 'spektrabake'), ['scanfit', join(cache, 'pack'), film, inp, String(scene.length), outp]);
  const raw = readFileSync(outp);
  const o = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  return scene.map((_, i) => ({ cmy: [o[6 * i], o[6 * i + 1], o[6 * i + 2]], print: [o[6 * i + 3], o[6 * i + 4], o[6 * i + 5]] }));
}

const Y = (v: Vec3) => 0.2627 * v[0] + 0.678 * v[1] + 0.0593 * v[2];
const apply = (m: number[], v: Vec3): Vec3 => [0, 1, 2].map(r => m[3 * r] * v[0] + m[3 * r + 1] * v[1] + m[3 * r + 2] * v[2]) as Vec3;
const chroma = (v: Vec3): Vec3 => { const s = v[0] + v[1] + v[2]; return [v[0] / s, v[1] / s, v[2] / s]; };

/** Each row: least squares m·x̂ ≈ ŷ_r over samples, with m summing to 1 (equal channels stay equal). */
function fitMatrix(xs: Vec3[], ys: Vec3[]): number[] {
  const m: number[] = [];
  for (let r = 0; r < 3; r++) {
    // Substitute m2 = 1 - m0 - m1: minimise Σ (m0 (x0 - x2) + m1 (x1 - x2) - (y_r - x2))².
    let a00 = 0, a01 = 0, a11 = 0, b0 = 0, b1 = 0;
    xs.forEach((x, i) => {
      const u = x[0] - x[2], v = x[1] - x[2], t = ys[i][r] - x[2];
      a00 += u * u; a01 += u * v; a11 += v * v; b0 += u * t; b1 += v * t;
    });
    const det = a00 * a11 - a01 * a01;
    const m0 = (b0 * a11 - b1 * a01) / det, m1 = (a00 * b1 - a01 * b0) / det;
    m.push(m0, m1, 1 - m0 - m1);
  }
  return m;
}

const PRESET: Negadoctor = { dmin: [1, 1, 1], wbHigh: [1, 1, 1], wbLow: [1, 1, 1], dmax: 1.6, offset: -0.05, gamma: 4, softClip: 0.75, black: 0.0755, exposure: 0.9245 };
const grey = (stops: number): Vec3 => { const v = 0.18 * 2 ** stops; return [v, v, v]; };
const round = (v: number) => Number(v.toPrecision(7));

function bake(film: string, sm: number[]) {
  const { dye, base } = profile(film);
  const meta = (() => {
    const buf = readFileSync(join(here, `../../public/looks/film/${film}.film`));
    return JSON.parse(buf.subarray(12, 12 + buf.readUInt32LE(8)).toString('utf8'));
  })();
  const stops = [-2, -1, 0, 1, 2];
  const grid: Vec3[] = [];
  for (const r of stops) for (const g of stops) for (const b of stops) grid.push([0.18 * 2 ** r, 0.18 * 2 ** g, 0.18 * 2 ** b]);
  // The reference scene negadoctor's pickers are applied to: a ColorChecker's white (90 %
  // reflectance) and black (3.1 %), lit so 18 % grey is scene 0.18.
  const WHITE = Math.log2(0.9 / 0.18), BLACK = Math.log2(0.031 / 0.18);
  const greys = [BLACK, -2, -1, 0, 1, 2, WHITE].map(grey);
  const ramp = RAMP_STOPS.map(grey);
  const runs = scanfit(film, [[0, 0, 0], ...greys, ...grid, ...ramp]);
  const [clear, ...rest] = runs;
  const greyRuns = rest.slice(0, greys.length), gridRuns = rest.slice(greys.length, greys.length + grid.length), rampRuns = rest.slice(greys.length + grid.length);
  const black = greyRuns[0], white = greyRuns[greys.length - 1], mid = greyRuns[3];
  const scan: FilmScanData = { version: 1, film, statusM: sm, dye, base, greyRamp: [], negadoctor: { ...PRESET }, matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const p = scan.negadoctor;
  const TH = 2.3283064365386963e-10;
  // negadoctor's pickers in its order (negadoctor.c apply_auto_*), on the reference scene.
  // Dmin: the unexposed film.
  p.dmin = scannerTransmittance(scan, clear.cmy);
  // The grey ramp, as density above the base, kept increasing.
  scan.greyRamp = rampRuns.flatMap(run => scannerTransmittance(scan, run.cmy).map((t, c) => Math.log10(p.dmin[c] / Math.max(t, TH))));
  for (let i = 3; i < scan.greyRamp.length; i++) scan.greyRamp[i] = Math.max(scan.greyRamp[i], scan.greyRamp[i - 3] + 1e-6);
  // Everything after reads the balanced film.
  const T = (cmy: Vec3) => balancedTransmittance(scan, cmy);
  const above = (cmy: Vec3) => T(cmy).map((t, c) => Math.log10(p.dmin[c] / Math.max(t, TH))) as Vec3;
  const dBlack = above(black.cmy), dWhite = above(white.cmy);
  // D max (apply_auto_Dmax): the densest area, the white; the max over channels.
  p.dmax = Math.max(...dWhite);
  // Offset (apply_auto_offset): the clearest area, the black; the min over channels.
  p.offset = Math.min(...dBlack.map(d => d / p.dmax));
  // Shadow and highlight balance: negadoctor's corrected density is, per channel, an affine map of
  // the density above the base, wb_high·(offset·wb_low − D/D max). Solved exactly so the black and
  // the white come out neutral, green as the reference: the two-point per-channel gain and offset
  // in density of Fuji's grey balance (US6665434). negadoctor's own pickers (apply_auto_WB_low/high)
  // only neutralise the highlight and leave the shadows tinted on these negatives.
  const A = p.offset - dBlack[1] / p.dmax, B = p.offset - dWhite[1] / p.dmax;
  p.wbHigh = dBlack.map((_, c) => (A - B) * p.dmax / (dWhite[c] - dBlack[c])) as Vec3;
  p.wbLow = dBlack.map((d, c) => (A / p.wbHigh[c] + d / p.dmax) / p.offset) as Vec3;
  // Paper black (apply_auto_black) on the black, then print exposure (apply_auto_exposure) on the white.
  p.black = Math.max(...dBlack.map((d, c) => 0.1 - (1 - 10 ** (-d * p.wbHigh[c] / p.dmax + p.wbLow[c] * p.offset * p.wbHigh[c]))));
  p.exposure = Math.min(...dWhite.map((d, c) => 0.96 / (1 - 10 ** (-d * p.wbHigh[c] / p.dmax + p.wbLow[c] * p.offset) + p.black)));
  // The matrix keeps the print's colours.
  const xs: Vec3[] = [], ys: Vec3[] = [];
  for (const run of gridRuns) {
    const sv = negadoctor(p, T(run.cmy));
    if (Y(run.print) < 0.01 || Math.max(...run.print) > 0.95 || Math.min(...sv) <= 0) continue;
    xs.push(chroma(sv)); ys.push(chroma(run.print));
  }
  scan.matrix = fitMatrix(xs, ys);
  const midRatio = Y(apply(scan.matrix, negadoctor(p, T(mid.cmy)))) / Y(mid.print);
  // Report: grey balance and how far the scan's chromaticity sits from the print's.
  const greyErr = greyRuns.map(run => { const v = apply(scan.matrix, negadoctor(p, T(run.cmy))); return Math.max(...v) / Math.min(...v); });
  const chromaErr = gridRuns.map(run => { const a = chroma(apply(scan.matrix, negadoctor(p, T(run.cmy)))), b = chroma(run.print); return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); });
  chromaErr.sort((a, b) => a - b);
  console.log(`${film}: D max ${p.dmax.toFixed(3)} offset ${p.offset.toFixed(3)} black ${p.black.toFixed(4)} exposure ${p.exposure.toFixed(4)}, mid-grey vs print ${midRatio.toFixed(3)}, grey max/min ${greyErr.map(e => e.toFixed(3)).join(' ')}, chromaticity error median ${chromaErr[chromaErr.length >> 1].toFixed(4)} p95 ${chromaErr[Math.floor(chromaErr.length * 0.95)].toFixed(4)}, densityB n ${meta.n}`);
  const out: FilmScanData = {
    ...scan, greyRamp: scan.greyRamp.map(round), statusM: sm.map(round), dye: dye.map(v => (v === null ? null : round(v))), base: base.map(v => (v === null ? null : round(v))),
    negadoctor: { ...p, dmin: p.dmin.map(round) as Vec3, wbLow: p.wbLow.map(round) as Vec3, wbHigh: p.wbHigh.map(round) as Vec3, exposure: round(p.exposure) },
    matrix: scan.matrix.map(round),
  };
  writeFileSync(join(outDir, `${film}.json`), JSON.stringify(out) + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(outDir, { recursive: true });
  const sm = statusM();
  for (const film of process.argv.slice(2).length ? process.argv.slice(2) : SCAN_FILMS) bake(film, sm);
}
