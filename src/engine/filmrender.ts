// Copyright (C) 2026 darktable developers.
// Ported from src/iop/spektrafilm.c process(), src/common/spektra_core.c and spektra_sim.c
// at c247126f9a7a2c3cdfc0f675a7698c24710438ca, pack 0.3.3. Grain is Emulsion's own,
// as requested by Oli. Spatial processing runs on film layers, in upstream order.
// SPDX-License-Identifier: GPL-3.0-or-later
import { filmCorrection, filmDevelop, filmExposure, type Film } from './film';
import { filmBlur } from './filmblur';
import { scatterBank, type ScatterComponent } from './scatter';
import { couplerSpread } from './filmdev';
import { diffusionBank, diffusionFraction, type GlowFilter } from './optics';
import { srgbEotf, srgbOetf } from './color';
import type { Vec3 } from '../film/stocks';
import type { Recipe } from '../film/recipe';
import optics from '../film/spectral-optics.json';

export interface FilmRenderSettings {
  pixelUm: number;
  /** Absolute image-pixel origin, so decimated blurs share a grid across regions. */
  origin?: [number, number];
  softness: number;
  softnessScale: number;
  edges: number;
  /** darktable's halation amount, 0–8, and spatial scale. */
  halation: number;
  halationScale: number;
  /** Existing Glow slider, 0–100, and spatial scale. */
  glow: number;
  glowScale: number;
  glowFilter: GlowFilter;
  /** Source/full-resolution ratio; scanner radius shrinks for previews. */
  scanScale: number;
}

export function filmRenderSettings(r: Recipe, pixelUm: number, scanScale = 1, origin: [number, number] = [0, 0]): FilmRenderSettings {
  return { pixelUm, scanScale, origin, softness: Math.min(r.filmSoftness, 100) / 100,
    softnessScale: Math.max(1, r.filmSoftness / 100), edges: r.filmEdges / 100,
    halation: r.halation * .08, halationScale: r.halationSize / 100,
    glow: r.glow, glowScale: r.glowSize / 100, glowFilter: r.glowFilter ?? 'black-pro-mist' };
}

export function filmHalation(film: Film): { strength: Vec3; sigmaUm: number } {
  const p = optics.stocks[film.meta.film as keyof typeof optics.stocks];
  if (!p) throw Error(`No pinned halation data for ${film.meta.film}`);
  return { strength: p.strength as Vec3, sigmaUm: Math.min(65, p.sigmaUm) };
}

export function filmScatterBank(f: Film, s: FilmRenderSettings): ScatterComponent[] {
  const p = f.meta.scatter;
  return scatterBank(s.pixelUm, { core: p.core.map(x => Math.min(2.2, x)) as Vec3,
    tail: p.tail.map(x => Math.min(9.7, x)) as Vec3, tailWeight: p.tailWeight, amount: s.softness, scale: s.softnessScale });
}

/** A bank on film layers; different sigmas per layer, weights exactly as upstream. */
function bank(rgb: Float32Array, w: number, h: number, components: ScatterComponent[], base: number, wideAt: number, s: FilmRenderSettings): Float32Array {
  const out = Float32Array.from(rgb, v => base * v);
  for (const comp of components) for (let c = 0; c < 3; c++) {
    const blurred = filmBlur(rgb, w, h, comp.sigma[c], wideAt, s.origin);
    for (let i = c; i < out.length; i += 3) out[i] += comp.weight[c] * blurred[i];
  }
  return out;
}

/** Scene-linear Rec.2020 -> complete encoded film print, before Emulsion grain/finish. */
export function renderFilm(rgb: Float32Array, w: number, h: number, film: Film, s: FilmRenderSettings): Float32Array {
  if (rgb.length !== w * h * 3) throw Error('Film input dimensions do not match');
  let raw: Float32Array = new Float32Array(rgb.length);
  for (let i = 0; i < w * h; i++) {
    const e = filmExposure(film, Array.from(rgb.subarray(i * 3, i * 3 + 3)) as Vec3);
    raw.set(e.map(v => Math.max(0, 10 ** v - 1e-10)), i * 3);
  }
  if (s.glow > 0) {
    const p = diffusionFraction(s.glow, s.glowFilter);
    const b = diffusionBank(s.glowFilter).map(c => ({ sigma: [0, 1, 2].map(() => c.sigma * Math.max(s.glowScale, 1e-6) / s.pixelUm) as Vec3, weight: c.weight.map(v => p * v) as Vec3 }));
    raw = bank(raw, w, h, b, 1 - p, 100, s);
  }
  if (s.softness > 0) raw = bank(raw, w, h, filmScatterBank(film, s), 1 - s.softness, Infinity, s);
  if (s.halation > 0) {
    const p = filmHalation(film), a = p.strength.map(v => v * s.halation);
    const b = [1, 2, 3].map((bounce, i) => ({ sigma: [0, 1, 2].map(() => p.sigmaUm * Math.max(s.halationScale, 1e-3) * Math.sqrt(bounce) / s.pixelUm) as Vec3, weight: [0, 1, 2].map(() => [1, .5, .25][i] / 1.75) as Vec3 }));
    const blurred = bank(raw, w, h, b, 0, 100, s);
    raw = Float32Array.from(raw, (v, i) => (v + a[i % 3] * blurred[i]) / (1 + a[i % 3]));
  }
  const e = Float32Array.from(raw, v => Math.log10(Math.max(0, v) + 1e-10));
  const corr = new Float32Array(e.length);
  for (let i = 0; i < w * h; i++) corr.set(filmCorrection(film, Array.from(e.subarray(3 * i, 3 * i + 3)) as Vec3), 3 * i);
  let spread = corr;
  if (s.edges > 0 && film.meta.couplers.active) {
    spread = new Float32Array(corr.length);
    for (const c of couplerSpread(film, s.pixelUm)) {
      const b = filmBlur(corr, w, h, c.sigma, 16, s.origin);
      for (let i = 0; i < corr.length; i++) spread[i] += c.weight * b[i];
    }
  }
  const print = new Float32Array(rgb.length);
  for (let i = 0; i < w * h; i++) {
    const cr = [0, 1, 2].map(k => corr[3 * i + k] + s.edges * (spread[3 * i + k] - corr[3 * i + k])) as Vec3;
    const encoded = filmDevelop(film, Array.from(e.subarray(3 * i, 3 * i + 3)) as Vec3, cr);
    print.set(encoded.map(srgbEotf), 3 * i);
  }
  const sigma = .7 * Math.min(1, s.scanScale);
  const blurred = sigma < .3 ? print : filmBlur(print, w, h, sigma, Infinity, [0, 0], true);
  return Float32Array.from(print, (v, i) => srgbOetf(Math.max(0, v + .7 * (v - blurred[i]))));
}

/** spektrafilm.c _max_halo_sigma / SF_HALO_SIGMAS: four times the widest active sigma. */
export function filmRenderReach(f: Film, s: FilmRenderSettings): number {
  const b = filmScatterBank(f, s);
  const scatter = s.softness > 0 ? Math.max(...b.flatMap(c => c.sigma)) : 0;
  const hal = s.halation > 0 ? filmHalation(f).sigmaUm * s.halationScale * Math.sqrt(3) / s.pixelUm : 0;
  const diff = s.glow > 0 ? Math.max(...diffusionBank(s.glowFilter).map(c => c.sigma)) * s.glowScale / s.pixelUm : 0;
  const coupler = s.edges > 0 ? Math.max(...couplerSpread(f, s.pixelUm).map(c => c.sigma)) : 0;
  const scanner = .7 * Math.min(1, s.scanScale);
  return Math.ceil(4 * Math.max(scatter, hal, diff, coupler, scanner));
}
