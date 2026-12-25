// SPDX-License-Identifier: GPL-3.0-or-later
//
// Strand detail: an oriented equaliser for fur and hair after the AI noise reduction, the
// reference for shaders/strands.frag.glsl (engine/strandsgpu.ts runs it).
//
// Method: steerable filters (W. T. Freeman and E. H. Adelson, "The design and use of steerable
// filters", IEEE PAMI 13(9), 1991): at seven scales the Hessian of a Gaussian-blurred luminance is
// steered to the local strand direction from a structure tensor (J. Bigun and G. H. Granlund, 1987;
// the coherence measure of J. Weickert, "Coherence-enhancing diffusion filtering", IJCV 31, 1999).
// Each scale's across-strand part, -n.H.n, and along-strand part, -t.H.t, normalised to peak 1, is
// weighted and summed, and the sum scaled by the coherence, so flat or unstructured areas are left
// alone. No open-source raw developer has this stage, so it deviates from the port-the-community
// rule. The weights below are the only fitted values:
//  - Faithful (strength 1): fitted so the denoised photo has the same across- and along-strand band
//    energy on fur as the clean original, on photos with an OM-3's noise added (ISO 400 to 12800).
//    A denoiser keeps strand contrast across the fur but loses the texture along it; this restores
//    the amount of that texture, not its exact content.
//  - Matched (strength 2): a crisper look, fitted on real OM-3 photos of fur (ISO 200 to 12800) to
//    the look of a commercial denoiser. None of its code, constants or formulas are used.
// ISOs between the fits interpolate in log ISO; outside them the nearest fit is used (Faithful below
// ISO 400 unvalidated).

import type { Plane } from './capture';

/** Scales of the filter bank, in full-resolution pixels. */
export const STRAND_SIGMAS = [0.5, 0.65, 0.85, 1.1, 1.5, 2.0, 2.8] as const;
/** Structure tensor: the low-pass that normalises contrast, the pre-smoothing and the tensor window. */
export const TENSOR = { low: 6, pre: 1, window: 4 } as const;
/** Contrast floor of the prototype's luminance (sensor white 1), scaled by the RAW's baseline gain. */
export const CONTRAST_FLOOR = 0.02;
/** A scale smaller than this in the source's pixels (a shrunken preview) is left out. */
export const MIN_SIGMA = 0.45;
/** Rec. 2020 luminance: the working space's Y row. */
export const REC2020_Y = [0.2627, 0.678, 0.0593] as const;

export interface StrandWeights { alpha: readonly number[]; beta: readonly number[] }

export const STRAND_FITS: { faithful: Record<number, StrandWeights>; matched: Record<number, StrandWeights> } = {
  faithful: {
    400: { alpha: [0.9571, -0.0556, -1.204, 0.3879, 0.5391, -0.4101, 0.1122], beta: [-0.5083, 0.0697, 1.548, -0.1239, -0.9231, 0.4887, -0.0496] },
    800: { alpha: [1.2954, -0.0951, -1.4835, 0.4557, 0.6411, -0.4597, 0.1089], beta: [-0.6231, 0.0941, 2.142, -0.2038, -1.4309, 0.7533, -0.0309] },
    1600: { alpha: [1.6941, -0.1932, -1.7499, 0.534, 0.7189, -0.4972, 0.1133], beta: [-0.6995, 0.0017, 2.8898, -0.1661, -1.9779, 0.9493, 0.0287] },
    3200: { alpha: [1.8335, -0.1104, -1.7587, 0.3474, 0.8362, -0.4844, 0.0857], beta: [-0.7193, 0.0571, 3.1639, -0.1721, -2.1352, 1.0598, 0.0222] },
    6400: { alpha: [2.2471, -0.1765, -1.9, 0.3462, 0.8344, -0.4467, 0.0827], beta: [-0.5756, -0.0381, 3.6121, 0.266, -2.3447, 0.8561, 0.178] },
    12800: { alpha: [2.5569, 0.077, -1.9893, 0.0755, 1.0525, -0.5245, 0.111], beta: [-0.3138, 0.1076, 3.5881, 0.6128, -2.1183, 0.5679, 0.2686] },
  },
  matched: {
    200: { alpha: [1.7768, 0.6091, -1.5996, 0.1013, 0.81, -0.5215, 0.2498], beta: [-0.7798, -0.7754, 0.2837, 0.8998, -0.1465, -0.3181, 0.3155] },
    400: { alpha: [1.8166, 0.6241, -1.3727, 0.0587, 0.7417, -0.2896, 0.0991], beta: [-0.476, -0.8214, 0.0522, 1.1155, 0.0819, -0.609, 0.5701] },
    800: { alpha: [1.8617, 0.5559, -1.7777, 0.0379, 0.7211, -0.2682, -0.0018], beta: [-0.8682, -0.8187, 0.587, 1.1311, -0.6106, -0.4225, 0.3802] },
    1600: { alpha: [2.3907, 0.4084, -2.1352, 0.3574, 0.709, -0.4529, 0.1267], beta: [-0.5186, -1.2405, 0.2342, 1.6359, -0.299, -0.5685, 0.5012] },
    3200: { alpha: [1.5048, -1.1474, 0.7863, 1.5382, -1.7679, 0.5042, 0.0712], beta: [2.4121, -3.0234, -1.6815, 2.733, 0.5799, -1.1691, 0.3782] },
    6400: { alpha: [2.1864, 0.742, -0.6164, -0.0337, 0.4168, -0.3658, 0.5662], beta: [-0.5947, 0.0051, 2.454, 0.4369, -1.4465, 0.2466, 1.1695] },
    12800: { alpha: [0.4039, -0.314, 0.9414, 0.4497, -1.1028, 0.7595, -0.2226], beta: [0.5142, -0.9164, -0.3079, 0.4473, -0.0114, -0.0008, 0.3739] },
  },
};

/** Linear in log2 ISO between the fitted ISOs, the nearest fit outside them. */
function fitAt(fits: Record<number, StrandWeights>, iso: number): StrandWeights {
  const isos = Object.keys(fits).map(Number).sort((p, q) => p - q);
  const x = Math.log2(Math.min(isos[isos.length - 1], Math.max(isos[0], iso > 0 ? iso : 6400)));
  let i = 0;
  while (i < isos.length - 2 && x > Math.log2(isos[i + 1])) i++;
  const a = isos[i], b = isos[i + 1];
  const t = Math.min(1, Math.max(0, (x - Math.log2(a)) / (Math.log2(b) - Math.log2(a))));
  const mix = (p: readonly number[], q: readonly number[]) => p.map((v, k) => v * (1 - t) + q[k] * t);
  return { alpha: mix(fits[a].alpha, fits[b].alpha), beta: mix(fits[a].beta, fits[b].beta) };
}

/** The weights for an ISO. */
export function strandWeights(iso: number, which: 'faithful' | 'matched'): StrandWeights {
  return fitAt(STRAND_FITS[which], iso);
}

/** The slider (0 to 2) as the weights of the faithful and matched results: 0, 1 and 2 are exact. */
export function strandMix(strength: number): { faithful: number; matched: number } {
  const s = Math.min(2, Math.max(0, strength));
  return s <= 1 ? { faithful: s, matched: 0 } : { faithful: 2 - s, matched: s - 1 };
}

/** Gaussian taps for offsets 0..r, as scipy's gaussian_filter (truncate 4). */
export function gaussianTaps(sigma: number): Float64Array {
  const r = Math.max(0, Math.floor(4 * sigma + 0.5));
  const k = Float64Array.from({ length: r + 1 }, (_, x) => Math.exp(-x * x / (2 * sigma * sigma)));
  let sum = k[0];
  for (let x = 1; x <= r; x++) sum += 2 * k[x];
  return k.map(v => v / sum);
}

/**
 * The scale's sampled kernels for offsets 0..r (g even, d1 odd, d2 even): a Gaussian summing to 1,
 * its first derivative with sum(x d1) = 1 and its second with sum(d2) = 0, sum(x^2 d2) = 2.
 */
export function strandKernels(sigma: number) {
  const r = Math.ceil(3.5 * sigma) + 1;
  const g = new Float64Array(r + 1), d1 = new Float64Array(r + 1), d2 = new Float64Array(r + 1);
  for (let x = 0; x <= r; x++) g[x] = Math.exp(-x * x / (2 * sigma * sigma));
  let gs = g[0];
  for (let x = 1; x <= r; x++) gs += 2 * g[x];
  let m1 = 0, d2sum = 0;
  for (let x = 0; x <= r; x++) {
    g[x] /= gs;
    d1[x] = x / (sigma * sigma) * g[x];
    d2[x] = (x * x / sigma ** 4 - 1 / (sigma * sigma)) * g[x];
    m1 += 2 * x * d1[x];
    d2sum += (x ? 2 : 1) * d2[x];
  }
  let m2 = 0;
  for (let x = 0; x <= r; x++) {
    d1[x] /= m1;
    d2[x] -= d2sum * g[x];
    m2 += 2 * x * x * d2[x];
  }
  for (let x = 0; x <= r; x++) d2[x] *= 2 / m2;
  return { r, g, d1, d2 };
}

/** Peak normalisation of -d2 G (its response peaks at 2 / (sigma^2 e)). */
export const strandNorm = (sigma: number) => sigma * sigma * Math.E / 2;

const at = (p: Plane, x: number, y: number) => p.data[Math.min(p.h - 1, Math.max(0, y)) * p.w + Math.min(p.w - 1, Math.max(0, x))];

/** Correlation along x (dx 1) or y with taps for offsets 0..r; odd taps flip sign below 0. Borders clamp. */
function correlate(p: Plane, taps: Float64Array, odd: boolean, horizontal: boolean): Plane {
  const out = new Float64Array(p.w * p.h);
  const r = taps.length - 1;
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
    let s = taps[0] * at(p, x, y);
    for (let u = 1; u <= r; u++) {
      const a = horizontal ? at(p, x + u, y) : at(p, x, y + u);
      const b = horizontal ? at(p, x - u, y) : at(p, x, y - u);
      s += taps[u] * (odd ? a - b : a + b);
    }
    out[y * p.w + x] = s;
  }
  return { w: p.w, h: p.h, data: out };
}

const blur = (p: Plane, sigma: number) => {
  if (sigma < 0.3) return p;
  const t = gaussianTaps(sigma);
  return correlate(correlate(p, t, false, true), t, false, false);
};

/** cos 2t, sin 2t of the across-strand direction, and coherence, of the luminance `y`. */
export function strandTensor(y: Plane, scale = 1, floor = CONTRAST_FLOOR) {
  const low = blur(y, TENSOR.low * scale);
  const v: Plane = { w: y.w, h: y.h, data: y.data.map((value, k) => value / Math.max(floor, low.data[k])) };
  const s = blur(v, TENSOR.pre * scale);
  const n = y.w * y.h;
  const jxx = new Float64Array(n), jyy = new Float64Array(n), jxy = new Float64Array(n);
  for (let j = 0; j < y.h; j++) for (let i = 0; i < y.w; i++) {
    const gx = (at(s, i + 1, j) - at(s, i - 1, j)) / 2, gy = (at(s, i, j + 1) - at(s, i, j - 1)) / 2;
    const k = j * y.w + i;
    jxx[k] = gx * gx; jyy[k] = gy * gy; jxy[k] = gx * gy;
  }
  const [bxx, byy, bxy] = [jxx, jyy, jxy].map(d => blur({ w: y.w, h: y.h, data: d }, TENSOR.window * scale).data);
  const c2 = new Float64Array(n), s2 = new Float64Array(n), coh = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const lam = Math.sqrt((bxx[k] - byy[k]) ** 2 + 4 * bxy[k] ** 2);
    const safe = Math.max(lam, 1e-12);
    c2[k] = (bxx[k] - byy[k]) / safe; s2[k] = 2 * bxy[k] / safe;
    coh[k] = lam / Math.max(bxx[k] + byy[k], 1e-12);
  }
  return { c2, s2, coh };
}

/** The scales a source at `scale` pixels per full-resolution pixel uses, in its own pixels. */
export const strandScales = (scale: number) =>
  STRAND_SIGMAS.map((s, k) => ({ k, sigma: s * scale })).filter(s => s.sigma >= MIN_SIGMA);

/**
 * The faithful and matched luminance deltas of `y` (coherence included). The output adds
 * faithful * F + matched * M (strandMix) to the luminance.
 */
export function strandDetail(y: Plane, iso: number, scale = 1, floor = CONTRAST_FLOOR): { faithful: Plane; matched: Plane } {
  const { c2, s2, coh } = strandTensor(y, scale, floor);
  const F = strandWeights(iso, 'faithful'), M = strandWeights(iso, 'matched');
  const n = y.w * y.h;
  const df = new Float64Array(n), dm = new Float64Array(n);
  for (const { k, sigma } of strandScales(scale)) {
    const { g, d1, d2 } = strandKernels(sigma);
    const ixx = correlate(correlate(y, d2, false, true), g, false, false).data;
    const ixy = correlate(correlate(y, d1, true, true), d1, true, false).data;
    const iyy = correlate(correlate(y, g, false, true), d2, false, false).data;
    const nrm = strandNorm(sigma);
    for (let p = 0; p < n; p++) {
      const across = -(0.5 * (1 + c2[p]) * ixx[p] + s2[p] * ixy[p] + 0.5 * (1 - c2[p]) * iyy[p]) * nrm;
      const along = -(0.5 * (1 - c2[p]) * ixx[p] - s2[p] * ixy[p] + 0.5 * (1 + c2[p]) * iyy[p]) * nrm;
      df[p] += F.alpha[k] * across + F.beta[k] * along;
      dm[p] += M.alpha[k] * across + M.beta[k] * along;
    }
  }
  for (let p = 0; p < n; p++) { df[p] *= coh[p]; dm[p] *= coh[p]; }
  return { faithful: { w: y.w, h: y.h, data: df }, matched: { w: y.w, h: y.h, data: dm } };
}

/**
 * One output pixel: the Amount blend plus the luminance delta, which darkens a pixel by at most
 * 90%. The delta is added along the denoised colour, fading to neutral grey for pixels darker
 * than `floor` (the contrast floor), so near-black and slightly negative pixels (as a denoiser leaves
 * beside catchlights) can't have their colour multiplied up.
 */
export function strandPixel(blend: readonly number[], denoised: readonly number[], luma: readonly number[], delta: number, amount: number, floor: number): number[] {
  const yd = denoised[0] * luma[0] + denoised[1] * luma[1] + denoised[2] * luma[2];
  const y0 = Math.max(yd, 0);
  const d = Math.max(amount * delta, -0.9 * y0);
  return [0, 1, 2].map((c) => blend[c] + (d * (Math.max(denoised[c], 0) + floor)) / (y0 + floor));
}

/** The camera-RGB row giving working-space (Rec. 2020) luminance. */
export function strandLuma(cameraToWorking: readonly (readonly number[])[]): [number, number, number] {
  const row: [number, number, number] = [0, 0, 0];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) row[j] += REC2020_Y[i] * cameraToWorking[i][j];
  return row;
}
