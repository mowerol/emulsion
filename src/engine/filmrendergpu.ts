// Copyright (C) 2026 darktable developers.
// Ported from darktable src/iop/spektrafilm.c process() and spektra_core.c at
// c247126f9a7a2c3cdfc0f675a7698c24710438ca. Reference: filmrender.ts / filmblur.ts.
// Spatial operations act on film layers after all scene adjustments. Grain remains Emulsion's.
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Gpu, Target, Program } from './gpu';
import { SHADERS } from './shaders';
import { filmUniforms, type Film } from './film';
import { filmBlurKernel, filmWidePlan } from './filmblur';
import { filmHalation, filmScatterBank, filmRenderReach, type FilmRenderSettings } from './filmrender';
import { diffusionBank, diffusionFraction } from './optics';
import { couplerSpread } from './filmdev';
import type { ScatterComponent } from './scatter';
import type { Vec3 } from '../film/stocks';
import type { PixelRect } from './region';

export class FilmRenderGpu {
  private process: Program;
  private filter: Program;
  private targets = new Map<string, Target>();
  private kernels = new Map<string, WebGLTexture>();
  constructor(private gpu: Gpu) {
    this.process = gpu.program(SHADERS.vertex, SHADERS.filmrender);
    this.filter = gpu.program(SHADERS.vertex, SHADERS.filmblur);
  }

  private target(name: string, w: number, h: number): Target {
    const prev = this.targets.get(name);
    if (prev?.w === w && prev.h === h) return prev;
    if (prev) this.gpu.free(prev);
    const t = this.gpu.target(w, h, true, true);
    this.targets.set(name, t);
    return t;
  }

  private kernel(sigma: Vec3, exact: boolean) {
    const key = JSON.stringify([sigma, exact]);
    const ks = sigma.map(s => filmBlurKernel(s, exact));
    const n = Math.max(...ks.map(k => k.weights.length));
    let tex = this.kernels.get(key);
    if (!tex) {
      if (n > this.gpu.maxTextureSize) throw Error('Film blur kernel exceeds the GPU texture limit');
      const data = new Float32Array(n * 4);
      ks.forEach((k, c) => k.weights.forEach((v, i) => { data[4 * i + c] = v; }));
      const g = this.gpu, gl = g.gl;
      g.scratch(); tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, n, 1, 0, gl.RGBA, gl.FLOAT, data);
      g.params(false);
      this.kernels.set(key, tex);
      if (this.kernels.size > 64) {
        const oldest = this.kernels.keys().next().value!;
        gl.deleteTexture(this.kernels.get(oldest)!); this.kernels.delete(oldest);
      }
    }
    return { tex, radius: n - 1, causal: ks.map(k => Number(k.causal)), reverse: ks.some(k => k.causal) };
  }

  private *blur(src: WebGLTexture, w: number, h: number, sigma: Vec3, wideAt: number, origin: [number, number], exact = false, reduced = false): Generator<void, Target> {
    const g = this.gpu;
    if (sigma[0] >= wideAt) {
      const p = filmWidePlan(sigma[0], w, h, origin);
      const row = this.target('wide-row', p.w, h), low = this.target('wide-low', p.w, p.h);
      this.filter.set({ uMode: 1, uSource: 0, uKernel: 1, uBlock: p.k, uOffset: p.offset });
      g.bind(0, src); g.draw(this.filter, row, row.w, row.h); yield;
      this.filter.set({ uMode: 2 }); g.bind(0, row.tex); g.draw(this.filter, low, low.w, low.h); yield;
      const b = yield* this.blur(low.tex, low.w, low.h, [p.sigma, p.sigma, p.sigma], Infinity, [0, 0], true, true);
      const up = this.target('wide-up', w, h);
      this.filter.set({ uMode: 3, uBlock: p.k, uOffset: p.offset, uLowSize: [p.w, p.h] });
      g.bind(0, b.tex); g.draw(this.filter, up, w, h); yield;
      return up;
    }
    const k = this.kernel(sigma, exact);
    // Decimated banks must not evict the full-size ping-pong surfaces between components.
    const prefix = reduced ? 'low-blur' : 'blur';
    const a = this.target(`${prefix}-a`, w, h), b = this.target(`${prefix}-b`, w, h);
    let input = src;
    const dirs = k.reverse ? [[1, 0], [-1, 0], [0, 1], [0, -1]] : [[1, 0], [0, 1]];
    for (let i = 0; i < dirs.length; i++) {
      const out = input === a.tex ? b : a;
      this.filter.set({ uMode: 0, uSource: 0, uKernel: 1, uDir: dirs[i], uCausal: k.causal, uRadius: k.radius, uReverse: dirs[i].some(v => v < 0) ? 1 : 0 });
      g.bind(0, input); g.bind(1, k.tex); g.draw(this.filter, out, w, h); yield;
      input = out.tex;
    }
    return input === a.tex ? a : b;
  }

  private *bank(src: WebGLTexture, w: number, h: number, bank: ScatterComponent[], base: number, wideAt: number, origin: [number, number]): Generator<void, Target> {
    const g = this.gpu, a = this.target('bank-a', w, h), b = this.target('bank-b', w, h);
    let from = b, into = a;
    for (let i = 0; i < bank.length; i++) {
      const blurred = yield* this.blur(src, w, h, bank[i].sigma, wideAt, origin);
      this.process.set({ uMode: 3, uWeight: bank[i].weight, uFirst: i === 0 ? 1 : 0, uBase: base });
      g.bind(0, blurred.tex); g.bind(1, from.tex); g.bind(2, src);
      g.draw(this.process, into, w, h); yield;
      [into, from] = [from, into];
    }
    return from;
  }

  /** The caller owns `out`; scratch is reusable and can be released after a completed render. */
  *renderSteps(src: WebGLTexture, w: number, h: number, film: Film, filmTex: WebGLTexture, s: FilmRenderSettings, out: Target, held?: Target): Generator<void> {
    const g = this.gpu, origin = s.origin ?? [0, 0];
    const rawA = this.target('raw-a', w, h), rawB = this.target('raw-b', w, h);
    const common = { ...filmUniforms(film, 1), uSource: 0, uOther: 1, uThird: 2, uFilmTex: 3 };
    this.process.set({ ...common, uMode: 0 });
    g.bind(0, src); g.bind(1, g.blackTexture); g.bind(2, g.blackTexture); g.bind3d(3, filmTex);
    g.draw(this.process, rawA, w, h); yield;
    let raw = rawA;
    const keep = (t: Target) => {
      const to = raw === rawA ? rawB : rawA;
      g.gl.bindFramebuffer(g.gl.READ_FRAMEBUFFER, t.fbo);
      g.gl.bindFramebuffer(g.gl.DRAW_FRAMEBUFFER, to.fbo);
      g.gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, g.gl.COLOR_BUFFER_BIT, g.gl.NEAREST);
      raw = to;
    };
    if (s.glow > 0) {
      const p = diffusionFraction(s.glow, s.glowFilter);
      const bank = diffusionBank(s.glowFilter).map(c => ({ sigma: [0, 1, 2].map(() => c.sigma * Math.max(s.glowScale, 1e-6) / s.pixelUm) as Vec3, weight: c.weight.map(v => p * v) as Vec3 }));
      keep(yield* this.bank(raw.tex, w, h, bank, 1 - p, 100, origin));
    }
    if (s.softness > 0) keep(yield* this.bank(raw.tex, w, h, filmScatterBank(film, s), 1 - s.softness, Infinity, origin));
    if (s.halation > 0) {
      const p = filmHalation(film);
      const bank = [1, 2, 3].map((n, i) => ({ sigma: [0, 1, 2].map(() => p.sigmaUm * Math.max(s.halationScale, 1e-3) * Math.sqrt(n) / s.pixelUm) as Vec3, weight: [0, 1, 2].map(() => [1, .5, .25][i] / 1.75) as Vec3 }));
      const blurred = yield* this.bank(raw.tex, w, h, bank, 0, 100, origin);
      const to = raw === rawA ? rawB : rawA;
      this.process.set({ uMode: 4, uWeight: p.strength.map(v => s.halation * v) });
      g.bind(0, raw.tex); g.bind(1, blurred.tex); g.draw(this.process, to, w, h); yield;
      raw = to;
    }
    const corr = this.target('corr', w, h);
    this.process.set({ ...common, uMode: 1 });
    g.bind(0, raw.tex); g.bind3d(3, filmTex); g.draw(this.process, corr, w, h); yield;
    let spread = corr;
    if (s.edges > 0 && film.meta.couplers.active) {
      const bank = couplerSpread(film, s.pixelUm).map(c => ({ sigma: [c.sigma, c.sigma, c.sigma] as Vec3, weight: [c.weight, c.weight, c.weight] as Vec3 }));
      spread = yield* this.bank(corr.tex, w, h, bank, 0, 16, origin);
    }
    if (held) {
      this.process.set({ ...common, uMode: 6, uEdges: s.edges });
      g.bind(0, raw.tex); g.bind(1, spread.tex); g.bind(2, src); g.bind3d(3, filmTex);
      g.draw(this.process, held, w, h); yield;
    }
    const print = this.target('print', w, h);
    this.process.set({ ...common, uMode: 2, uEdges: s.edges });
    g.bind(0, raw.tex); g.bind(1, spread.tex); g.bind3d(3, filmTex); g.draw(this.process, print, w, h); yield;
    const sigma = .7 * Math.min(1, s.scanScale);
    const blurred = sigma < .3 ? print : yield* this.blur(print.tex, w, h, [sigma, sigma, sigma], Infinity, [0, 0], true);
    this.process.set({ uMode: 5 });
    g.bind(0, print.tex); g.bind(1, blurred.tex); g.draw(this.process, out, w, h); yield;
  }

  /** Large stills use padded tiles; absolute coordinates preserve the upstream blur grid. */
  *imageSteps(w: number, h: number, film: Film, filmTex: WebGLTexture, s: FilmRenderSettings, out: Target, extract: (target: Target) => void, tileEdge?: number, held?: Target, core: PixelRect = { x: 0, y: 0, w, h }): Generator<void> {
    const g = this.gpu, pad = filmRenderReach(film, s);
    // Spend the same ~2048² working surface on a larger useful core when the halo is small.
    // Wide optics keep the former 1024 core, so their memory bound does not increase.
    const tile = tileEdge ?? (w * h > 4_000_000 ? Math.max(1024, 2048 - 2 * pad) : Math.max(w, h));
    if (!Number.isInteger(tile) || tile < 1) throw Error('Film tile edge must be a positive integer');
    for (let y = core.y; y < core.y + core.h; y += tile) for (let x = core.x; x < core.x + core.w; x += tile) {
      const cw = Math.min(tile, core.x + core.w - x), ch = Math.min(tile, core.y + core.h - y);
      const x0 = Math.max(0, x - pad), y0 = Math.max(0, y - pad);
      const tw = Math.min(w, x + cw + pad) - x0, th = Math.min(h, y + ch + pad) - y0;
      const source = this.target('scene', tw, th), result = this.target('rendered', tw, th);
      const delta = held ? this.target('held', tw, th) : undefined;
      source.area = { x: x0, y: y0, w: tw, h: th, fullW: w, fullH: h };
      extract(source); yield;
      const steps = this.renderSteps(source.tex, tw, th, film, filmTex, { ...s, origin: [(s.origin?.[0] ?? 0) + x0, (s.origin?.[1] ?? 0) + y0] }, result, delta);
      // Small edge strips need fewer scheduling/fence round trips. Pixel and pass
      // caps keep cancellation bounded; each draw still flushes in the GPU's bands.
      const batch = Math.max(1, Math.min(8, Math.floor(16 * 1024 * 1024 / (tw * th))));
      let submitted = 0;
      try {
        for (let next = steps.next(); !next.done; next = steps.next()) {
          if (++submitted === batch) { submitted = 0; yield; }
        }
        if (submitted) yield;
      } finally { steps.return(undefined); }
      g.gl.bindFramebuffer(g.gl.READ_FRAMEBUFFER, result.fbo);
      g.gl.bindFramebuffer(g.gl.DRAW_FRAMEBUFFER, out.fbo);
      g.gl.blitFramebuffer(x - x0, y - y0, x - x0 + cw, y - y0 + ch, x, y, x + cw, y + ch, g.gl.COLOR_BUFFER_BIT, g.gl.NEAREST);
      if (held && delta) {
        g.gl.bindFramebuffer(g.gl.READ_FRAMEBUFFER, delta.fbo);
        g.gl.bindFramebuffer(g.gl.DRAW_FRAMEBUFFER, held.fbo);
        g.gl.blitFramebuffer(x - x0, y - y0, x - x0 + cw, y - y0 + ch, x, y, x + cw, y + ch, g.gl.COLOR_BUFFER_BIT, g.gl.NEAREST);
      }
      yield;
    }
  }

  release() {
    for (const t of this.targets.values()) this.gpu.free(t);
    this.targets.clear();
  }
  dispose() {
    this.release();
    for (const t of this.kernels.values()) this.gpu.gl.deleteTexture(t);
    this.kernels.clear();
    this.gpu.gl.deleteProgram(this.process.handle); this.gpu.gl.deleteProgram(this.filter.handle);
  }
}
