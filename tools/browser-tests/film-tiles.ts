// SPDX-License-Identifier: GPL-3.0-or-later
// Padded tile extraction/composition versus a whole-frame film render, plus preview cost.
import { Gpu } from '../../src/engine/gpu';
import { SHADERS } from '../../src/engine/shaders';
import { FilmRenderGpu } from '../../src/engine/filmrendergpu';
import { filmTextureData, parseFilm } from '../../src/engine/film';
import type { FilmRenderSettings } from '../../src/engine/filmrender';
const assert = (v: unknown, why: string) => { if (!v) throw Error(why); };
try {
  const g = new Gpu(document.createElement('canvas')), gl = g.gl, renderer = new FilmRenderGpu(g);
  const film = parseFilm(await (await fetch('/looks/film/kodak_gold_200.film')).arrayBuffer());
  const t = filmTextureData(film), tex = g.lutTexture(t.data, t.size, false, t.depth, true);
  const copy = g.program(SHADERS.vertex, `#version 300 es
precision highp float; in vec2 vUv; out vec4 outColor;
uniform sampler2D uSource; uniform vec4 uArea;
void main() { outColor = texture(uSource, uArea.xy + vUv * uArea.zw); }`);
  const w = 768, h = 192;
  const source = g.target(w, h, true, true), whole = g.target(w, h, true, true), tiled = g.target(w, h, true, true);
  const pixels = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels.set(x % 71 < 20 ? [1.2, .03, .01, 1] : x % 83 < 50 ? [.01, .5, .02, 1] : [.02, .03, 1.2, 1], 4 * (y * w + x));
  g.scratch(); gl.bindTexture(gl.TEXTURE_2D, source.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, pixels);
  const s: FilmRenderSettings = { pixelUm: 50, softness: 1, softnessScale: 1, edges: 1, halation: 0, halationScale: 1, glow: 0, glowScale: 1, glowFilter: 'black-pro-mist', scanScale: 1, origin: [7, 11] };
  const read = (fbo: WebGLFramebuffer, W: number, H: number) => { const p = new Float32Array(W * H * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, p); return p; };
  const cases = [];
  for (const pixelUm of [50, 6.9]) {
    const settings = { ...s, pixelUm };
    for (const _ of renderer.renderSteps(source.tex, w, h, film, tex, settings, whole)) { void _; }
    for (const _ of renderer.imageSteps(w, h, film, tex, settings, tiled, target => {
      const a = target.area!;
      copy.set({ uSource: 0, uArea: [a.x / w, a.y / h, a.w / w, a.h / h] });
      g.bind(0, source.tex); g.draw(copy, target, target.w, target.h);
    }, 192)) { void _; }
    const a = read(whole.fbo, w, h), b = read(tiled.fbo, w, h);
    let worst = 0;
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]) * 255);
    assert(worst < .15, 'Tiled/whole difference at ' + pixelUm + 'um: ' + worst);
    cases.push({ pixelUm, worst8bit: worst });
  }
  // Capture/lens need a larger source border than the film output does. Only develop
  // the requested output core, while still extracting its complete upstream halo.
  const core = { x: 290, y: 0, w: 170, h };
  let extracts = 0;
  for (const _ of renderer.imageSteps(w, h, film, tex, { ...s, pixelUm: 6.9 }, tiled, target => {
    extracts++;
    const a = target.area!;
    copy.set({ uSource: 0, uArea: [a.x / w, a.y / h, a.w / w, a.h / h] });
    g.bind(0, source.tex); g.draw(copy, target, target.w, target.h);
  }, 192, undefined, core)) { void _; }
  assert(extracts === 1, 'Unneeded film tiles outside the output core: ' + extracts);
  const fullPixels = read(whole.fbo, w, h), corePixels = read(tiled.fbo, w, h);
  let coreError = 0;
  for (let y = 0; y < h; y++) for (let x = core.x; x < core.x + core.w; x++) for (let c = 0; c < 3; c++) {
    const i = 4 * (y * w + x) + c;
    coreError = Math.max(coreError, Math.abs(fullPixels[i] - corePixels[i]) * 255);
  }
  assert(coreError < .15, 'Film output core differs: ' + coreError);
  renderer.release(); g.free(source); g.free(whole); g.free(tiled);
  // A real preview-sized frame, with the physical film pitch at that scale. Compilation is warm.
  const W = 1500, H = 1000, scene = g.target(W, H, true, true), out = g.target(W, H, true);
  gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo); gl.clearColor(.18, .12, .08, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  const before = performance.now();
  let passes = 0;
  for (const _ of renderer.renderSteps(scene.tex, W, H, film, tex, { ...s, pixelUm: 36000 / W, origin: [0, 0], scanScale: W / 6000 }, out)) { passes++; void _; }
  read(out.fbo, 1, 1);
  const previewMs = performance.now() - before;
  assert(gl.getError() === gl.NO_ERROR, 'Tiled/preview GL error');
  renderer.dispose(); g.free(scene); g.free(out); gl.deleteTexture(tex); gl.deleteProgram(copy.handle);
  document.body.dataset.result = 'PASS: ' + JSON.stringify({ cases, coreError, extracts, previewMs, passes });
} catch (error) { document.body.dataset.result = 'FAIL: ' + String(error); }
