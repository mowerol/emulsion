// SPDX-License-Identifier: GPL-3.0-or-later
// Hypertone's map on the GPU (docs/plans/frontier-scan-next.md, Part 2; reference engine/hypertone.ts).
// The engine renders the light the film sees (develop tap 15) over the whole, uncropped photo at
// the map's size (the source's mipmaps average it); hypertone.frag.glsl takes it through the
// scanned film to the levelled density's luminance, blurs it with the 1 mm Gaussian, and writes the blurred map,
// minus Y0, into the alpha of the develop pass's unit 5 texture (Film structure's, whose .rgb it
// leaves alone) at the region being rendered.
import type { FilmData } from './film';
import { filmUniforms } from './film';
import type { ScanLevels } from './filmscan';
import type { Gpu, Program, Target } from './gpu';
import { hypertoneSigma } from './hypertone';
import { LUT_UNIT } from './params';
import { gaussianKernel } from './scatter';

const MAX_RADIUS = 32;

export class HypertoneGpu {
  /** Maps made, for checking which drags remake it. */
  maps = 0;

  constructor(private gpu: Gpu, private program: () => Program) {}

  /**
   * The blurred luminance of `light` (the light the film sees over the whole photo, at the map's
   * size) on `film`, into `map` (single-channel float), using `tmp` (the same size) between passes.
   */
  map(light: Target, map: Target, tmp: Target, film: FilmData, filmTex: WebGLTexture, levels: ScanLevels) {
    const g = this.gpu, p = this.program();
    g.bind(0, light.tex);
    g.bind3d(LUT_UNIT, filmTex);
    p.set({ ...filmUniforms(film, 1), uFilmTex: LUT_UNIT, uSrc: 0, uMode: 0, uLevelsA: levels.a, uLevelsB: levels.b });
    g.draw(p, map, map.w, map.h);
    const k = gaussianKernel(hypertoneSigma(Math.max(map.w, map.h)), MAX_RADIUS), r = (k.length - 1) / 2;
    const uK = Array.from({ length: MAX_RADIUS + 1 }, (_, i) => (i <= r ? k[r + i] : 0));
    g.bind(0, map.tex);
    p.set({ uMode: 1, uDir: [1, 0], uRadius: r, uK });
    g.draw(p, tmp, tmp.w, tmp.h);
    g.bind(0, tmp.tex);
    p.set({ uDir: [0, 1] });
    g.draw(p, map, map.w, map.h);
    this.maps++;
  }

  /** `map` minus `y0` into the alpha of `into`, which covers `roi` (x, y, w, h) of the whole photo. */
  write(map: WebGLTexture, into: Target, roi: number[], y0: number) {
    const g = this.gpu, gl = g.gl, p = this.program();
    g.bind(0, map);
    p.set({ uSrc: 0, uMode: 2, uRoi: roi, uY0: y0 });
    gl.colorMask(false, false, false, true);
    try { g.draw(p, into, into.w, into.h); } finally { gl.colorMask(true, true, true, true); }
  }
}
