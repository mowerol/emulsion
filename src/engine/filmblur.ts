// Copyright (C) 2012-2026 darktable developers.
// Ported from darktable src/common/spektra_core.c (_sf_blur, sf_wide_blur_plan) and
// src/common/gaussian.c at c247126f9a7a2c3cdfc0f675a7698c24710438ca.
// The YvV filter is evaluated by its causal impulse response for WebGL's independent
// fragments, preserving the forward/backward edge seeds. The impulse is sampled
// over 24σ and trailing taps below 1e-10 are trimmed; independent C renders bound the error.
// SPDX-License-Identifier: GPL-3.0-or-later
import { gaussianKernel } from './scatter';

function yvv(s: number) {
  const q = s >= 2.5 ? .98711 * s - .96330 : 3.97156 - 4.14554 * Math.sqrt(1 - .26891 * s);
  const q2 = q * q, q3 = q2 * q;
  const b0 = 1.57825 + 2.44413 * q + 1.4281 * q2 + .422205 * q3;
  const b1 = (2.44413 * q + 2.85619 * q2 + 1.26661 * q3) / b0;
  const b2 = -(1.4281 * q2 + 1.26661 * q3) / b0, b3 = .422205 * q3 / b0;
  return [1 - b1 - b2 - b3, b1, b2, b3];
}

/** A direct symmetric kernel below the upstream crossover, a causal YvV kernel above it. */
export function filmBlurKernel(sigma: number, exact = false): { weights: Float32Array; causal: boolean } {
  if (sigma < 1e-6) return { weights: Float32Array.of(1), causal: false };
  if (exact || sigma < 3) {
    const k = gaussianKernel(sigma);
    return { weights: k.slice((k.length - 1) / 2), causal: false };
  }
  const [B, , B2, B3] = yvv(sigma).map(Math.fround);
  const B1 = 1 - B - B2 - B3;
  const values: number[] = [];
  let a = 0, b = 0, c = 0;
  // Above sigma 100 every caller uses upstream's decimation. A generous 24σ
  // also covers the tiny negative lobes of the third-order filter.
  for (let i = 0; i < Math.ceil(24 * sigma) + 32; i++) {
    const v = (i === 0 ? B : 0) + B1 * a + B2 * b + B3 * c;
    values.push(v); c = b; b = a; a = v;
  }
  while (values.length > 1 && Math.abs(values[values.length - 1]) < 1e-10) values.pop();
  return { weights: Float32Array.from(values), causal: true };
}

/** sf_wide_blur_plan: grid anchored to the image, effective YvV variance preserved. */
export function filmWidePlan(sigma: number, w: number, h: number, origin: [number, number] = [0, 0]) {
  const k = Math.floor(Math.fround(sigma) / 8);
  const passes = Math.ceil((sigma / 150) ** 2) || 1;
  const [B, b1, b2, b3] = yvv(sigma / Math.sqrt(passes));
  const P = b1 + 2 * b2 + 3 * b3, Q = b1 + 4 * b2 + 9 * b3;
  const target = passes * 2 * (P * P / (B * B) + Q / B);
  const lowSigma = Math.fround(Math.sqrt(target - (k * k - 1) / 12 - k * k / 6) / k);
  const offset = origin.map(x => (x % k + k) % k) as [number, number];
  return { k, sigma: lowSigma, w: Math.floor((offset[0] + w - 1) / k) + 1, h: Math.floor((offset[1] + h - 1) / k) + 1, offset };
}

/** The separable filter on interleaved RGB, including the backward sweep's own edge seed. */
export function filmBlur(rgb: Float32Array, w: number, h: number, sigma: number, wideAt = Infinity, origin: [number, number] = [0, 0], exact = false): Float32Array {
  if (sigma < 1e-6) return rgb.slice();
  if (sigma >= wideAt) {
    const p = filmWidePlan(sigma, w, h, origin);
    const low = new Float32Array(p.w * p.h * 3);
    for (let Y = 0; Y < p.h; Y++) for (let X = 0; X < p.w; X++) {
      const x0 = Math.max(0, X * p.k - p.offset[0]), x1 = Math.min(w, (X + 1) * p.k - p.offset[0]);
      const y0 = Math.max(0, Y * p.k - p.offset[1]), y1 = Math.min(h, (Y + 1) * p.k - p.offset[1]);
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let y = y0; y < y1; y++) { let row = 0; for (let x = x0; x < x1; x++) row += rgb[3 * (y * w + x) + c]; sum += row / (x1 - x0); }
        low[3 * (Y * p.w + X) + c] = sum / (y1 - y0);
      }
    }
    const b = filmBlur(low, p.w, p.h, p.sigma, Infinity, [0, 0], true);
    const out = new Float32Array(rgb.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = Math.max(0, Math.min(p.w - 1, (x + p.offset[0] + .5) / p.k - .5));
      const v = Math.max(0, Math.min(p.h - 1, (y + p.offset[1] + .5) / p.k - .5));
      const X = Math.floor(u), Y = Math.floor(v), fx = u - X, fy = v - Y;
      for (let c = 0; c < 3; c++) {
        const at = (dx: number, dy: number) => b[3 * (Math.min(p.h - 1, Y + dy) * p.w + Math.min(p.w - 1, X + dx)) + c];
        const top = at(0, 0) + fx * (at(1, 0) - at(0, 0)), bot = at(0, 1) + fx * (at(1, 1) - at(0, 1));
        out[3 * (y * w + x) + c] = top + fy * (bot - top);
      }
    }
    return out;
  }
  const { weights: k, causal } = filmBlurKernel(sigma, exact);
  let input = rgb;
  for (const [dx, dy] of causal ? [[1, 0], [-1, 0], [0, 1], [0, -1]] : [[1, 0], [0, 1]]) {
    const out = new Float32Array(rgb.length);
    const at = (x: number, y: number, c: number) => input[3 * (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) + c];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      const seed = causal ? at(dx ? dx > 0 ? 0 : w - 1 : x, dy ? dy > 0 ? 0 : h - 1 : y, c) : 0;
      let sum = seed + k[0] * (at(x, y, c) - seed);
      for (let i = 1; i < k.length; i++) sum += k[i] * (causal ? at(x - dx * i, y - dy * i, c) - seed : at(x - dx * i, y - dy * i, c) + at(x + dx * i, y + dy * i, c));
      out[3 * (y * w + x) + c] = sum;
    }
    input = out;
  }
  return input;
}
