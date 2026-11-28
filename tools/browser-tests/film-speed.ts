// SPDX-License-Identifier: GPL-3.0-or-later
// Actual develop shader at preview size, with exact settle and live spatial reuse.
import { Engine, InputMode } from '../../src/engine/engine';
import { defaultRecipe } from '../../src/film/recipe';
import { withLook } from '../../src/film/looks';
import { setLooksBase } from '../../src/engine/lutstore';
try {
  setLooksBase('/looks/');
  const engine = new Engine(document.createElement('canvas')), w = 1500, h = 1000;
  const data = new Uint16Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([0x2800 + x % 4096, 0x2c00 + y % 2048, 0x2800 + (x + y) % 2048, 0x3c00], 4 * (y * w + x));
  const src = engine.sourceFromHalf({ width: w, height: h, fullWidth: 6000, fullHeight: 4000, mode: InputMode.SceneLinear, white: null, data });
  const base = withLook({ ...defaultRecipe('neutral'), captureSharpening: 0, sharpen: 0, grain: 0 }, 'film', 'gold200');
  await engine.prepare(base);
  const render = (exposure: number, live = false) => {
    const before = performance.now();
    engine.render(src, { ...base, exposure }, { target: 'screen', width: w, height: h, seed: 3, live });
    engine.gpu.gl.finish();
    return performance.now() - before;
  };
  const first = render(0), warm = render(0), cached = render(0), drags = [];
  for (let i = 1; i <= 12; i++) drags.push(render(i / 12, true));
  const held = engine.inexact, settle = render(1);
  if (!held || engine.inexact || engine.gpu.gl.getError() !== engine.gpu.gl.NO_ERROR) throw Error('Live/settle/GL state');
  const result = { first, warm, cached, drags, worstDrag: Math.max(...drags), meanDrag: drags.reduce((a, b) => a + b, 0) / drags.length, settle };
  if (result.worstDrag > 100) throw Error('Drag stalled: ' + JSON.stringify(result));
  engine.dispose();
  document.body.dataset.result = 'PASS: ' + JSON.stringify(result);
} catch (error) { document.body.dataset.result = 'FAIL: ' + String(error); }
