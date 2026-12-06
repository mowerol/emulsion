// Copyright (C) 2026 darktable developers.
// Film edges: the spatial part of darktable spektrafilm's DIR couplers (src/iop/spektrafilm.c
// process(), the coupler field's diffusion, and src/common/spektra_sim.c sf_sim_develop_corr at
// c247126f9a7a2c3cdfc0f675a7698c24710438ca), applied to the photo's light so that it works under
// any look. Film modeling powered by spektrafilm, GPLv3, © Andrea Volpato.
//
// darktable develops a film's density as curve(e - blur(c(e))): e is the film's log exposure,
// c the inhibitor each pixel releases, blur its spread through the emulsion (a 20 µm Gaussian
// plus a 3 % exponential tail of 200 µm). The per-pixel part, curve(e - c(e)), is inside a film
// stock already (engine/film.ts) and in a look's own colour; what this adds is the rest, the
// difference between a pixel's own inhibition and its neighbourhood's, as a log exposure change
// per layer:
//   delta = c(e) - blur(c(e))                                 (any look)
//   delta : delta - (c(e + delta) - c(e)) = c(e) - blur(c(e)) (a film stock, whose own per-pixel
//           couplers then act on e + delta and land exactly on darktable's spatial result)
// and the photo's light is multiplied by 10^(amount * delta) per channel.
// Approved by Oli (2026-11-27, "two toggles"): Film edges and Film softness as two controls for
// every look; combined into one, Film structure, on 2026-11-28 (recipe.ts filmStructureOf).
// Film version 2 (filmStructureLight, agreed 2026-11-28): the change is made on the light the film
// sees, after every scene adjustment, as darktable runs spektrafilm after them; on a stock, in
// darktable's order on the layers (softness scatters their raw exposure, edges change its log) and
// returned to light by inverting lattice A (exposedFor), so the stock's per-pixel couplers develop
// darktable's spatial result. Measured on an OM-3 RAW with
// Highlights -31: version 1's placement lost ~10% of the edge effect to the tone equalizer, and its
// per-channel change ~2-3% to the layers' spectral mix. Remaining deviations: a look that is not a
// film stock takes Portra 400's coupler data, as a light gain per channel; exact Gaussians here.
// Version 1 (saved edits): the change is applied to the photo's light before the scene edits, and a
// film layer's log exposure is changed through its own RGB channel.
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Vec3 } from '../film/stocks';
import { curveAt, filmCorrection, filmExposure, type Film } from './film';
import { gaussianKernel, scatterImage, SCATTER_DEFAULTS } from './scatter';

/** The exponential tail as three Gaussians (spektra_sim.h SF_EXPTAIL_*). */
export const EXPTAIL_AMP = [0.1633, 0.6496, 0.1870] as const;
export const EXPTAIL_RATIO = [0.5360, 1.5236, 2.7684] as const;

/** One blur of the coupler spread: sigma in source pixels, weight in the mix. */
export interface SpreadComponent { sigma: number; weight: number }

/** darktable's coupler spread, (1 - w) G(σ) + w Σ a_g G(r_g λ), in pixels of `pixelUm` µm. */
export function couplerSpread(film: Film, pixelUm: number): SpreadComponent[] {
  const c = film.meta.couplers;
  const w = c.tailWeight, tail = c.tailUm / Math.max(pixelUm, 1e-3);
  const bank: SpreadComponent[] = [{ sigma: c.diffusionUm / Math.max(pixelUm, 1e-3), weight: 1 - w }];
  if (w > 0) EXPTAIL_AMP.forEach((a, g) => bank.push({ sigma: EXPTAIL_RATIO[g] * tail, weight: w * a }));
  return bank;
}

/** sf_sim_develop's receiver term (reversal films): the correction a layer takes in. */
export function received(film: Film, corr: Vec3): Vec3 {
  const c = film.meta.couplers;
  return c.receiverLangmuir ? corr.map((v, k) => v * (c.receiverK[k] + c.receiverCref[k]) / (c.receiverK[k] + v)) as Vec3 : corr;
}

/**
 * The log exposure change a film stock needs at this pixel: with G = received ∘ correction (what
 * its own per-pixel couplers subtract), solves delta - (G(e + delta) - G(e)) = spatial by Newton's
 * method on the Jacobian I - R'(c) Mᵀ diag(s'(e + delta)), R the receiver term.
 * `spatial` is G(e) - received(blur(c(e))).
 */
export function stockDelta(film: Film, e: Vec3, spatial: Vec3): Vec3 {
  const k = film.meta.couplers, M = k.M, h = 1e-3;
  const ge = received(film, filmCorrection(film, e));
  let d: Vec3 = [...spatial];
  for (let it = 0; it < 4; it++) {
    const at = e.map((v, i) => v + d[i]) as Vec3;
    const c = filmCorrection(film, at), gd = received(film, c);
    const f = [0, 1, 2].map(m => d[m] - (gd[m] - ge[m]) - spatial[m]);
    const up = silver(film, at.map(v => v + h) as Vec3), down = silver(film, at.map(v => v - h) as Vec3);
    const ds = up.map((v, i) => (v - down[i]) / (2 * h));
    const rp = c.map((v, m) => (k.receiverLangmuir ? k.receiverK[m] * (k.receiverK[m] + k.receiverCref[m]) / (k.receiverK[m] + v) ** 2 : 1));
    // J[m][j] = δmj - R'_m M[j][m] s'_j
    const J = [0, 1, 2].map(m => [0, 1, 2].map(j => (m === j ? 1 : 0) - rp[m] * M[j * 3 + m] * ds[j]));
    const step = solve3(J, f);
    d = d.map((v, i) => v - step[i]) as Vec3;
    if (Math.max(...f.map(Math.abs)) < 1e-6) break;
  }
  return d;
}

/** The silver each layer develops (the coupler's donor), as filmCorrection reads it. */
function silver(film: Film, e: Vec3): Vec3 {
  const c = film.meta.couplers;
  return e.map((v, i) => {
    const d = curveAt(c.curvesNorm, c.le0, c.invLeStep, v, i);
    const s = c.positive ? c.dmax[i] - d : d;
    return c.donorLangmuir ? s * (c.donorK[i] + c.donorDref[i]) / (c.donorK[i] + s) : s;
  }) as Vec3;
}

function solve3(A: number[][], b: number[]): number[] {
  const [a, bb, c] = A[0], [d, e, f] = A[1], [g, h, i] = A[2];
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) return b;
  const inv = [
    [e * i - f * h, c * h - bb * i, bb * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, bb * g - a * h, a * e - bb * d],
  ];
  return inv.map(row => (row[0] * b[0] + row[1] * b[1] + row[2] * b[2]) / det);
}

/** Separable clamp-to-edge Gaussian of a 3-channel image (exact kernel, as scatter.ts). */
export function blur3(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 1e-6) return src.slice();
  const k = gaussianKernel(sigma), r = (k.length - 1) / 2;
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let a = 0;
    for (let i = -r; i <= r; i++) a += k[i + r] * src[3 * (y * w + Math.min(w - 1, Math.max(0, x + i))) + c];
    tmp[3 * (y * w + x) + c] = a;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let a = 0;
    for (let i = -r; i <= r; i++) a += k[i + r] * tmp[3 * (Math.min(h - 1, Math.max(0, y + i)) * w + x) + c];
    out[3 * (y * w + x) + c] = a;
  }
  return out;
}

/**
 * Film edges on a linear Rec.2020 image (the light that exposes the film): the multiplier per
 * pixel and channel, 10^(amount · delta). `stock` says the look is this film stock (its own
 * per-pixel couplers follow); otherwise `film` is the reference film for any look.
 */
export function filmEdgesGain(rgb: Float32Array, w: number, h: number, pixelUm: number, film: Film, amount: number, stock: boolean): Float32Array {
  const n = w * h, e = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) e.set(filmExposure(film, [rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]]), 3 * i);
  return edgesDelta(e, w, h, pixelUm, film, stock).map(d => 10 ** (amount * d));
}

/** Film edges' log exposure change per layer (at amount 1) from the film's log exposure `e`. */
export function edgesDelta(e: Float32Array, w: number, h: number, pixelUm: number, film: Film, stock: boolean): Float32Array {
  const n = w * h, c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.set(filmCorrection(film, [e[3 * i], e[3 * i + 1], e[3 * i + 2]]), 3 * i);
  const spread = new Float32Array(n * 3);
  for (const comp of couplerSpread(film, pixelUm)) {
    const b = blur3(c, w, h, comp.sigma);
    for (let i = 0; i < spread.length; i++) spread[i] += comp.weight * b[i];
  }
  const delta = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const own = [c[3 * i], c[3 * i + 1], c[3 * i + 2]] as Vec3, spreadAt = [spread[3 * i], spread[3 * i + 1], spread[3 * i + 2]] as Vec3;
    // A film stock's own couplers take in the correction through its receiver term (reversal films).
    const spatial = stock ? received(film, own).map((v, k) => v - received(film, spreadAt)[k]) as Vec3 : own.map((v, k) => v - spreadAt[k]) as Vec3;
    delta.set(stock ? stockDelta(film, [e[3 * i], e[3 * i + 1], e[3 * i + 2]], spatial) : spatial, 3 * i);
  }
  return delta;
}

/** darktable's per-film scatter, clamped as spektrafilm.c process() does (SF_SCATTER_*_CLAMP_UM). */
export const scatterOf = (film: Film) => ({ ...SCATTER_DEFAULTS, ...film.meta.scatter,
  core: (film.meta.scatter?.core ?? SCATTER_DEFAULTS.core).map(v => Math.min(2.2, v)) as Vec3,
  tail: (film.meta.scatter?.tail ?? SCATTER_DEFAULTS.tail).map(v => Math.min(9.7, v)) as Vec3 });

/**
 * The light whose film exposure (lattice A) is `target`: Newton's method in log10 light from
 * `guess`, on a finite-difference Jacobian (the lattice is piecewise linear, so it lands in a few
 * steps). Where the Jacobian is singular relative to its size, as on a black and white film
 * whose layers all see the same light (rank 1), the step is the least-squares one along grey,
 * which keeps the light's colour and moves its level. Where the lattice is flat (below its range)
 * the guess stays. Each step is at most a decade (MAX_STEP). Singularity is judged against the columns' lengths (Hadamard's bound), not an
 * absolute value: on the GPU the determinant of a rank-1 Jacobian comes out just non-zero (fused
 * multiply-adds), and inverting it threw pixels far off, as white and black dots.
 */
export function exposedFor(film: Film, target: Vec3, guess: Vec3): Vec3 {
  const h = 1e-3;
  let l = guess.map(v => Math.log10(Math.max(v, 1e-6))) as Vec3;
  for (let it = 0; it < 3; it++) {
    const y = l.map(v => 10 ** v) as Vec3, e0 = filmExposure(film, y);
    const f = e0.map((v, i) => v - target[i]);
    const J = [0, 1, 2].map(m => [0, 1, 2].map(j => {
      const l2 = [...l] as Vec3; l2[j] += h;
      return (filmExposure(film, l2.map(v => 10 ** v) as Vec3)[m] - e0[m]) / h;
    }));
    const [a, b, c] = J[0], [d, e, g] = J[1], [p, q, r] = J[2];
    const det = a * (e * r - g * q) - b * (d * r - g * p) + c * (d * q - e * p);
    const size = Math.hypot(a, d, p) * Math.hypot(b, e, q) * Math.hypot(c, g, r);
    if (Math.abs(det) <= SINGULAR * size) {
      // Along grey: the exposure moves by J·(1, 1, 1) per unit of log light.
      const grey = J.map(row => row[0] + row[1] + row[2]);
      const gg = grey[0] ** 2 + grey[1] ** 2 + grey[2] ** 2;
      if (gg < 1e-12) break;
      const s = Math.max(-MAX_STEP, Math.min(MAX_STEP, (f[0] * grey[0] + f[1] * grey[1] + f[2] * grey[2]) / gg));
      l = l.map(v => Math.min(LIGHT_MAX, v - s)) as Vec3;
      continue;
    }
    const step = solve3(J, f), m = Math.max(...step.map(Math.abs)), k = m > MAX_STEP ? MAX_STEP / m : 1;
    l = l.map((v, i) => Math.min(LIGHT_MAX, v - k * step[i])) as Vec3;
  }
  return l.map(v => 10 ** v) as Vec3;
}

/** `exposedFor`'s largest step, in decades of light, and the most light it returns (log10). From
 * no light (a Fit source's Lanczos3 undershoot at a hard edge goes below zero), the lattice is
 * flat and an unbounded step threw the light to infinity: white chips along edges at Fit. */
export const MAX_STEP = 1, LIGHT_MAX = 4;

/** `exposedFor`'s threshold on |det J| over its columns' lengths: 0 on a black and white film,
 * 0.83 or more on every colour film in the pack. */
export const SINGULAR = 1e-4;

/**
 * Film structure (film version 2) on the light the film sees, after every scene adjustment, as
 * darktable runs spektrafilm after them. On a film stock, darktable's order on the film's layers:
 * Film softness scatters each layer's raw exposure (10^e, sf_halation stage 1), Film edges' change
 * is made in the scattered layers' log exposure (sf_sim_lograw), and the light is found by
 * inverting lattice A, so its per-pixel couplers then develop darktable's result exactly
 * (curve(e - blur(c(e)))). Under any other look: the reference film's scatter and light gain on
 * the RGB light, as before.
 */
export function filmStructureLight(rgb: Float32Array, w: number, h: number, pixelUm: number, film: Film,
  s: { softness: number; softnessScale: number; edges: number }, stock: boolean): Float32Array {
  const n = w * h;
  if (!stock) {
    const light = s.softness > 0 ? scatterImage(rgb, w, h, pixelUm, { ...SCATTER_DEFAULTS, ...film.meta.scatter, amount: s.softness, scale: s.softnessScale }) : rgb.slice();
    if (s.edges <= 0) return light;
    const gain = filmEdgesGain(light, w, h, pixelUm, film, s.edges, false);
    return light.map((v, i) => v * gain[i]);
  }
  const e0 = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) e0.set(filmExposure(film, [rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]]), 3 * i);
  let raw: Float32Array = e0.map(v => 10 ** v);
  if (s.softness > 0) raw = scatterImage(raw, w, h, pixelUm, { ...scatterOf(film), amount: s.softness, scale: s.softnessScale });
  const e = raw.map(v => Math.log10(Math.max(v, 0) + 1e-10));
  const d = s.edges > 0 ? edgesDelta(e, w, h, pixelUm, film, true) : new Float32Array(n * 3);
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const target = [0, 1, 2].map(k => e[3 * i + k] + s.edges * d[3 * i + k]) as Vec3;
    const guess = [0, 1, 2].map(k => rgb[3 * i + k] * 10 ** (target[k] - e0[3 * i + k])) as Vec3;
    out.set(exposedFor(film, target, guess), 3 * i);
  }
  return out;
}
