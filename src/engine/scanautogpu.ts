// SPDX-License-Identifier: GPL-3.0-or-later
// Auto levels' prescan on the GPU (docs/plans/frontier-scan-next.md, Part 1), modelled on
// AdaptiveToneGpu: one small, cached whole-photo measurement. scanauto.frag.glsl renders the whole,
// uncropped photo at 128 × 128 as the camera exposed it through the scanned film to its balanced
// density; engine/scanauto.ts turns that into the levels. Exposure, white balance, every other
// slider, crop, zoom and output size are not inputs, so no drag measures again.
import type { FilmData } from './film';
import type { Gpu, Program, Target } from './gpu';
import { LUT_UNIT, type Uniforms } from './params';
import { filmUniforms } from './film';
import { scanAuto, scanAutoStock, SCAN_AUTO_SIZE, type ScanAutoResult, type ScanAutoStock } from './scanauto';

/** The input stage's uniforms that aren't sliders: the photo's encoding and camera transform. */
const INPUT = ['uInputMode', 'uToWorking'];

const stocks = new WeakMap<FilmData, ScanAutoStock>();
/** A scanned film's Auto levels constants, worked out once per film. */
export const stockOf = (film: FilmData) => { let s = stocks.get(film); if (!s) stocks.set(film, s = scanAutoStock(film)); return s; };

export class ScanAutoGpu {
  private target: Target | null = null;
  private made: { texture: WebGLTexture; key: string; result: ScanAutoResult } | null = null;
  /** Measurements made, for checking that a drag reuses the photo's. */
  analyses = 0;
  /** The last prescan's balanced densities (the probe compares them with the reference). */
  samples: Float32Array | null = null;

  constructor(private gpu: Gpu, private program: () => Program) {}

  /** Levels for the photo in `texture` on `film` (lattice texture `filmTex`, id `filmId`). */
  analyze(texture: WebGLTexture, uniforms: Uniforms, film: FilmData, filmId: number, filmTex: WebGLTexture): ScanAutoResult {
    const key = JSON.stringify([filmId, ...INPUT.map(k => uniforms[k])]);
    if (this.made?.texture === texture && this.made.key === key) return this.made.result;
    const g = this.gpu, gl = g.gl, n = SCAN_AUTO_SIZE;
    const target = this.target ??= g.target(n, n, g.hdr, g.hdr && g.float32);
    const program = this.program();
    g.bind(0, texture);
    g.bind3d(LUT_UNIT, filmTex);
    program.set({ ...INPUT.reduce((o, k) => ({ ...o, [k]: uniforms[k] }), {}), ...filmUniforms(film, 1), uSrc: 0, uFilmTex: LUT_UNIT, uEncode8: target.hdr ? 0 : 1 });
    g.draw(program, target, n, n);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    const samples = new Float32Array(n * n * 3);
    if (target.hdr) {
      const px = new Float32Array(n * n * 4);
      gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, px);
      for (let i = 0; i < n * n; i++) for (let c = 0; c < 3; c++) samples[3 * i + c] = px[4 * i + c];
    } else {
      const px = new Uint8Array(n * n * 4);
      gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, px);
      for (let i = 0; i < n * n; i++) for (let c = 0; c < 3; c++) samples[3 * i + c] = px[4 * i + c] / 255 * 4.5 - 0.5;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const result = scanAuto(samples, n, n, stockOf(film));
    this.samples = samples;
    this.made = { texture, key, result };
    this.analyses++;
    return result;
  }

  dispose() {
    if (this.target) this.gpu.free(this.target);
    this.target = this.made = this.samples = null;
  }
}
