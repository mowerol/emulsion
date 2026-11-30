// Copyright (C) 2020-2023 darktable developers (the ColorChecker reference values).
// Auto levels for Film Scan: a lab scanner's per-frame correction of the negative, between the
// stock's grey balance and the inversion (engine/filmscan.ts ScanLevels: d' = a·d + b on the balanced
// density). Plan: docs/plans/frontier-scan-next.md, Part 1. Research: docs/research/film-scanning.md
// §8.2, §8.4, §8.7.
//
// An independent implementation of the methods Fujifilm published in its patents, from their text:
// - US6665434 (Yamaguchi, 1999), the light-source correction. Grey candidates: each channel
//   normalised per frame, Dj' = 100·(Dj − Djmin)/(Djmax − Djmin) (step 164); saturation and hue on
//   the plane R + G + B = 0 (step 166); pixels above a threshold Lth are saturated, and saturated
//   regions grow into 8-neighbours of similar hue until nothing changes (steps 168-170); the rest are
//   the grey candidates (step 172). The highlight pixels are taken from the candidates, from the
//   high end of a histogram of the three-colour average density (step 106); their mean, after the
//   grey balance, is the light-source colour, whose vector HL on the plane has the size H (steps
//   108-112). T is the minimum cosine between HL and each pixel's vector on the plane (steps 116-122).
//   The correction C = α·HL (step 126), α = 0 below T = 0.2 or H = 0.15 and growing above them (FIG.
//   12's example), is removed after the grey balance (step 216).
// - US6160634 (Terashita, 1995), the subject density: the frame's mean density Dp0, which the patent
//   allows when no subject or face detector is used, is moved to a density Dpr predetermined for the
//   medium (the table "shifted along its vertical axis"); its 0.05 D density scale bins the histogram.
// No vendor software, binaries, decompiled code or extracted tables are used.
//
// What the patents leave open, and our choices (Oli, 2026-11-30):
// - Lth: halfway between the most saturated neutral and the least saturated colour of a ColorChecker
//   exposed on the stock and normalised as a frame is (scanAutoStock), as Film Scan sets negadoctor's
//   pickers from a reference scene. The ColorChecker is X-Rite's 24 patches after 2014, CIE Lab D50,
//   from darktable src/common/colorchecker.h at c247126f9a7a2c3cdfc0f675a7698c24710438ca.
// - Hue tolerance for the growing: half the median gap between the ColorChecker colours' hues on the
//   plane, measured the same way. A neighbour grows only when its saturation is above the most
//   saturated neutral patch's, below which a hue is not meaningful.
// - The highlight pixels: the top 5 % of the candidates (US6160634's highlight point), in whole
//   0.05 D bins.
// - H's units: density on the plane, of the grey-balanced data (step 102's "normalized" data is the
//   grey balance's output); T over all pixels with any colour (the patent's main form).
// - α's growth: linear from T = 0.2 to full at 0.6 (FIG. 9's frame under another light source has a
//   minimum cosine of about 0.6), times linear from H = 0.15 to full at 0.3 (twice the threshold).
//   The patent gives no shape or upper bound.
// - Dpr: the density of the stock's own 18 % grey at normal exposure (film-scanning.md §8.7), so a
//   correctly exposed average frame is left alone. Dp0 is measured after the colour correction, as
//   the patent maps the subject density after its colour tables.
// - Measured on the photo as the camera exposed it (Exposure 0, as-shot white balance), so Exposure
//   and white balance still act on top and a drag never measures again.
// Deviations: US6665434 groups frames across a roll and averages their correction (steps 130-136);
// Emulsion corrects one photo at a time, with no pooling. Its grey-axis fit (steps 160-192) is pooled
// over the roll and corrects the film and its processing, which Film Scan's per-stock grey balance
// already does, so it is not run per photo (a = 1).
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Vec3 } from '../film/stocks';
import { XYZ_TO_REC2020 } from './colorbalance';
import { filmCorrection, filmDensity, filmExposure, filmLatticeB, type FilmData } from './film';
import { LEVELS_OFF, type ScanLevels } from './filmscan';

/** The prescan's size: the whole photo at 128 × 128 (engine/scanautogpu.ts). */
export const SCAN_AUTO_SIZE = 128;

/** X-Rite ColorChecker 24 after 2014, CIE Lab D50 (darktable xrite_24_2014), row by row; the last six are the neutrals. */
const COLORCHECKER_LAB: Vec3[] = [
  [37.54, 14.37, 14.92], [64.66, 19.27, 17.50], [49.32, -3.82, -22.54], [43.46, -12.74, 22.72], [54.94, 9.61, -24.79], [70.48, -32.26, -0.37],
  [62.73, 35.83, 56.50], [39.43, 10.75, -45.17], [50.57, 48.64, 16.67], [30.10, 22.54, -20.87], [71.77, -24.13, 58.19], [71.51, 18.24, 67.37],
  [28.37, 15.42, -49.80], [54.38, -39.72, 32.27], [42.43, 51.05, 28.62], [81.80, 2.67, 80.41], [50.63, 51.28, -14.12], [49.57, -29.71, -28.32],
  [95.19, -1.03, 2.93], [81.29, -0.57, 0.44], [66.89, -0.75, -0.06], [50.76, -0.13, 0.14], [35.63, -0.46, -0.48], [20.64, 0.07, -0.46],
];

/** Bradford D50 to D65 (Lindbloom). */
const BRADFORD_D50_D65 = [[0.9555766, -0.0230393, 0.0631636], [-0.0282895, 1.0099416, 0.0210077], [0.0122982, -0.0204830, 1.3299098]];
const mul = (m: number[][], v: Vec3): Vec3 => [0, 1, 2].map(r => m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2]) as Vec3;

/** A ColorChecker patch as scene light, linear Rec.2020 with a D65 white (the Film stage's input). */
export function colorCheckerLight(lab: Vec3): Vec3 {
  const f = (t: number) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
  const fy = (lab[0] + 16) / 116;
  const xyz: Vec3 = [0.9642 * f(fy + lab[1] / 500), f(fy), 0.8251 * f(fy - lab[2] / 200)];
  return mul(XYZ_TO_REC2020 as number[][], mul(BRADFORD_D50_D65, xyz));
}
export const COLORCHECKER: Vec3[] = COLORCHECKER_LAB.map(colorCheckerLight);

/** A scanned film's balanced density for scene light: lattice A, the couplers, the curves, lattice B (what the prescan reads). */
export function scanSample(film: FilmData, x: Vec3): Vec3 {
  const e = filmExposure(film, x);
  return filmLatticeB(film, filmDensity(film, e, filmCorrection(film, e)));
}

/** What Auto levels needs from a stock, from its reference ColorChecker. */
export interface ScanAutoStock {
  /** Dpr: the green balanced density of 18 % grey at normal exposure. */
  dpr: number;
  /** Lth, in the normalised units (0-100). */
  lth: number;
  /** The most saturated neutral patch: below it a hue isn't meaningful. */
  satFloor: number;
  /** Hue tolerance for the growing, radians. */
  hueTol: number;
}

const SQ2 = Math.SQRT2, SQ6 = Math.sqrt(6);
/** A point's coordinates on the plane R + G + B = 0. */
const plane = (r: number, g: number, b: number): [number, number] => [(r - g) / SQ2, (r + g - 2 * b) / SQ6];

/** Per-channel min and max over samples (n × RGB). */
function ranges(d: ArrayLike<number>, n: number): { lo: Vec3; hi: Vec3 } {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const v = d[3 * i + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
  return { lo, hi };
}

/** Saturation and hue of each sample, normalised per channel as US6665434 step 164. */
function satHue(d: ArrayLike<number>, n: number): { sat: Float32Array; hue: Float32Array } {
  const { lo, hi } = ranges(d, n);
  const k = [0, 1, 2].map(c => (hi[c] > lo[c] ? 100 / (hi[c] - lo[c]) : 0));
  const sat = new Float32Array(n), hue = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [x, y] = plane((d[3 * i] - lo[0]) * k[0], (d[3 * i + 1] - lo[1]) * k[1], (d[3 * i + 2] - lo[2]) * k[2]);
    sat[i] = Math.hypot(x, y);
    hue[i] = Math.atan2(y, x);
  }
  return { sat, hue };
}

const angle = (a: number, b: number) => { const d = Math.abs(a - b) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d; };

/** The stock's Auto levels constants, from a ColorChecker exposed on it at normal exposure. */
export function scanAutoStock(film: FilmData): ScanAutoStock {
  const d = COLORCHECKER.flatMap(x => scanSample(film, x));
  const { sat, hue } = satHue(d, COLORCHECKER.length);
  const colours = Array.from(sat.subarray(0, 18)), neutrals = Array.from(sat.subarray(18));
  const satFloor = Math.max(...neutrals);
  const lth = (satFloor + Math.min(...colours)) / 2;
  const hues = Array.from(hue.subarray(0, 18)).sort((a, b) => a - b);
  const gaps = hues.map((h, i) => (i ? h - hues[i - 1] : h + 2 * Math.PI - hues[hues.length - 1])).sort((a, b) => a - b);
  const median = (gaps[8] + gaps[9]) / 2;
  return { dpr: scanSample(film, [0.18, 0.18, 0.18])[1], lth, satFloor, hueTol: median / 2 };
}

/** What Auto levels found, for tests and the probe. */
export interface ScanAutoResult extends ScanLevels {
  /** Grey candidates (US6665434 step 172). */
  candidates: number;
  highlights: number;
  /** The light-source vector HL (density, per channel, its mean removed), its size H, the correlation T and the strength α. */
  hl: Vec3;
  h: number;
  t: number;
  alpha: number;
  /** The frame's mean green density after the colour correction, and the shift to Dpr. */
  dp0: number;
  shift: number;
}

const ramp = (v: number, lo: number, hi: number) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

/** The grey candidates (US6665434 steps 162-172) of a w × h frame of balanced densities. */
export function greyCandidates(d: ArrayLike<number>, w: number, h: number, stock: ScanAutoStock): Uint8Array {
  const n = w * h, { sat, hue } = satHue(d, n);
  const saturated = new Uint8Array(n), queue = new Int32Array(n);
  let end = 0;
  for (let i = 0; i < n; i++) if (sat[i] > stock.lth) { saturated[i] = 1; queue[end++] = i; }
  // Grow into 8-neighbours of similar hue until nothing changes (each pixel enters the queue once).
  for (let q = 0; q < end; q++) {
    const i = queue[q], x = i % w, y = (i - x) / w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < w && ny < h) {
        const j = ny * w + nx;
        if (!saturated[j] && sat[j] > stock.satFloor && angle(hue[j], hue[i]) < stock.hueTol) { saturated[j] = 1; queue[end++] = j; }
      }
    }
  }
  return saturated.map(s => 1 - s);
}

/** Auto levels for a w × h frame of balanced densities (the prescan: RGB per pixel, row by row). */
export function scanAuto(d: ArrayLike<number>, w: number, h: number, stock: ScanAutoStock): ScanAutoResult {
  const n = w * h, grey = greyCandidates(d, w, h, stock);
  let candidates = 0;
  for (let i = 0; i < n; i++) candidates += grey[i];
  // Highlight pixels (step 106): the candidates in the densest 0.05 D bins of the three-colour
  // average, from the high end until they make up 5 %.
  const hl: Vec3 = [0, 0, 0];
  let highlights = 0;
  if (candidates) {
    const avg = (i: number) => (d[3 * i] + d[3 * i + 1] + d[3 * i + 2]) / 3;
    const bin = (i: number) => Math.floor(avg(i) / 0.05);
    const counts = new Map<number, number>();
    for (let i = 0; i < n; i++) if (grey[i]) counts.set(bin(i), (counts.get(bin(i)) ?? 0) + 1);
    const bins = [...counts.keys()].sort((a, b) => b - a);
    let cut = bins[0], total = 0;
    for (const b of bins) { cut = b; total += counts.get(b)!; if (total >= 0.05 * candidates) break; }
    for (let i = 0; i < n; i++) if (grey[i] && bin(i) >= cut) { highlights++; for (let c = 0; c < 3; c++) hl[c] += d[3 * i + c]; }
    // The light-source colour: their mean, as a vector on the plane R + G + B = 0 (step 112).
    const m = (hl[0] + hl[1] + hl[2]) / (3 * highlights);
    for (let c = 0; c < 3; c++) hl[c] = hl[c] / highlights - m;
  }
  const H = Math.hypot(...hl);
  // T (steps 116-122): the minimum cosine between HL and each pixel's vector.
  let T = 1;
  if (H > 0) for (let i = 0; i < n; i++) {
    const r = d[3 * i], g = d[3 * i + 1], b = d[3 * i + 2], m = (r + g + b) / 3;
    const v = [r - m, g - m, b - m], len = Math.hypot(v[0], v[1], v[2]);
    if (len > 1e-6) T = Math.min(T, (v[0] * hl[0] + v[1] * hl[1] + v[2] * hl[2]) / (len * H));
  }
  const alpha = H > 0 ? ramp(T, 0.2, 0.6) * ramp(H, 0.15, 0.3) : 0;
  // Subject density (US6160634): the mean green after the correction, moved to the stock's 18 % grey.
  let g = 0;
  for (let i = 0; i < n; i++) g += d[3 * i + 1];
  const dp0 = g / n - alpha * hl[1], shift = stock.dpr - dp0;
  return {
    a: [1, 1, 1],
    b: [0, 1, 2].map(c => shift - alpha * hl[c]) as Vec3,
    candidates, highlights, hl, h: H, t: T, alpha, dp0, shift,
  };
}

export { LEVELS_OFF };
