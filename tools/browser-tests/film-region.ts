// SPDX-License-Identifier: GPL-3.0-or-later
// Actual regional develop path versus whole-image processing, at a pitch using wide blurs.
import { Engine, InputMode } from '../../src/engine/engine';
import { defaultRecipe } from '../../src/film/recipe';
import { withLook } from '../../src/film/looks';
import { setLooksBase } from '../../src/engine/lutstore';
try {
  setLooksBase('/looks/');
  const report = [];
  for (const [w, h] of [[1536, 1024], [5220, 512]]) {
    const engine = new Engine(document.createElement('canvas'));
    const data = new Uint16Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([0x2800 + x % 4096, 0x2c00 + y % 2048, 0x2800 + (x + y) % 2048, 0x3c00], 4 * (y * w + x));
    const src = engine.sourceFromHalf({ width: w, height: h, fullWidth: w, fullHeight: h, mode: InputMode.SceneLinear, white: null, data });
    const base = withLook({ ...defaultRecipe('neutral'), captureSharpening: 0, sharpen: 0, grain: 0 }, 'film', 'gold200');
    await engine.prepare(base);
    for (const order of ['darktable', 'log'] as const) for (const detail of [false, true]) for (const origin of [[.4, .4], [.87, .87]]) {
      engine.detailOrder = order;
      const recipe = detail ? { ...base, texture: 20, clarity: 20, sharpen: 20 } : base;
      const view = { x: origin[0], y: origin[1], w: .13, h: .13 };
      const plan = Reflect.get(engine, 'regionPlan').call(engine, src, recipe, { target: 'screen', view });
      if (!plan) throw Error('Region was not admitted');
      const whole = engine.readPixels(src, recipe, 307, 205, 0, false, view).slice();
      const region = engine.readPixels(src, recipe, 307, 205, 0, false, view, undefined, src).slice();
      let worst = 0, sum = 0;
      for (let i = 0; i < whole.length; i++) { const d = Math.abs(whole[i] - region[i]); worst = Math.max(worst, d); sum += d; }
      report.push({ w, h, order, detail, origin, worst, mean: sum / whole.length });
      if (worst > 1) throw Error('Region mismatch: ' + JSON.stringify(report));
      if (engine.gpu.gl.getError() !== engine.gpu.gl.NO_ERROR) throw Error('Region GL error');
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    engine.dispose();
  }
  document.body.dataset.result = 'PASS: ' + JSON.stringify(report);
} catch (error) { document.body.dataset.result = 'FAIL: ' + String(error); }
