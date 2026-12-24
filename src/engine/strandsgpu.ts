// SPDX-License-Identifier: GPL-3.0-or-later
// Runs strand detail (engine/strands.ts) on the GPU with shaders/strands.frag.glsl: the structure
// tensor, then per scale an x pass and a steered, weighted y pass accumulated into two deltas
// (faithful, matched). The deltas are kept per denoised texture, so the slider and the Amount only
// redraw the final blend. A whole 20 MP photo holds about 0.7 GiB while it is built (32-bit
// luminance and scale images, half-float tensor and deltas) and keeps 80 MiB (the deltas).
import strandsShader from './shaders/strands.frag.glsl?raw';
import { SHADERS } from './shaders';
import { gaussianTaps, strandKernels, strandNorm, strandScales, strandWeights, TENSOR } from './strands';
import type { Gpu, Program, Target } from './gpu';
import type { Uniforms } from './params';

/** Tensor products are stored times this, so small gradients don't underflow in half floats. */
const PRODUCT_SCALE = 1e4;
const KEEP = 2;

interface Made { key: string; input: WebGLTexture; acc: Target }

export class StrandDetailGpu {
  private p: Program;
  private made: Made[] = [];
  constructor(private g: Gpu) {
    this.p = g.program(SHADERS.vertex, strandsShader);
    this.p.set({ uIn: 0, uAux: 1, uAcc: 2, uOriginal: 3, uDenoised: 4 });
  }

  /** Bind the inputs; every other unit gets `fill` so no sampler can see the target being drawn. */
  private draw(out: Target, inputs: { in: WebGLTexture; aux?: WebGLTexture; acc?: WebGLTexture; original?: WebGLTexture; denoised?: WebGLTexture }, uniforms: Uniforms) {
    const g = this.g;
    g.bind(0, inputs.in); g.bind(1, inputs.aux ?? inputs.in); g.bind(2, inputs.acc ?? inputs.in);
    g.bind(3, inputs.original ?? inputs.in); g.bind(4, inputs.denoised ?? inputs.in);
    this.p.set(uniforms);
    g.draw(this.p, out, out.w, out.h);
  }

  private blur(t: Target, sigma: number, single: boolean | 'rg', precise: boolean): Target {
    if (sigma < 0.3) return t;
    const r = gaussianTaps(sigma).length - 1;
    const mid = this.g.target(t.w, t.h, true, precise, single), out = this.g.target(t.w, t.h, true, precise, single);
    this.draw(mid, { in: t.tex }, { uMode: 1, uDir: [1, 0], uSigma: sigma, uRadius: r });
    this.draw(out, { in: mid.tex }, { uMode: 1, uDir: [0, 1], uSigma: sigma, uRadius: r });
    this.g.free(mid);
    this.g.free(t);
    return out;
  }

  /** The two deltas (rg: faithful, matched) of a denoised camera-RGB texture, made once per input. */
  detail(denoised: WebGLTexture, w: number, h: number, iso: number, scale: number, luma: readonly number[], floor: number): Target {
    const key = JSON.stringify([w, h, iso, scale, luma, floor]);
    const hit = this.made.find(m => m.input === denoised && m.key === key);
    if (hit) {
      this.made = [hit, ...this.made.filter(m => m !== hit)];
      return hit.acc;
    }
    const g = this.g, precise = g.float32;
    const y = g.target(w, h, true, precise, true);
    this.draw(y, { in: denoised }, { uMode: 0, uLuma: [...luma] });
    // Structure tensor (strandTensor).
    let low = g.target(w, h, true, precise, true);
    this.draw(low, { in: y.tex }, { uMode: 1, uDir: [1, 0], uSigma: 1e9, uRadius: 0 }); // a copy
    low = this.blur(low, TENSOR.low * scale, true, precise);
    let v = g.target(w, h, true, precise, true);
    this.draw(v, { in: y.tex, aux: low.tex }, { uMode: 2, uFloor: floor });
    g.free(low);
    v = this.blur(v, TENSOR.pre * scale, true, precise);
    let prod = g.target(w, h, true);
    this.draw(prod, { in: v.tex }, { uMode: 3, uProductScale: PRODUCT_SCALE });
    g.free(v);
    prod = this.blur(prod, TENSOR.window * scale, false, false);
    const tensor = g.target(w, h, true);
    this.draw(tensor, { in: prod.tex }, { uMode: 4 });
    g.free(prod);
    // The filter bank.
    const F = strandWeights(iso, 'faithful'), M = strandWeights(iso, 'matched');
    const xs = g.target(w, h, true, precise);
    let acc = g.target(w, h, true, false, 'rg'), next = g.target(w, h, true, false, 'rg');
    let first = true;
    for (const { k, sigma } of strandScales(scale)) {
      const { r, g: gk, d1, d2 } = strandKernels(sigma);
      const pad = (a: Float64Array) => Array.from({ length: 16 }, (_, i) => a[i] ?? 0);
      const taps = { uG: pad(gk), uD1: pad(d1), uD2: pad(d2), uRadius: r };
      this.draw(xs, { in: y.tex }, { uMode: 5, ...taps });
      this.draw(next, { in: xs.tex, aux: tensor.tex, acc: acc.tex }, {
        uMode: 6, ...taps, uNorm: strandNorm(sigma), uFirst: first ? 1 : 0,
        uWeights: [F.alpha[k], F.beta[k], M.alpha[k], M.beta[k]],
      });
      [acc, next] = [next, acc];
      first = false;
    }
    if (first) this.draw(acc, { in: y.tex, aux: tensor.tex }, { uMode: 6, uRadius: 0, uG: new Array(16).fill(0), uD1: new Array(16).fill(0), uD2: new Array(16).fill(0), uNorm: 0, uFirst: 1, uWeights: [0, 0, 0, 0] });
    g.free(next); g.free(xs); g.free(tensor); g.free(y);
    this.made.unshift({ key, input: denoised, acc });
    while (this.made.length > KEEP) g.free(this.made.pop()!.acc);
    return acc;
  }

  /** The Amount blend with the strand detail added (strandPixel) into `out`. */
  apply(out: Target, original: WebGLTexture, denoised: WebGLTexture, acc: Target, amount: number, mix: { faithful: number; matched: number }, luma: readonly number[], floor: number) {
    this.draw(out, { in: acc.tex, acc: acc.tex, original, denoised }, { uMode: 7, uAmount: amount, uMix: [mix.faithful, mix.matched], uLuma: [...luma], uFloor: floor });
  }

  /** Free every kept result (the photo changed or the engine is disposed). */
  dispose() {
    for (const m of this.made) this.g.free(m.acc);
    this.made = [];
  }
}
