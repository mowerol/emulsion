// Copyright (C) 2012-2026 darktable developers.
// Ported from darktable src/common/spektra_core.c (sf_unsharp_mask3, _sf_blur's direct kernel and
// _sf_gauss_convolve_row/cols, SF_GAUSS_MIN_SIGMA), src/common/gaussian.c (dt_gaussian_kernel_1d)
// and src/iop/spektrafilm.c (scan_usm_sigma, scan_usm_amount and their defaults; preview_scale),
// commit c247126f9a7a2c3cdfc0f675a7698c24710438ca. Translated from C to TypeScript (and GLSL, in
// shaders/scanusm.frag.glsl and stages/film.glsl). Changes: only the scanner's unsharp mask at its
// defaults (darktable's module exposes the radius and strength as sliders; Emulsion has an on/off
// checkbox); the result is a change the develop pass adds to the scan, so its Whites, Blacks and
// Amount, which darktable doesn't have, come after it. darktable runs it on linear working RGB; the
// film stage hands on its scan sRGB-encoded, so the mask works on the decoded scan and the result is
// encoded again, linearly below black, so negatives pass through unclamped, as upstream leaves them.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Reference implementation of Spectral Film's scanner sharpening: spektrafilm's scanner applies an
// unsharp mask to the scanned RGB, out = D + amount (D - blur(D)), with a Gaussian of 0.7 image
// pixels and amount 0.7. As in darktable, the radius is in full-resolution pixels and shrinks with
// the preview (never grows past 1:1), and below 0.3 px the blur is the image itself, so the mask
// does nothing: a fitted preview shows little or none of it, 100% and exports show it all.

import { srgbEotf, srgbOetf } from './color';

/** darktable spektrafilm's scan_usm_sigma default: the scanner's blur, in full-resolution pixels. */
export const SCAN_USM_SIGMA = 0.7;
/** darktable spektrafilm's scan_usm_amount default. */
export const SCAN_USM_AMOUNT = 0.7;
/** SF_GAUSS_MIN_SIGMA: below it darktable's blur hands on the unblurred image. */
export const SCAN_USM_MIN_SIGMA = 0.3;

/** The scanner's blur at a source of `scale` source pixels per full-resolution pixel (spektrafilm.c preview_scale), or null when it does nothing. */
export function scanUsmSigma(scale: number): number | null {
  const sigma = SCAN_USM_SIGMA * Math.min(scale, 1);
  return sigma >= SCAN_USM_MIN_SIGMA ? sigma : null;
}

/** dt_gaussian_kernel_1d: radius 3σ rounded (at least 1), normalised. */
export function scanUsmKernel(sigma: number): Float32Array {
  const radius = Math.max(1, Math.trunc(Math.fround(3 * sigma) + 0.5));
  const k = new Float64Array(2 * radius + 1);
  const inv2s2 = 1 / (2 * sigma * sigma);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) { k[i + radius] = Math.exp(-i * i * inv2s2); sum += k[i + radius]; }
  const invsum = Math.fround(1 / sum);
  return Float32Array.from(k, v => Math.fround(v) * invsum);
}

/**
 * sf_unsharp_mask3's change to an RGB image (w × h, 3 floats a pixel): amount (D − blur(D)), the
 * blur separable, rows then columns, with clamped edges. Left unclamped, as upstream leaves it.
 */
export function scanUsmChange(rgb: Float32Array, w: number, h: number, sigma: number, amount = SCAN_USM_AMOUNT): Float32Array {
  const out = new Float32Array(w * h * 3);
  if (sigma < SCAN_USM_MIN_SIGMA || amount <= 0) return out;
  const k = scanUsmKernel(sigma), r = (k.length - 1) / 2;
  const rows = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) acc += k[i + r] * rgb[(y * w + Math.min(w - 1, Math.max(0, x + i))) * 3 + c];
        rows[(y * w + x) * 3 + c] = acc;
      }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) acc += k[i + r] * rows[(Math.min(h - 1, Math.max(0, y + i)) * w + x) * 3 + c];
        const p = (y * w + x) * 3 + c;
        out[p] = amount * (rgb[p] - acc);
      }
  return out;
}

/** stages/film.glsl: the change (linear) added to the film stage's sRGB-encoded scan, encoded again (linearly below 0, unclamped). */
export function scanUsmApply(scan: readonly number[], change: readonly number[]): [number, number, number] {
  return [0, 1, 2].map(k => srgbOetf(srgbEotf(scan[k]) + change[k])) as [number, number, number];
}
