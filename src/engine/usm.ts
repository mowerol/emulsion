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
// Edits saved before it keep RawTherapee's mask, and edits saved with it keep this one.
//
// Masking from sharpenVersion 3 is an edge mask made from the photo rather than from the sharpening,
// our own implementation of published methods: the morphological gradient (largest minus smallest
// value in 3 x 3 pixels) of a slightly blurred image, from Lee, Haralick and Shapiro, "Morphologic
// Edge Detection" (IEEE J. Robotics and Automation 3(2), 1987) and Rivest, Soille and Beucher,
// "Morphological gradients" (J. Electronic Imaging 2(4), 1993), through the edge function
// 1 - exp(-(g / K)^2) of Perona and Malik, "Scale-space and edge detection using anisotropic
// diffusion" (IEEE Trans. PAMI 12(7), 1990), blurred by the same amount again. The gradient is taken
// on sRGB-encoded brightness (IEC 61966-2-1). Deviation from darktable and RawTherapee. Why: the
// soft threshold dims all sharpening, strong edges included, and at fine radii most of it is gone by
// Masking 20. Against exports of a second reference raw developer (9 raw crops; the research note
// above) it missed by p95 4 to 5.5 L*, RawTherapee's mask by 0.8 to 1.2 at its best scale for each
// setting, and this by 0.35 to 0.65. Three fitted values: EDGE_BLUR, EDGE_START and EDGE_BEND.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Reference implementation of Sharpening: RawTherapee's unsharp mask on the
// print's lightness. The lightness is blurred by the radius; the difference,
// shaped by RawTherapee's threshold curve and scaled by the amount, is added
// back where a mask says there is detail or an edge.

import { blendMask, gaussian1d, type Plane } from './capture';

/** RawTherapee's Lab L units: L* 100 is 32768. */
export const L_SCALE = 32768;
/** RawTherapee's default threshold curve (bottom left, top left, bottom right, top right). */
export const THRESHOLD = [20, 80, 2000, 1200] as const;
/** The cap on |difference| before the threshold curve, as in ipsharpen.cc. */
export const UPPER_BOUND = 2000;

/** Masking 100's threshold, in L*. Fitted (see the header); darktable's own default is 0.5. */
export const MASK_RANGE = 4.2;
/** The edge mask's blur before and after the gradient, in full-resolution pixels. Fitted (see the header). */
export const EDGE_BLUR = 1.2;
/** The Masking slider to the edge function's K (`edgeStrength`). Fitted (see the header). */
const EDGE_START = 0.036;
const EDGE_BEND = 0.76;

export interface UsmParams {
  /** RawTherapee's amount, percent (200 is its default). */
  amount: number;
  /** RawTherapee's radius in full-resolution pixels. */
  radius: number;
  /** RawTherapee's contrast threshold (0 to 200); 0 sharpens everywhere. */
  contrast: number;
  /** The neighbourhood threshold in L*, in place of the contrast mask; 0 sharpens everywhere. */
  threshold?: number;
  /** The edge mask in place of both: K, the step in encoded brightness that counts as an edge (63% kept), and its blur in pixels; absent sharpens everywhere. */
  edge?: { k: number; blur: number };
}

/** Masking 0 to 100 to the edge function's K: gentle at first, so the slider's lower half only clears flat areas. */
export const edgeStrength = (masking: number) => (EDGE_START * (masking / 100)) / (1 - EDGE_BEND * (masking / 100));

/** The slider values to the parameters. `version` is the recipe's sharpenVersion: absent keeps RawTherapee's contrast mask. */
export const usmParams = (sharpen: number, radius: number, masking: number, version?: 2 | 3): UsmParams => ({
  amount: sharpen * 10, radius, contrast: version ? 0 : masking * 2,
  ...(version === 2 ? { threshold: (masking / 100) * MASK_RANGE } : {}),
  ...(version === 3 && masking > 0 ? { edge: { k: edgeStrength(masking), blur: EDGE_BLUR } } : {}),
});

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

/**
 * The parameters for a source at `scale` of the full resolution. The edge mask's blur shrinks with
 * it, and K grows, as a pixel that spans more of the photo sees a larger step across the same edge.
 */
export const usmAtScale = (p: UsmParams, scale: number): UsmParams =>
  p.edge ? { ...p, edge: { k: p.edge.k / scale, blur: p.edge.blur * scale } } : p;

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

/** Lightness (0 to 1, L* / 100) to sRGB-encoded brightness. */
export function encodedBrightness(l: number): number {
  const v = Math.max(l, 0);
  const y = v > 0.08 ? ((v + 0.16) / 1.16) ** 3 : (v * 100) / 903.2963;
  return y > 0.0031308 ? 1.055 * y ** (1 / 2.4) - 0.055 : 12.92 * y;
}

/** The share of the sharpening each pixel keeps, 0 to 1: Perona and Malik's edge function on the morphological gradient. */
export function edgeMask(L: Plane, { k, blur: sigma }: { k: number; blur: number }): Plane {
  const kernel = usmKernel(sigma);
  const smooth = blur(L, kernel);
  const e: Plane = { ...smooth, data: smooth.data.map(encodedBrightness) };
  const raw = e.data.map((_, q) => {
    const i = q % e.w, j = Math.floor(q / e.w);
    let lo = Infinity, hi = -Infinity;
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      const v = at(e, i + x, j + y);
      lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    return 1 - Math.exp(-(((hi - lo) / k) ** 2));
  });
  return blur({ ...e, data: raw }, kernel);
}

/**
 * Sharpen a lightness plane (0 to 1, L* / 100) at `scale` = this plane's width
 * over the full-resolution width. Returns the change in lightness for each
 * pixel (same 0 to 1 scale) and the mask (0 to 1).
 */
export function unsharpMask(L: Plane, params: UsmParams, scale = 1): { delta: Plane; mask: Plane } {
  const p = usmAtScale(params, scale);
  const n = L.w * L.h;
  const Lrt: Plane = { w: L.w, h: L.h, data: L.data.map((v) => v * L_SCALE) };
  const ones: Plane = { w: L.w, h: L.h, data: new Float64Array(n).fill(1) };
  const blurred = blur(Lrt, usmKernel(p.radius * scale));
  const mask = p.edge ? edgeMask(L, p.edge) : p.threshold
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
