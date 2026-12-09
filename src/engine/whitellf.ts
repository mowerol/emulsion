// Copyright (C) 2016-2026 darktable developers.
// Copyright (C) 2020-2026 darktable developers (sigmoid).
// Built from darktable src/iop/toneequal.c (bands, band Gaussians, least-squares factors, exposure
// boost) and src/iop/sigmoid.c (the curve and its inverse, for keeping colour) at commit
// 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2), through Emulsion's ports
// (toneequalizer.ts, tone.ts), on the local Laplacian base of shadowllf.ts. Mirrored by
// stageLocalTone and whiteKeepColour in shaders/stages/toneequalizer.glsl.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Whites (processing 3), both signs. The same darktable tone equalizer as Shadows and Highlights
// processing 3, read at the same edge-aware base of the photo's log luminance (shadowllf.ts), with
// band values on the top stops only: bright texture gets one gain, so it keeps its contrast, and one
// luminance gain moves all three channels together, so raising adds no colour. Shadows, Highlights
// and Whites are one instance: their band values add and darktable's least-squares fit solves them
// together, as darktable does for one tone equalizer.
//
// Deviations from darktable (CLAUDE.md, "Deviate where upstream falls short"). The evidence is
// processing 2 measured against the agreed reference on four raws at -100 to +100, through the
// neutral look, by block medians binned by brightness: lowering took the top down 2-3 times harder
// (0.9-1.15 stops at -100) and was far from linear in the slider (-50 did 13-42% of -100);
// raising stretched each print channel around grey, which raised saturation x1.3-1.9 and put a
// corner at grey.
// - The bands are read at the shared base (shadowllf.ts) instead of darktable's EIGF/guided mask,
//   and the gain goes to sRGB-encoded RGB, as for Shadows and Highlights processing 3.
// - The band values come from two templates over the level (stops re grey), one for raising and one
//   for lowering, whose values are a least-squares fit through the engine to the reference's change
//   by level on those raws at +-50 and +-100. They sit at fixed levels: placing them relative to the
//   photo's own white (analyzeTone's 99.5th percentile) fitted the reference three times worse
//   (weighted RMS 0.10 against 0.036 stops, 17 bins outside its range against none), as the
//   reference does more on photos whose white lies higher, not less.
// - The slider scales the band values linearly, so +-50 does about half of +-100, as the reference.
// - Raising keeps colour: in the neutral print (darktable's sigmoid, and its exact inverse), each
//   channel keeps its ratio to the pixel's luminance, so the print's shoulder does not grey bright
//   colours as they rise (the plain gain gave x0.80 at +1.25 stops where nothing clips; the
//   reference x0.86-0.89; the agreed mark x0.95). As the brightest channel nears white this hands
//   back to the print's own roll-off: a soft gamut limit, so a saturated colour reaches white
//   smoothly rather than clipping one channel. At and above grey only, and only when raising.
// - Whites reads the level after Highlights' change, as the reference's White does, so with
//   Highlights pulled down Whites starts higher; its lowering falls at most 0.5 EV per band on top of
//   the bands before it, so the two together keep large bright areas in tonal order.
// Processing 2 (adaptivetone.ts, tone.glsl stagePrintWhites) stays for saved edits.
import { bandLevel, shadowLiftRgb } from './shadowllf';
import { NEUTRAL_CURVE, sigmoid, sigmoidInverse } from './tone';

/** The templates' knots: levels, stops re grey. Below the first the change is 0; above the last it
 *  holds the last value. */
export const WHITE_KNOTS = [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5];
/** Whites +100's change at each knot, EV (the first is 0). Fitted to the reference. */
export const WHITE_RAISE = [0, 0.06, 0.13, 0.4, 1.041, 1.597, 1.597];
/** Whites -100's change at each knot, EV (the first is 0). Fitted to the reference. */
export const WHITE_LOWER = [0, -0.01, -0.054, -0.054, -0.58, -1.293, -1.523];

/** The template for a sign at a level (stops re grey): piecewise linear. */
export function whiteTemplate(level: number, raise: boolean): number {
  const t = raise ? WHITE_RAISE : WHITE_LOWER, k = WHITE_KNOTS;
  if (level <= k[0]) return t[0];
  for (let i = 1; i < k.length; i++) if (level <= k[i]) return t[i - 1] + ((level - k[i - 1]) / (k[i] - k[i - 1])) * (t[i] - t[i - 1]);
  return t[t.length - 1];
}

/** Band values (EV, nine) read at a level (stops re grey), linear between the bands' levels. */
export function bandAt(bands: readonly number[], level: number): number {
  const p = Math.min(bands.length - 1, Math.max(0, level - bandLevel(0)));
  const i = Math.min(Math.floor(p), bands.length - 2);
  return bands[i] + (p - i) * (bands[i + 1] - bands[i]);
}

/** Lowering's steepest fall, EV per band (a stop): Whites never makes the band values before it fall
 *  faster than this from one band to the next, so the curve's slope stays above 0.3 alone and with
 *  Highlights also pulled down (without it, both at -100 flattened the top to 0.05). It trims Whites
 *  alone at one band (0.63 to 0.5), at a cost of 0.002 stops in the fit. */
export const WHITE_STEP = 0.5;

/** Whites' band values (EV) for an amount (-100 to 100), read at each band's level after the band
 *  values before it (Highlights'), its lowering held to WHITE_STEP per band on top of them. */
export function whiteBands(whites: number, before: readonly number[] = new Array<number>(9).fill(0)): number[] {
  const m = Math.max(-1, Math.min(1, whites / 100));
  if (m === 0) return new Array<number>(9).fill(0);
  const w = before.map((b, i) => Math.abs(m) * whiteTemplate(bandLevel(i) + b, m > 0));
  if (m < 0) for (let i = 1; i < w.length; i++) {
    const floor = before[i - 1] + w[i - 1] + Math.min(before[i] - before[i - 1], -WHITE_STEP) - before[i];
    w[i] = Math.min(0, Math.max(w[i], floor));
  }
  return w;
}

/** Where keeping colour hands back to the print's roll-off: the brightest channel's display value
 *  (linear, the neutral print) from which the hand-over begins, reaching the print's own at 1. */
export const WHITE_KEEP_FROM = 0.85;

const luminance = (c: readonly number[]) => 0.2627 * c[0] + 0.678 * c[1] + 0.0593 * c[2];
const smoothstep = (lo: number, hi: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/** Raising Whites keeps colour: given the pixel before (`x`) and after (`lifted`) the local tone
 *  change, at base level `base` (stops re grey), each channel keeps its ratio to luminance in the
 *  neutral print, handing back to `lifted` as the brightest channel nears white. */
export function whiteKeepColour(x: readonly number[], lifted: [number, number, number], base: number): [number, number, number] {
  const y = Math.max(luminance(x), 1e-6), y1 = luminance(lifted);
  if (y1 <= y) return lifted;
  const k = sigmoid(y1, NEUTRAL_CURVE) / Math.max(sigmoid(y, NEUTRAL_CURVE), 1e-12);
  const t = x.map((c) => k * sigmoid(Math.max(c, 0), NEUTRAL_CURVE));
  const w = smoothstep(-1, 0, base) * (1 - smoothstep(WHITE_KEEP_FROM, 1, Math.max(...t)));
  return lifted.map((c, i) => c + w * (sigmoidInverse(t[i], NEUTRAL_CURVE) - c)) as [number, number, number];
}

/** The local tone stage for a pixel (shadowLiftRgb), with Whites' colour keeping when it raises. */
export function localToneRgb(rgb: [number, number, number], base: number, factors: number[], whites: number): [number, number, number] {
  const lifted = shadowLiftRgb(rgb, base, factors);
  return whites > 0 ? whiteKeepColour(rgb, lifted, base) : lifted;
}
