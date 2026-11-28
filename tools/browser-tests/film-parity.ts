// SPDX-License-Identifier: GPL-3.0-or-later
// Native WebKit numerical parity, using the same independent C fixtures as the CPU tests.
import { Gpu } from '../../src/engine/gpu';
import { FilmRenderGpu } from '../../src/engine/filmrendergpu';
import { filmTextureData, parseFilm } from '../../src/engine/film';
import { renderFilm, type FilmRenderSettings } from '../../src/engine/filmrender';
import { GLOW_FILTERS } from '../../src/engine/optics';
import { srgbOetf } from '../../src/engine/color';
import fixture from '../../src/engine/fixtures/film-parity.json';
const assert = (v: unknown, why: string) => { if (!v) throw Error(why); };
const f32 = async (file: string) => new Float32Array(await (await fetch('/src/engine/fixtures/' + file)).arrayBuffer());
try {
  const g = new Gpu(document.createElement('canvas')), gl = g.gl;
  assert(g.hdr && g.float32, 'Float32 GPU support');
  const renderer = new FilmRenderGpu(g);
  const input = await f32('film-parity.in.f32');
  const source = g.target(fixture.W, fixture.H, true, true), out = g.target(fixture.W, fixture.H, true, true);
  const rgba = new Float32Array(fixture.W * fixture.H * 4);
  for (let i = 0; i < input.length / 3; i++) rgba.set([...input.subarray(3 * i, 3 * i + 3), 1], 4 * i);
  g.scratch(); gl.bindTexture(gl.TEXTURE_2D, source.tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, source.w, source.h, gl.RGBA, gl.FLOAT, rgba);
  const report = [];
  for (const c of fixture.cases) {
    const dir = ['fujifilm_provia_100f', 'fujifilm_velvia_100', 'kodak_ektachrome_100', 'kodak_kodachrome_64', 'kodak_trix', 'kodak_vision3_200t', 'kodak_vision3_500t'].includes(c.film) ? 'v2/' : '';
    const film = parseFilm(await (await fetch(`/looks/film/${dir}${c.film}.film`)).arrayBuffer());
    const t = filmTextureData(film), tex = g.lutTexture(t.data, t.size, false, t.depth, true);
    const settings: FilmRenderSettings = { pixelUm: c.pixelUm, origin: [c.origin[0], c.origin[1]], softness: 1, softnessScale: 1, edges: 1, halation: c.optics ? 1 : 0, halationScale: 1, glow: c.optics ? 25 : 0, glowScale: 1, glowFilter: GLOW_FILTERS[c.family], scanScale: 1 };
    const reference = renderFilm(input, source.w, source.h, film, settings);
    const upstream = await f32(c.file);
    for (const _ of renderer.renderSteps(source.tex, source.w, source.h, film, tex, settings, out)) { void _; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    const pixels = new Float32Array(rgba.length);
    gl.readPixels(0, 0, source.w, source.h, gl.RGBA, gl.FLOAT, pixels);
    let worst = 0, upstreamWorst = 0, sum = 0;
    for (let i = 0; i < input.length; i++) {
      const got = pixels[4 * Math.floor(i / 3) + i % 3];
      assert(Number.isFinite(got), 'Finite film output');
      worst = Math.max(worst, Math.abs(got - reference[i]) * 255);
      const error = Math.abs(got - srgbOetf(Math.max(0, upstream[i]))) * 255;
      upstreamWorst = Math.max(upstreamWorst, error); sum += error;
    }
    report.push({ film: c.film, optics: c.optics, reference: worst, upstream: upstreamWorst, mean: sum / input.length });
    assert(worst < .1, 'GLSL/reference: ' + JSON.stringify(report.at(-1)));
    assert(upstreamWorst < 2.2 && sum / input.length < .3, 'Upstream: ' + JSON.stringify(report.at(-1)));
    assert(gl.getError() === gl.NO_ERROR, 'Film pass GL error');
    gl.deleteTexture(tex);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  renderer.dispose(); g.free(source); g.free(out);
  document.body.dataset.result = 'PASS: ' + JSON.stringify(report);
} catch (error) { document.body.dataset.result = 'FAIL: ' + String(error); }
