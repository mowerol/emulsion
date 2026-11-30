// Hypertone for Film Scan: a lab scanner's dynamic range compression ("dodging"), on the negative's
// levelled density before the inversion (engine/filmscan.ts scanFinish's `shift`). Plan:
// docs/plans/frontier-scan-next.md, Part 2. Research: docs/research/film-scanning.md §8.3.
//
// An independent implementation of the method Fujifilm published in US6101273 (priority 1995), from
// its text, with US6987589 (priority 1996) describing the same chain:
// - The signal is image density after the grey balance, brightness and gradation table (LUT 15)
//   and the colour matrix (MTX 16), large where the scene is bright ("the portion, in which the
//   image signal value is large, i.e. the bright portion").
// - Its luminance, Y = 0.3R + 0.59G + 0.11B (Eq. 2), is blurred "in two-dimensional directions" by
//   an unsharp mask whose "diameter of the half-width" is preferably 0.5 to 2 mm on 135 film (LPF 18).
// - The blurred luminance goes through a compression table f(α), a straight line of slope α < 0
//   around Y0, "within the range of 0.50 to 0.70 and corresponds to approximately the same image
//   density as the flesh color, preferably a value of 0.6" (LUT 19), and the result is added to
//   each colour signal (adder 20). The "rate of dynamic range compression" is the slope 1 + α; the
//   patent's worked example is a rate of 1/4.
// No vendor software, binaries, decompiled code or extracted tables are used.
//
// What the patent leaves open, and our choices (Oli, 2026-11-30):
// - Strength: one slider, 0-100, sets α = -0.75 · amount / 100, so 100 is the patent's rate 1/4.
//   The patent's α(DR) (0 below DRth, clipped at αmax above DRmax, FIG. 8) has no published values,
//   so the user sets α by eye.
// - The bright and dark segments fl(αl) and fd(αd) (Eq. 1) are not used: they keep the extremes
//   within LUT 21's range G, whose bounds Ymax' and Ymin' are unpublished.
// - The filter: a Gaussian (the patent names no type; US6987589 uses an IIR low-pass) whose full width
//   at half maximum is 1 mm on the 36 mm frame, the middle of the preferred range, over the whole
//   uncropped photo, so crop and zoom don't change it.
// - Y0: the patent gives 0.6 with no units, tied to flesh density, so Y0 is the luminance of the
//   stock's ColorChecker light-skin patch exposed normally on the film, in the same density.
// Deviations: the patent takes the luminance after its colour matrix; Film Scan's 3×3 acts on linear
// light after negadoctor's paper curve, so the luminance is of the balanced, levelled density
// before it. The map is made from the light the film sees before Film structure's change, whose
// detail is far finer than the 1 mm blur.
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Vec3 } from '../film/stocks';
import type { FilmData } from './film';
import { LEVELS_OFF, type ScanFinish, type ScanLevels } from './filmscan';
import { FRAME_UM } from './optics';
import { COLORCHECKER, scanSample } from './scanauto';
import { gaussianKernel } from './scatter';

/** US6101273's worked compression rate, the slope 1 + α at full strength. */
export const HYPERTONE_RATE = 1 / 4;
/** The unsharp mask's full width at half maximum on the film, µm (US6101273: 0.5-2 mm on 135). */
export const HYPERTONE_FWHM_UM = 1000;
/** The blurred map's long edge, px (engine/hypertonegpu.ts): σ is about 6 px there. */
export const HYPERTONE_MAP = 512;
/** Eq. 2's luminance weights. */
export const LUMA: Vec3 = [0.3, 0.59, 0.11];

/** The slider (0-100) as the table's slope α. */
export const hypertoneAlpha = (amount: number) => -(1 - HYPERTONE_RATE) * Math.min(Math.max(amount, 0), 100) / 100;

/** The Gaussian's σ in pixels of an image whose long edge is `longEdge` px on the 36 mm frame. */
export const hypertoneSigma = (longEdge: number) => HYPERTONE_FWHM_UM / (2 * Math.sqrt(2 * Math.LN2)) / (FRAME_UM / longEdge);

/** The map's size for a photo of w × h: HYPERTONE_MAP on the long edge. */
export function hypertoneMapSize(w: number, h: number): [number, number] {
  const k = HYPERTONE_MAP / Math.max(w, h);
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/** Eq. 2 on a levelled density. */
export const luminance = (d: ArrayLike<number>, i = 0) => LUMA[0] * d[i] + LUMA[1] * d[i + 1] + LUMA[2] * d[i + 2];

/** Y0: the luminance of the stock's light-skin patch exposed normally, in levelled density. */
export function hypertoneY0(film: FilmData, levels: ScanLevels = LEVELS_OFF): number {
  const d = scanSample(film, COLORCHECKER[1]);
  return luminance(d.map((v, c) => levels.a[c] * v + levels.b[c]));
}

/** A separable Gaussian over a w × h single-channel image, clamping at the edges (the GPU's sampling). */
export function blur(y: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const k = gaussianKernel(sigma, 64), r = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0;
    for (let t = -r; t <= r; t++) s += k[t + r] * y[j * w + Math.min(w - 1, Math.max(0, i + t))];
    tmp[j * w + i] = s;
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0;
    for (let t = -r; t <= r; t++) s += k[t + r] * tmp[Math.min(h - 1, Math.max(0, j + t)) * w + i];
    out[j * w + i] = s;
  }
  return out;
}

/** The blurred luminance of a w × h image of balanced densities (RGB), after the levels. */
export function hypertoneMap(d: ArrayLike<number>, w: number, h: number, levels: ScanLevels = LEVELS_OFF): Float32Array {
  const y = new Float32Array(w * h);
  const { a, b } = levels;
  for (let i = 0; i < w * h; i++) y[i] = LUMA[0] * (a[0] * d[3 * i] + b[0]) + LUMA[1] * (a[1] * d[3 * i + 1] + b[1]) + LUMA[2] * (a[2] * d[3 * i + 2] + b[2]);
  return blur(y, w, h, hypertoneSigma(Math.max(w, h)));
}

/** The table's output for a blurred luminance: added to every channel's levelled density (adder 20). */
export const hypertoneShift = (yBlur: number, alpha: number, y0: number) => alpha * (yBlur - y0);

/**
 * stages/filmcore.glsl's Hypertone uniform. negadoctor's corrected density is k0 − k1·d (scanUniforms),
 * so a shift s of the density enters as −k1·s: uScanHtGain = k1·α, and the shader subtracts
 * uScanHtGain·(Yblur − Y0), the map's value (hypertonegpu.ts writes it less Y0).
 */
export function hypertoneUniforms(f: ScanFinish, alpha: number) {
  const p = f.negadoctor;
  return { uScanHtGain: p.wbHigh.map(w => (w / p.dmax) * alpha) };
}
