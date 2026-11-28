// SPDX-License-Identifier: GPL-3.0-or-later
// Integration through the actual develop shader, cache, Amount, and downstream edits.
import { Engine, InputMode } from '../../src/engine/engine';
import { defaultRecipe } from '../../src/film/recipe';
import { withLook, recipeLookFile } from '../../src/film/looks';
import { lutFor, setLooksBase } from '../../src/engine/lutstore';
import { renderFilm, filmRenderSettings } from '../../src/engine/filmrender';
import { REC2020_TO_SRGB, mulVec, srgbEotf, srgbOetf } from '../../src/engine/color';
import type { Vec3 } from '../../src/film/stocks';
const assert = (v: unknown, why: string) => { if (!v) throw Error(why); };
try {
  setLooksBase('/looks/');
  const engine = new Engine(document.createElement('canvas'));
  const w = 128, h = 80, rgb = new Float32Array(w * h * 3), half = new Uint16Array(w * h * 4);
  const values = [0.0078125, .03125, .125, .25, .5, 1, 2, 4];
  const halves = [0x2000, 0x2800, 0x3000, 0x3400, 0x3800, 0x3c00, 0x4000, 0x4400];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = Math.floor(x / 16);
    rgb.set([values[k], values[k], values[k]], 3 * (y * w + x));
    half.set([halves[k], halves[k], halves[k], 0x3c00], 4 * (y * w + x));
  }
  const source = engine.sourceFromHalf({ width: w, height: h, fullWidth: w, fullHeight: h, mode: InputMode.SceneLinear, white: null, data: half });
  const neutral = { ...defaultRecipe('neutral'), captureSharpening: 0, sharpen: 0, grain: 0 };
  const recipe = withLook(neutral, 'film', 'gold200');
  await engine.prepare(recipe);
  engine.render(source, recipe, { target: 'screen', width: w, height: h, seed: 3, deferFilm: true });
  assert(!Reflect.get(engine, 'L').filmPrintMade, 'Provisional resolution built spatial film before capture');
  const before = performance.now();
  const pixels = engine.readPixels(source, recipe, w, h, 3).slice();
  const renderMs = performance.now() - before;
  const film = lutFor(recipeLookFile(recipe)!)!.film!;
  const reference = renderFilm(rgb, w, h, film, filmRenderSettings(recipe, 36000 / w));
  let worst = 0;
  for (let i = 0; i < w * h; i++) {
    const linear = mulVec(REC2020_TO_SRGB, Array.from(reference.subarray(3 * i, 3 * i + 3)).map(srgbEotf) as Vec3);
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(pixels[4 * i + c] - 255 * srgbOetf(Math.min(1, Math.max(0, linear[c])))));
  }
  assert(worst < 1.5, 'Full engine versus film reference: ' + worst);
  const lane = Reflect.get(engine, 'L');
  const made = lane.filmPrintMade;
  const again = engine.readPixels(source, recipe, w, h, 3).slice();
  assert(pixels.every((v, i) => v === again[i]), 'Repeated render');
  assert(lane.filmPrintMade === made, 'Film print cache reused');
  engine.readPixels(source, { ...recipe, grain: 20 }, w, h, 3);
  assert(lane.filmPrintMade === made, 'Our grain reuses the grain-free film print');
  const moved = { ...recipe, exposure: 1 };
  const exposed = engine.readPixels(source, moved, w, h, 3).slice();
  assert(lane.filmPrintMade !== made, 'Exposure invalidates film processing');
  assert(exposed.some((v, i) => Math.abs(v - pixels[i]) > 5), 'Exposure changes film output');
  const fresh = new Engine(document.createElement('canvas'));
  await fresh.prepare(moved);
  const other = fresh.sourceFromHalf({ width: w, height: h, fullWidth: w, fullHeight: h, mode: InputMode.SceneLinear, white: null, data: half });
  const clean = fresh.readPixels(other, moved, w, h, 3).slice();
  assert(exposed.every((v, i) => Math.abs(v - clean[i]) <= 1), 'Cache invalidation matches a fresh engine');
  const zero = engine.readPixels(source, { ...recipe, lookAmount: 0 }, w, h, 3).slice();
  const plain = engine.readPixels(source, neutral, w, h, 3).slice();
  assert(zero.every((v, i) => v === plain[i]), 'Amount zero equals neutral');
  engine.render(source, recipe, { target: 'screen', width: w, height: h, seed: 3 });
  const exact = lane.filmPrintMade;
  engine.render(source, recipe, { target: 'screen', width: w, height: h, seed: 3, deferFilm: true });
  assert(lane.filmPrintMade === exact, 'Provisional resolution does not replace the exact film cache');
  engine.render(source, recipe, { target: 'screen', width: w, height: h, seed: 3 });
  assert(lane.filmPrintMade === exact, 'Final rendering reuses the exact film after provisional resolution');
  assert(exact.held, 'Screen render keeps a live spatial field');
  engine.render(source, moved, { target: 'screen', width: w, height: h, seed: 3, live: true });
  assert(engine.inexact && lane.filmPrintMade === exact, 'Drag holds spatial processing and schedules a settle');
  const live = new Uint8Array(w * h * 4);
  const gl = engine.gpu.gl;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, live);
  assert(live.some((v, i) => Math.abs(v - pixels[i]) > 5), 'Held film responds to current exposure');
  engine.render(source, moved, { target: 'screen', width: w, height: h, seed: 3 });
  assert(!engine.inexact && lane.filmPrintMade !== exact, 'Settle replaces the held field with exact processing');
  const settled = engine.readPixels(source, moved, w, h, 3).slice();
  assert(settled.every((v, i) => Math.abs(v - clean[i]) <= 1), 'Settle matches a fresh exact render');
  assert(engine.gpu.gl.getError() === engine.gpu.gl.NO_ERROR, 'Full engine GL error');
  // Fit/histogram and full preview alternate sources without changing the edit.
  engine.readPixels(source, recipe, w, h, 3);
  const originalPrint = lane.filmPrintMade;
  const secondSource = engine.sourceFromHalf({ width:w,height:h,fullWidth:w,fullHeight:h,mode:InputMode.SceneLinear,white:null,data:half });
  engine.readPixels(secondSource, recipe, w, h, 3);
  engine.readPixels(source, recipe, w, h, 3);
  assert(lane.filmPrintMade === originalPrint, 'Preview/histogram source switching discarded the film cache');
  fresh.dispose(); engine.dispose();
  document.body.dataset.result = 'PASS: ' + JSON.stringify({ worst8bit: worst, renderMs, repeat: true, cache: true, exposure: true, grain: true, amountZero: true, drag: true, settle: true });
} catch (error) { document.body.dataset.result = 'FAIL: ' + String(error) + '\n' + (error instanceof Error ? error.stack : ''); }
