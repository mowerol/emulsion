// Copyright (c) 2004-2010 Gabor Horvath <hgabor@rawtherapee.com>
// Ported from RawTherapee rtengine/ipsharpen.cc (ImProcFunctions::sharpening, unsharp mask),
// rtengine/params/threshold.h (Threshold::multiply), rtengine/gauss.cc (gaussianBlur's small-sigma
// rules) and rtengine/rt_algo.cc (buildBlendMask, shared with capture.ts) at commit
// b2ee504c47e5e6d5e054395aa12bf1fe43bd1c3c. Translated from C++ to TypeScript (and GLSL, in
// shaders/usm.frag.glsl and stages/usm.glsl). Changes: Gaussians from sigma 0.6 up are exact
// rather than RawTherapee's recursive ones, and image borders clamp rather than using
// RawTherapee's border kernels; lightness is CIE L* relative to D65 of the print. Only the
// unsharp mask with RawTherapee's defaults otherwise: threshold (20, 80, 2000, 1200), no
// edges-only, no halo control, no blur of flat areas (its default 0.2 is below the 0.25 that
// turns it on). Sliders: Sharpening 0-100 is RawTherapee's amount / 10 (its default 200 at 20,
// its maximum 1000 at 100), Radius is RawTherapee's radius, Masking 0-100 is its contrast
// threshold / 2 (its default 20 at 10).
//
// Masking (sharpenVersion 2) is darktable's sharpen threshold, src/iop/sharpen.c at commit
// 45980b69bf45617097508ffc25bb575b0199b0e1, Copyright (C) 2009-2026 darktable developers: the
// lightness difference is soft-thresholded, in L*. Deviation: the threshold is weighed against the
// RMS difference of the pixel's neighbourhood instead of the pixel alone, the windowed group-lasso
// shrinkage of Kowalski, Siedenburg and Doerfler, "Social Sparsity! Neighborhood Systems Enrich
// Structured Shrinkage Operators" (IEEE Trans. Signal Processing 61(10), 2013), with the 2 px
// Gaussian window buildBlendMask blurs by. Why: measured against exports of a reference raw
// developer (a 156-patch chart at 10 settings, 9 raw crops at 6; docs/research/sharpening-masking.md),
// RawTherapee's contrast mask missed the share of sharpening kept by 17 points RMS at its best scale, and the per-pixel threshold left
// twice the error on photos (p95 0.97 against 0.45 L*). One fitted value: MASK_RANGE.
// Edits saved before it keep RawTherapee's mask.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Reference implementation of Sharpening: RawTherapee's unsharp mask on the
// print's lightness. The lightness is blurred by the radius; the difference,
// shaped by RawTherapee's threshold curve and scaled by the amount, is added
// back where a mask says there is detail.

import { blendMask, gaussian1d, type Plane } from './capture';

/** RawTherapee's Lab L units: L* 100 is 32768. */
export const L_SCALE = 32768;
/** RawTherapee's default threshold curve (bottom left, top left, bottom right, top right). */
export const THRESHOLD = [20, 80, 2000, 1200] as const;
/** The cap on |difference| before the threshold curve, as in ipsharpen.cc. */
export const UPPER_BOUND = 2000;

/** Masking 100's threshold, in L*. Fitted (see the header); darktable's own default is 0.5. */
export const MASK_RANGE = 4.2;

export interface UsmParams {
  /** RawTherapee's amount, percent (200 is its default). */
  amount: number;
  /** RawTherapee's radius in full-resolution pixels. */
  radius: number;
  /** RawTherapee's contrast threshold (0 to 200); 0 sharpens everywhere. */
  contrast: number;
  /** The neighbourhood threshold in L*, in place of the contrast mask; 0 sharpens everywhere. */
  threshold?: number;
}

/** The slider values to the parameters. `version` is the recipe's sharpenVersion: absent keeps RawTherapee's contrast mask. */
export const usmParams = (sharpen: number, radius: number, masking: number, version?: 2): UsmParams => version === 2
  ? { amount: sharpen * 10, radius, contrast: 0, threshold: (masking / 100) * MASK_RANGE }
  : { amount: sharpen * 10, radius, contrast: masking * 2 };

/**
 * Threshold<int>::multiply for a double threshold that does not start at one:
 * no sharpening below the bottom left, a ramp to full by the top left, full up
 * to the top right, then fading to none at the bottom right.
 */
export function thresholdMultiply(x: number, yMax: number, [bl, tl, br, tr]: readonly number[] = THRESHOLD): number {
  if (x === br && br === tr) return yMax;
  if (x >= br) return 0;
  if (x > tr) return yMax * (1 - (x - tr) / (br - tr));
  if (x >= tl) return yMax;
  if (x > bl) return (yMax * (x - bl)) / (tl - bl);
  return 0;
}

/**
 * The 1D kernel RawTherapee's gaussianBlur applies for `sigma`: none below 0.25,
 * its separable 3-tap kernel below 0.6, otherwise a Gaussian (exact here).
 */
export function usmKernel(sigma: number): number[] {
  if (sigma < 0.25) return [1];
  if (sigma < 0.6) {
    const c1 = Math.exp(-1 / (2 * sigma * sigma));
    const sum = 2 * c1 + 1;
    return [c1 / sum, 1 / sum, c1 / sum];
  }
  return gaussian1d(sigma);
}

const at = (p: Plane, i: number, j: number) => p.data[Math.min(Math.max(j, 0), p.h - 1) * p.w + Math.min(Math.max(i, 0), p.w - 1)];

function blur(p: Plane, k: number[]): Plane {
  const r = (k.length - 1) / 2;
  const tmp: Plane = { w: p.w, h: p.h, data: new Float64Array(p.w * p.h) };
  const out: Plane = { w: p.w, h: p.h, data: new Float64Array(p.w * p.h) };
  for (let j = 0; j < p.h; j++) for (let i = 0; i < p.w; i++) tmp.data[j * p.w + i] = k.reduce((s, w, t) => s + w * at(p, i + t - r, j), 0);
  for (let j = 0; j < p.h; j++) for (let i = 0; i < p.w; i++) out.data[j * p.w + i] = k.reduce((s, w, t) => s + w * at(tmp, i, j + t - r), 0);
  return out;
}

/**
 * The share of the sharpening each pixel keeps, 0 to 1: darktable's soft threshold (in L*) on the
 * RMS of `diff` (0 to 1 scale) around the pixel, over buildBlendMask's 2 px Gaussian.
 */
export function neighbourhoodMask(diff: Plane, threshold: number): Plane {
  const power = blur({ ...diff, data: diff.data.map((d) => (d * 100) ** 2) }, gaussian1d(2));
  return { ...power, data: power.data.map((s) => (s > 0 ? Math.max(1 - threshold / Math.sqrt(s), 0) : 0)) };
}

/**
 * Sharpen a lightness plane (0 to 1, L* / 100) at `scale` = this plane's width
 * over the full-resolution width. Returns the change in lightness for each
 * pixel (same 0 to 1 scale) and the mask (0 to 1).
 */
export function unsharpMask(L: Plane, p: UsmParams, scale = 1): { delta: Plane; mask: Plane } {
  const n = L.w * L.h;
  const Lrt: Plane = { w: L.w, h: L.h, data: L.data.map((v) => v * L_SCALE) };
  const ones: Plane = { w: L.w, h: L.h, data: new Float64Array(n).fill(1) };
  const blurred = blur(Lrt, usmKernel(p.radius * scale));
  const mask = p.threshold
    ? neighbourhoodMask({ ...Lrt, data: Lrt.data.map((v, k) => (v - blurred.data[k]) / L_SCALE) }, p.threshold)
    : blendMask(Lrt, ones, p.contrast / 100);
  const delta = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const diff = Lrt.data[k] - blurred.data[k];
    const d = thresholdMultiply(Math.min(Math.abs(diff), UPPER_BOUND), (p.amount * diff) / 100);
    // intp(blend, L + delta, L)
    delta[k] = (mask.data[k] * d) / L_SCALE;
  }
  return { delta: { w: L.w, h: L.h, data: delta }, mask };
}
