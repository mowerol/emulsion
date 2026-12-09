// Copyright (C) 2016-2026 darktable developers.
// Built from darktable src/iop/toneequal.c (bands, band Gaussians, least-squares factors, exposure
// boost) at commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2), through Emulsion's port
// (toneequalizer.ts), on the local Laplacian base of shadowllf.ts. Mirrored by stageLocalTone in
// shaders/stages/toneequalizer.glsl.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Highlights (processing 3), pulling down. The same darktable tone equalizer as Shadows processing 3,
// read at the same edge-aware base of the photo's log luminance (shadowllf.ts), with its bands at
// and above grey: neighbouring texture gets one gain, so bright texture keeps its contrast. Shadows
// and Highlights are one instance: their band values add and darktable's least-squares fit solves
// them together, as darktable does for one tone equalizer.
//
// Deviations from darktable (CLAUDE.md, "Deviate where upstream falls short"). The evidence is
// processing 2 measured against the agreed reference on four raws at -100, through the neutral look,
// by block medians binned by brightness: it pulled 4-6 times harder at +1.25 stops, began 1.5 stops
// below grey where the reference does nothing, and flattened local contrast to x0.55-0.85 wherever
// its curve moved, which read as greying.
// - The bands are read at the shared base (shadowllf.ts) instead of darktable's EIGF/guided mask,
//   and the gain goes to sRGB-encoded RGB, as for Shadows processing 3.
// - The band values at -100 and the slider's scale of them are measured choices: least squares
//   against the reference's change by level on those raws, and its slider law (concave).
// - Near the photo's own white (analyzeTone's 99.5th percentile) the pull eases off, so a white
//   that sits inside the display stays white.
// - A small photo-wide pull, for photos with more range than the print shows, adds the same amount
//   (at most 0.5 EV at -100) to every band. Its strength is Oli's choice by eye (2026-12-09).
// Positive Highlights keeps processing 2 (adaptivetone.ts).
import { bandFactors } from './toneequalizer';
import { SHADOW_BANDS, shadowScale } from './shadowllf';
import type { ToneAnalysis } from './adaptivetone';

/** The nine bands (-8 to 0 EV of darktable's boosted luminance) at Highlights -100, in EV. With the
 *  bands' -1.57 EV boost they sit at -3.96 to +4.04 stops re grey, a stop apart: nothing below grey.
 *  Least squares against the reference (with the ease below), the curve's slope in stops kept at 0.3
 *  or more so large bright areas keep their tonal order. */
export const HIGHLIGHT_BANDS = [0, 0, 0, 0, -0.213, -0.799, -1.43, -1.796, -1.981];
/** Highlights (0 to -100) to a scale of the bands, piecewise linear: the reference's slider law. */
export const HIGHLIGHT_SLIDER: readonly [number, number][] = [[0, 0], [25, 0.283], [50, 0.533], [75, 0.783], [100, 1]];
/** The share of the pull kept at the photo's white, and the stops below it where easing begins. */
export const HIGHLIGHT_EASE = { kept: 0.7, over: 1.5 };
/** The photo-wide pull at -100, EV, reached when the photo's white lies `range` stops past `from`
 *  (stops re grey, where the neutral print's shoulder begins); none below `from`. */
export const HIGHLIGHT_WIDE = { pull: -0.5, from: 2.5, range: 2.5 };

/** Band i's level, stops re grey (shadowBandLift's mapping: ev = level + log2(0.18) - 1.57). */
export const bandLevel = (i: number) => i - 8 - Math.log2(0.18) + 1.57;

/** The photo's white, stops re grey, from analyzeTone (the tone equalizer's boosted RGB norm). */
export const photoWhite = (analysis: ToneAnalysis) => analysis[3] - Math.log2(0.18 * Math.sqrt(3) * 2 ** -1.57);

/** Highlights (negative, -100 to 0) to a scale of the bands, 0 to 1. */
export function highlightScale(highlights: number): number {
  const s = Math.max(0, Math.min(100, -highlights));
  for (let i = 1; i < HIGHLIGHT_SLIDER.length; i++) {
    const [x0, y0] = HIGHLIGHT_SLIDER[i - 1], [x1, y1] = HIGHLIGHT_SLIDER[i];
    if (s <= x1) return y0 + ((s - x0) / (x1 - x0)) * (y1 - y0);
  }
  return 1;
}

const smooth = (lo: number, hi: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/** Highlights' band values (EV) for a negative amount and the photo's analysis. */
export function highlightBands(highlights: number, analysis: ToneAnalysis): number[] {
  const m = highlightScale(highlights);
  if (m === 0) return new Array<number>(9).fill(0);
  const white = photoWhite(analysis);
  const wide = HIGHLIGHT_WIDE.pull * smooth(HIGHLIGHT_WIDE.from, HIGHLIGHT_WIDE.from + HIGHLIGHT_WIDE.range, white);
  return HIGHLIGHT_BANDS.map((b, i) => {
    const ease = 1 - (1 - HIGHLIGHT_EASE.kept) * smooth(white - HIGHLIGHT_EASE.over, white, bandLevel(i));
    return m * (b * ease + wide);
  });
}

/** The shared instance's band factors: Shadows processing 3 (0 to 100) and Highlights processing 3
 *  (negative, -100 to 0), one least-squares fit as for one darktable tone equalizer. */
export function localToneFactors(shadows: number, highlights: number, analysis: ToneAnalysis): number[] {
  const s = shadowScale(shadows), h = highlightBands(Math.min(highlights, 0), analysis);
  return bandFactors(SHADOW_BANDS.map((b, i) => b * s + h[i]));
}
