// SPDX-License-Identifier: GPL-3.0-or-later
// Shadows' base on the GPU (shaders/shadowmap.frag.glsl), mirroring shadowBase and shadowGuide in
// shadowllf.ts: darktable's local Laplacian filter on the map's log luminance, through the Clarity
// port's own shaders (llcurve, llreduce, llcollapse with the ten-level log grid), then the guided
// filter's coefficients for the develop pass's upsampling.
import type { Gpu, Program, Target } from './gpu';
import { SHADERS } from './shaders';
import { LOG_GAMMAS, levelSize, numLevels } from './locallaplacian';
import { SHADOW_GUIDE_EPS, SHADOW_GUIDE_RADIUS, SHADOW_LL, SHADOW_UNIT, shadowInput } from './shadowllf';

export class ShadowMap {
  private p: Program;
  private curve: Program;
  private reduce: Program;
  private collapse: Program;
  private t = new Map<string, Target>();

  constructor(private g: Gpu) {
    this.p = g.program(SHADERS.vertex, SHADERS.shadowmap);
    this.curve = g.program(SHADERS.vertex, SHADERS.llcurve);
    this.reduce = g.program(SHADERS.vertex, SHADERS.llreduce);
    this.collapse = g.program(SHADERS.vertex, SHADERS.llcollapse.replace('#version 300 es', '#version 300 es\n#define LL_LOG 1'));
  }

  private target(name: string, w: number, h: number): Target {
    const old = this.t.get(name);
    if (old && old.w === w && old.h === h) return old;
    if (old) this.g.free(old);
    const t = this.g.target(w, h, true, this.g.float32);
    this.t.set(name, t);
    return t;
  }

  private run(to: Target, a: Target, b: Target | null, uniforms: Record<string, number | number[]>) {
    this.g.bind(0, a.tex);
    this.g.bind(1, (b ?? a).tex);
    this.p.set({ uA: 0, uB: 1, uDir: [1, 0], uR: 0, uUnit: SHADOW_UNIT, uOrigin: -shadowInput(0) * SHADOW_UNIT, uEps: SHADOW_GUIDE_EPS, ...uniforms });
    this.g.draw(this.p, to, to.w, to.h);
  }

  private box(from: Target, to: Target, tmp: Target, r: number) {
    this.run(tmp, from, null, { uMode: 0, uDir: [1, 0], uR: r });
    this.run(to, tmp, null, { uMode: 0, uDir: [0, 1], uR: r });
  }

  /** The guide (.r a, .g b: base = a * q + b) from a map-sized target whose .b is each map pixel's level. */
  build(levels: Target): Target {
    const g = this.g, { w, h } = levels;
    const n = numLevels(w, h), last = n - 1;
    const sizes = Array.from({ length: n }, (_, l) => [levelSize(w, l), levelSize(h, l)]);
    const pyr = (k: string) => sizes.map(([lw, lh], l) => this.target(`${k}${l}`, lw, lh));
    const A = pyr('A'), B = pyr('B'), C = pyr('C'), O = pyr('O');
    this.run(O[0], levels, null, { uMode: 1 });
    // The remapped images: four levels in A, four in B, two in C with the input carried in .b.
    const { sigma, shadows, highlights, clarity } = SHADOW_LL;
    [A, B, C].forEach((p, k) => {
      const carry = k === 2;
      const gs = LOG_GAMMAS.slice(4 * k, 4 * k + (carry ? 2 : 4));
      g.bind(0, O[0].tex);
      this.curve.set({ uL: 0, uGamma: [...gs, 0, 0, 0, 0].slice(0, 4), uCarry: carry ? 1 : 0, uLl: [sigma, shadows, highlights, clarity] });
      g.draw(this.curve, p[0], p[0].w, p[0].h);
    });
    for (let l = 1; l <= last; l++)
      for (const p of [A, B, C]) {
        g.bind(0, p[l - 1].tex);
        this.reduce.set({ uFine: 0 });
        g.draw(this.reduce, p[l], p[l].w, p[l].h);
      }
    for (let l = last - 1; l >= 0; l--) {
      g.bind(0, l === last - 1 ? g.blackTexture : O[l + 1].tex);
      g.bind(1, A[l].tex); g.bind(2, A[l + 1].tex);
      g.bind(3, B[l].tex); g.bind(4, B[l + 1].tex);
      g.bind(5, C[l].tex); g.bind(6, C[l + 1].tex);
      this.collapse.set({ uCoarse: 0, uA0: 1, uA1: 2, uB0: 3, uB1: 4, uC0: 5, uC1: 6, uTop: l === last - 1 ? 1 : 0, uDelta: l === 0 ? 1 : 0 });
      g.draw(this.collapse, O[l], O[l].w, O[l].h);
    }
    const prod = this.target('prod', w, h), mean = this.target('mean', w, h), tmp = this.target('tmp', w, h), guide = this.target('guide', w, h);
    this.run(prod, levels, O[0], { uMode: 2 });
    this.box(prod, mean, tmp, SHADOW_GUIDE_RADIUS);
    this.run(prod, mean, null, { uMode: 3 });
    this.box(prod, guide, tmp, SHADOW_GUIDE_RADIUS);
    return guide;
  }
}
