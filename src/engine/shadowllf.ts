// Copyright (C) 2016-2026 darktable developers.
// Built from darktable src/iop/toneequal.c (bands, band Gaussians, least-squares factors, exposure
// boost) and src/common/locallaplacian.c (the filter and its curve), at commit
// 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2), through Emulsion's ports of both
// (toneequalizer.ts, locallaplacian.ts). Mirrored by shadowmap.ts and stageShadowLift in
// shaders/stages/toneequalizer.glsl.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Shadows (processing 3). The lift is darktable's tone equalizer curve, read not at the pixel but
// at an edge-aware base of the photo's log luminance, so neighbouring texture gets one gain and
// keeps its contrast (Durand and Dorsey 2002). The base is darktable's local Laplacian filter
// (Paris, Hasinoff and Kautz 2011) with darktable's own curve set to smooth detail: shadows =
// highlights = 1 keep large edges, detail -1 removes what lies within sigma. It runs on the Clarity
// port's ten-level log grid (LOG_GAMMAS) with stops divided by 6, so darktable's default sigma 0.5
// is 3 stops and its levels are a stop apart, from -7 to +2 stops re grey. The base is made on a
// 768 px map and brought to full size by a guided filter's coefficients (He and Sun 2015), so its
// edges sit on the photo's own.
//
// Deviations from darktable (CLAUDE.md, "Deviate where upstream falls short"). The evidence is a
// comparison, on ten photos, of darktable's tone equalizer (presets and every band fitted, over 32
// mask settings), darktable's shadows and highlights, RawTherapee's shadows/highlights and
// Emulsion's processing 2 against an agreed target rendering, by p95 CIE dE76 after the neutral
// print: none came within the agreed bar (p95 3) above Shadows 25, and the shortfall was texture
// flattened inside lifted areas, as every mask darktable offers follows texture.
// - The band curve is read at the base above instead of darktable's EIGF/guided mask.
// - The gain goes to sRGB-encoded RGB (IEC 61966-2-1) as the encoded ratio of the band lift at the
//   base: one multiplier on the encoded channels, which halved the colour error in that comparison.
// - The band range is +-3 EV instead of darktable's +-2, which the target needs at Shadows 100.
// Chosen values: the six band values at and below grey at Shadows 100 and the slider's scale of
// them (least squares against the target), and Oli's strength of 1.2 on top (2026-12-09).
import { CENTERS_OPS, SMOOTHING, bandFactors } from './toneequalizer';
import { LOG_GAMMAS, localLaplacian, type Plane } from './locallaplacian';
import type { ToneAnalysis } from './adaptivetone';

/** The map's long edge, in pixels: the base is made at this size and upsampled by its guide. */
export const SHADOW_MAP_LONG = 768;

/** The map's size for a w × h photo: SHADOW_MAP_LONG on the long edge, never larger than the photo. */
export function shadowMapSize(w: number, h: number): [number, number] {
  const s = Math.min(1, SHADOW_MAP_LONG / Math.max(w, h));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

/** Stops per unit of the filter's input: darktable's level spacing (1/6) is one stop. */
export const SHADOW_UNIT = 6;
/** darktable's sigma (`midtone`) for the base: its default 0.5, 3 stops. */
export const SHADOW_SIGMA = 0.5;
/** The filter's input for a level q (stops re grey): LOG_GAMMAS's levels fall at -7 to +2 stops. */
export const shadowInput = (q: number) => (q + 4.5) / SHADOW_UNIT;
/** darktable's curve for the base: large edges kept (shadows, highlights 1), detail removed (-1). */
export const SHADOW_LL = { sigma: SHADOW_SIGMA, shadows: 1, highlights: 1, clarity: -1 } as const;
/** The nine bands (-8 to 0 EV of darktable's boosted luminance) at Shadows 100, in EV. */
export const SHADOW_BANDS = [2.103, 2.414, 1.917, 1.06, 0.228, 0.131, 0, 0, 0];
/** The band range, EV. */
export const SHADOW_CAP = 3;
/** darktable's exposure boost for the bands (its compress presets' -1.57 EV). */
export const SHADOW_BOOST_EV = -1.57;
/** Oli's strength (2026-12-09: "increasing strength by about x1.2 would be nice"), on top of the
 *  scale that matched the target (0.386 / 0.637 / 0.84 / 1 at 25 / 50 / 75 / 100). */
export const SHADOW_STRENGTH = 1.2;
/** Shadows (0-100) to a scale of the bands, piecewise linear. */
export const SHADOW_SLIDER: readonly [number, number][] = [[0, 0], [25, 0.386], [50, 0.637], [75, 0.84], [100, 1]].map(([s, m]) => [s, m * SHADOW_STRENGTH] as [number, number]);
/** log2(0.18): the map stores stops relative to grey. */
export const SHADOW_GREY = Math.log2(0.18);

/** Band i's level, stops re grey (shadowBandLift's mapping: ev = level + log2(0.18) - 1.57). */
export const bandLevel = (i: number) => i - 8 - SHADOW_GREY - SHADOW_BOOST_EV;

/** The photo's white, stops re grey, from analyzeTone (the tone equalizer's boosted RGB norm). */
export const photoWhite = (analysis: ToneAnalysis) => analysis[3] - Math.log2(0.18 * Math.sqrt(3) * 2 ** SHADOW_BOOST_EV);

export function shadowScale(shadows: number): number {
  const s = Math.max(0, Math.min(100, shadows));
  for (let i = 1; i < SHADOW_SLIDER.length; i++) {
    const [x0, y0] = SHADOW_SLIDER[i - 1], [x1, y1] = SHADOW_SLIDER[i];
    if (s <= x1) return y0 + ((s - x0) / (x1 - x0)) * (y1 - y0);
  }
  return 1;
}

/** The band factors (darktable's eight Gaussian weights) for a Shadows amount. */
export function shadowFactors(shadows: number): number[] {
  const m = shadowScale(shadows);
  return bandFactors(SHADOW_BANDS.map((b) => b * m));
}

/** The lift in stops of linear light at base level `base` (stops re grey). */
export function shadowBandLift(base: number, factors: number[]): number {
  const ev = Math.min(0, Math.max(-8, base + SHADOW_GREY + SHADOW_BOOST_EV));
  const denom = 2 * SMOOTHING * SMOOTHING;
  const r = CENTERS_OPS.reduce((s, c, i) => s + Math.exp(-((ev - c) ** 2) / denom) * factors[i], 0);
  return Math.log2(Math.min(2 ** SHADOW_CAP, Math.max(2 ** -SHADOW_CAP, r)));
}

/** The edge-aware base of a map of log luminance (stops re grey), in stops re grey. */
export function shadowBase(q: Float32Array, w: number, h: number): Float32Array {
  const input: Plane = { w, h, data: Float64Array.from(q, shadowInput) };
  const out = localLaplacian(input, SHADOW_LL, undefined, LOG_GAMMAS);
  return Float32Array.from(out.data, (v, i) => q[i] + SHADOW_UNIT * (v - input.data[i]));
}

/** Guided upsampling (He and Sun 2015, the fast guided filter): the base as a local linear model of
 *  the map's log luminance, a * q + b, so the full-size pixel's own level places the base's edges
 *  where the photo's are, rather than where the map's bilinear stretch puts them (a dark rim along
 *  skylines at 1:1). Radius 1 map pixel; eps in stops^2. */
export const SHADOW_GUIDE_RADIUS = 1;
export const SHADOW_GUIDE_EPS = 0.05;

function boxMean(a: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(a.length), out = new Float32Array(a.length), n = 2 * r + 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += a[y * w + Math.min(w - 1, Math.max(0, x + d))];
    tmp[y * w + x] = s / n;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += tmp[Math.min(h - 1, Math.max(0, y + d)) * w + x];
    out[y * w + x] = s / n;
  }
  return out;
}

/** The guided filter's averaged coefficients (a, b) of base against q, per map pixel. */
export function shadowGuide(q: Float32Array, base: Float32Array, w: number, h: number, r = SHADOW_GUIDE_RADIUS, eps = SHADOW_GUIDE_EPS): [Float32Array, Float32Array] {
  const n = q.length, qq = new Float32Array(n), qb = new Float32Array(n);
  for (let i = 0; i < n; i++) { qq[i] = q[i] * q[i]; qb[i] = q[i] * base[i]; }
  const mq = boxMean(q, w, h, r), mb = boxMean(base, w, h, r), mqq = boxMean(qq, w, h, r), mqb = boxMean(qb, w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a[i] = (mqb[i] - mq[i] * mb[i]) / (mqq[i] - mq[i] * mq[i] + eps);
    b[i] = mb[i] - a[i] * mq[i];
  }
  return [boxMean(a, w, h, r), boxMean(b, w, h, r)];
}

/** A pixel's level: luminance (Rec.2020 Y) in stops re grey. */
export function shadowLevel(rgb: [number, number, number]): number {
  return Math.log2(Math.max(0.2627 * rgb[0] + 0.678 * rgb[1] + 0.0593 * rgb[2], 2 ** -16)) - SHADOW_GREY;
}

const srgbOetf = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);
const srgbEotf = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

/** A pixel lifted: the band lift at its base, as one multiplier on its sRGB-encoded channels. */
export function shadowLiftRgb(rgb: [number, number, number], base: number, factors: number[]): [number, number, number] {
  const v = 2 ** (base + SHADOW_GREY);
  const ratio = srgbOetf(v * 2 ** shadowBandLift(base, factors)) / Math.max(srgbOetf(v), 1e-12);
  return rgb.map((c) => Math.max(srgbEotf(srgbOetf(Math.max(c, 0)) * ratio), 0)) as [number, number, number];
}
