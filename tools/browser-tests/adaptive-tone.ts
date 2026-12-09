// SPDX-License-Identifier: GPL-3.0-or-later
// The real GPU path: neutrality, image adaptation, caching, saved edits/looks and output sizes.
import { Engine, InputMode, type Source } from '../../src/engine/engine';
import { defaultRecipe, normalizeRecipe, type Recipe } from '../../src/film/recipe';
import { normalizeSettings, recipeFromSettings, settingsFromRecipe } from '../../src/film/creative';
import { adaptiveToneTransform, adaptiveToneGain, adaptiveBlackLift, adaptiveBlackBrightness, adaptiveWhiteValue, type ToneAnalysis } from '../../src/engine/adaptivetone';
import { EXPOSURE_BOOST, eigf } from '../../src/engine/toneequalizer';
import { blackToeLift, toneForward, toneProfileRgb, SIGMOID_GREY } from '../../src/engine/tone';
import { blacksPrint } from '../../src/engine/blacks';
import { shadowFactors, shadowLevel, shadowLiftRgb, shadowMapSize } from '../../src/engine/shadowllf';
import { HIGHLIGHT_WIDE, localToneFactors } from '../../src/engine/highlightllf';
import { localToneRgb } from '../../src/engine/whitellf';
import { DEFAULT_FUJI_SIM, fujiLookSettings, fujiSimulations, withFujiLook, fujiOf } from '../../src/film/fujilooks';
import { FUJI_NEUTRAL } from '../../src/film/fujirecipe';
import { recipeLookFile } from '../../src/film/looks';
import { loadLut, setLooksBase } from '../../src/engine/lutstore';

const assert = (ok: unknown, why: string) => { if (!ok) throw Error(why); };
const half = (v: number) => {
  if (v === 0) return 0;
  const u = new Uint32Array(new Float32Array([v]).buffer)[0];
  return ((u >> 16) & 0x8000) | ((((u >> 23) & 0xff) - 112) << 10) | ((u >> 13) & 0x3ff);
};
const W = 256, H = 64;
const controls = { shadows: 70, highlights: -75, blacks: -20, whites: 25 };
async function main() {
  const engine = new Engine(document.createElement('canvas'));
  const sources: Source[] = [];
  const source = (scale = 1, shift = 0) => {
    const w = W * scale, h = H * scale, data = new Uint16Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const band = Math.floor(x / scale / 16);
      const v = 2 ** (-10 + band * 0.8 + shift);
      data.set([half(v), half(v), half(v), half(1)], (y * w + x) * 4);
    }
    const result = engine.sourceFromHalf({ width: w, height: h, fullWidth: W * 4, fullHeight: H * 4, mode: InputMode.SceneLinear, white: null, data });
    sources.push(result);
    return result;
  };
  // Blacks, Shadows, Highlights and Whites processing 2 (adaptive) are what this check covers; processing 3 of each is checked below.
  const base = { ...defaultRecipe('neutral'), captureSharpening: 0, sharpen: 0, toneVersions: { ...defaultRecipe('neutral').toneVersions, blacks: 2 as const, shadows: 2 as const, highlights: 2 as const, whites: 2 as const } };
  const a = source(), large = source(4);
  const read = (s: Source, r: Recipe, w = W, h = H) => engine.readPixels(s, r, w, h, 7);
  const same = (a: ArrayLike<number>, b: ArrayLike<number>, tolerance = 0) => Array.from(a).every((v, i) => Math.abs(v - b[i]) <= tolerance);
  const sample = (px: ArrayLike<number>, band: number, width = W) => px[4 * (Math.floor(H / 2) * width + band * 16 + 8)];
  try {
    const neutral = read(a, base);
    assert(same(neutral, read(a, { ...base, toneVersions: undefined })), 'Zero changed the legacy rendering');
    const lifted = read(a, { ...base, shadows: 100 });
    const lowered = read(a, { ...base, highlights: -100 });
    assert(sample(lifted, 1) > sample(neutral, 1) + 10, 'Shadows did not lift dark detail');
    assert(sample(lowered, 14) < sample(neutral, 14) - 15, 'Highlights did not recover the brightest tones');
    const r = { ...base, ...controls };
    const edited = read(a, r);
    const lane = () => (engine as any).L;
    const measured: ToneAnalysis = lane().adaptiveTone.made.analysis;
    const built = lane().adaptiveTone.analyses;
    const transform = adaptiveToneTransform(measured, controls);
    const atlas = (engine as any).chain(a.w, a.h).teqAtlas;
    const gl = engine.gpu.gl;
    const map = new Float32Array(atlas.w * atlas.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, atlas.fbo);
    gl.readPixels(0, 0, atlas.w, atlas.h, gl.RGBA, gl.FLOAT, map);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const meanAt = (u: number, channel: number) => {
      const x = u * atlas.w - 0.5, lo = Math.floor(x), t = x - lo;
      const at = (i: number) => map[(Math.floor(atlas.h / 2) * atlas.w + Math.min(atlas.w - 1, Math.max(0, i))) * 4 + channel];
      return at(lo) + (at(lo + 1) - at(lo)) * t;
    };
    for (let band = 0; band < 16; band++) {
      const y = 2 ** (-10 + band * 0.8);
      const brightness = y * Math.sqrt(3) * EXPOSURE_BOOST;
      const mean = meanAt((band * 16 + 8.5) / W, 0), meanSquare = meanAt((band * 16 + 8.5) / W, 1);
      const guide = eigf(brightness, mean, Math.max(meanSquare - mean * mean, 0));
      const scene = adaptiveBlackBrightness(brightness * adaptiveToneGain(guide, transform.curve), transform.black) / (Math.sqrt(3) * EXPOSURE_BOOST);
      const expected = Math.min(255, Math.round(adaptiveWhiteValue(toneForward(scene), transform.white) * 255));
      assert(Math.abs(sample(edited, band) - expected) <= 2, `GPU/reference mismatch in band ${band}: ${sample(edited, band)} vs ${expected}`);
    }
    // Blacks processing 3: RawTherapee's Exposure Black on the finished print, after positive Whites.
    for (const blacks of [-100, -50, 50, 100]) for (const whites of [0, 50]) {
      const rt = { ...base, toneVersions: { ...base.toneVersions, blacks: 3 as const }, whites, blacks };
      const rtTransform = adaptiveToneTransform(measured, { shadows: 0, highlights: 0, whites, blacks: 0 });
      const pixels = read(a, rt);
      for (let band = 0; band < 16; band++) {
        const v = adaptiveWhiteValue(toneForward(2 ** (-10 + band * 0.8)), rtTransform.white);
        const expected = Math.min(255, Math.round(blacksPrint([v, v, v], blacks)[0] * 255));
        assert(Math.abs(sample(pixels, band) - expected) <= 2, `RawTherapee Blacks ${blacks}, Whites ${whites}: GPU/reference mismatch in band ${band}: ${sample(pixels, band)} vs ${expected}`);
      }
    }
    for (const blacks of [-100, -50, 50, 100, 200]) for (const whites of [0, 50]) {
      const blackControls = { shadows: 0, highlights: 0, whites, blacks };
      const blackTransform = adaptiveToneTransform(measured, blackControls);
      const pixels = read(a, { ...base, ...blackControls });
      for (let band = 0; band < 16; band++) {
        const scale = Math.sqrt(3) * EXPOSURE_BOOST;
        const scene = adaptiveBlackBrightness(2 ** (-10 + band * 0.8) * scale, blackTransform.black) / scale;
        const print = blackToeLift(toneForward(scene), adaptiveBlackLift(blacks));
        const expected = Math.min(255, Math.round(adaptiveWhiteValue(print, blackTransform.white) * 255));
        assert(Math.abs(sample(pixels, band) - expected) <= 2, `Blacks ${blacks}: GPU/reference mismatch in band ${band}`);
      }
      if (blacks > 0 && whites === 0) {
        const legacyLift = read(a, { ...base, blacks, toneVersions: { ...base.toneVersions, blacks: undefined } });
        assert(!same(pixels, legacyLift), 'Adaptive lift must be narrower than the legacy full sigmoid');
        for (let band = 0; band < 16; band++) {
          const scene = 2 ** (-10 + band * 0.8);
          const expected = Math.round(toneProfileRgb([scene, scene, scene], 0, blacks)[0] * 255);
          assert(Math.abs(sample(legacyLift, band) - expected) <= 2, 'Legacy positive Blacks changed');
        }
        const exported = await engine.readPixels16Async(a, { ...base, ...blackControls }, W, H, 7);
        for (let i = 0; i < exported.length; i++) assert(Math.abs(exported[i] / 257 - pixels[Math.floor(i / 3) * 4 + i % 3]) <= 2, 'Positive Blacks: 16-bit export differs from preview');
      }
    }
    for (let i = 0; i < 12; i++) read(a, { ...r, shadows: 8 * i, highlights: -i * 7 });
    assert(lane().adaptiveTone.analyses === built, 'A tone slider drag repeated image analysis');
    // Shadows processing 3: the lift against shadowllf.ts with the base's guide below the atlas's tiles
    // (the map itself is checked against the reference by the probe's ?teq), part strength, the
    // tones above grey left alone, export and zoom agreement, sidecar and look round trips.
    const s3 = { ...base, toneVersions: { ...base.toneVersions, shadows: 3 as const } };
    const guideRead = () => {
    const at3 = (engine as any).chain(a.w, a.h).teqAtlas;
      const [mw, mh] = shadowMapSize(a.w, a.h);
      const gmap = new Float32Array(at3.w * at3.h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, at3.fbo);
      gl.readPixels(0, 0, at3.w, at3.h, gl.RGBA, gl.FLOAT, gmap);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const guideAt = (u: number) => {
        const x = u * mw - 0.5, lo = Math.floor(x), t = x - lo, row = at3.h - mh + Math.floor(mh / 2);
        const at = (i: number, c: number) => gmap[(row * at3.w + Math.min(mw - 1, Math.max(0, i))) * 4 + c];
        return [0, 1].map((c) => at(lo, c) + (at(lo + 1, c) - at(lo, c)) * t);
      };
      return guideAt;
    };
    for (const shadows of [100, 40]) {
      const pixels = read(a, { ...s3, shadows });
      const guideAt = guideRead();
      for (let band = 0; band < 16; band++) {
        const y = 2 ** (-10 + band * 0.8), u = (band * 16 + 8.5) / W;
        const [ga, gb] = guideAt(u), q = shadowLevel([y, y, y]);
        const [o] = shadowLiftRgb([y, y, y], ga * q + gb, shadowFactors(shadows));
        const expected = Math.min(255, Math.round(toneForward(o) * 255));
        assert(Math.abs(sample(pixels, band) - expected) <= 2, `Shadows 3 at ${shadows}: GPU/reference mismatch in band ${band}: ${sample(pixels, band)} vs ${expected}`);
      }
    }
    const s3lifted = read(a, { ...s3, shadows: 100 });
    assert(sample(s3lifted, 3) > sample(neutral, 3) + 10, 'Shadows 3 did not lift dark tones');
    assert(Math.abs(sample(s3lifted, 15) - sample(neutral, 15)) <= 1, 'Shadows 3 moved the brightest tones');
    const s3r = { ...s3, ...controls };
    const s3edited = read(a, s3r);
    const s3export = read(large, s3r);
    for (let band = 0; band < 16; band++) assert(Math.abs(sample(s3export, band) - sample(s3edited, band)) <= 2, `Shadows 3: preview/export drift in band ${band}`);
    const s3view = { x: 0.1, y: 0.25, w: 0.2, h: 0.5 };
    const s3zoomRef = engine.readPixels(large, s3r, 128, 64, 7, false, s3view);
    const s3zoom = engine.readPixels(large, s3r, 128, 64, 7, false, s3view, undefined, a);
    assert(same(s3zoomRef, s3zoom, 2), 'Zoom changed Shadows 3');
    assert(same(s3edited, read(a, normalizeRecipe(JSON.parse(JSON.stringify(s3r)))!)), 'Sidecar round-trip changed Shadows 3');
    const s3look = normalizeSettings(JSON.parse(JSON.stringify(settingsFromRecipe({ ...s3, shadows: 75 }, null))))!;
    assert(same(read(a, { ...s3, shadows: 75 }), read(a, recipeFromSettings(s3, s3look))), 'Saving Shadows 3 as a look changed pixels');
    // Highlights processing 3: the pull against highlightllf.ts (the photo's analysis, the same guide),
    // alone and with Shadows 3, the tones below grey left alone, export, zoom and sidecar agreement.
    const h3 = { ...base, toneVersions: { ...base.toneVersions, shadows: 3 as const, highlights: 3 as const } };
    for (const [shadows, highlights] of [[0, -100], [0, -40], [60, -100]]) {
      const pixels = read(a, { ...h3, shadows, highlights });
      const analysis: ToneAnalysis = lane().adaptiveTone.made.analysis;
      const guideAt = guideRead();
      for (let band = 0; band < 16; band++) {
        const y = 2 ** (-10 + band * 0.8), u = (band * 16 + 8.5) / W;
        const [ga, gb] = guideAt(u), q = shadowLevel([y, y, y]);
        const [o] = shadowLiftRgb([y, y, y], ga * q + gb, localToneFactors(shadows, highlights, analysis));
        const expected = Math.min(255, Math.round(toneForward(o) * 255));
        assert(Math.abs(sample(pixels, band) - expected) <= 2, `Highlights 3 at ${highlights} (Shadows ${shadows}): GPU/reference mismatch in band ${band}: ${sample(pixels, band)} vs ${expected}`);
      }
    }
    // This wedge spans 12 stops, so it also gets the full photo-wide pull (checked exactly above);
    // without it, the tones below grey stay where they are.
    const widePull = HIGHLIGHT_WIDE.pull;
    HIGHLIGHT_WIDE.pull = 0;
    const h3pulled = read(a, { ...h3, highlights: -100 });
    HIGHLIGHT_WIDE.pull = widePull;
    assert(sample(h3pulled, 14) < sample(neutral, 14) - 5, 'Highlights 3 did not recover the brightest tones');
    assert(Math.abs(sample(h3pulled, 4) - sample(neutral, 4)) <= 1, 'Highlights 3 moved the shadows');
    assert(sample(read(a, { ...h3, highlights: -100 }), 4) < sample(neutral, 4), 'The photo-wide pull did not reach a high-range photo');
    const h3r = { ...h3, shadows: 50, highlights: -80, whites: 25 };
    // The base is made on a map up to 768 px long (shadowllf.ts): a preview of 768 px or more and its
    // export share the map's size, as every real photo's do. The 256 px test source has a smaller map,
    // which shows Highlights' steeper bright bands by up to 3 levels, so the drift check uses 768 px.
    const h3edited = read(source(3), h3r);
    const h3export = read(large, h3r);
    for (let band = 0; band < 16; band++) assert(Math.abs(sample(h3export, band) - sample(h3edited, band)) <= 2, `Highlights 3: preview/export drift in band ${band}: ${sample(h3export, band)} vs ${sample(h3edited, band)}; all ${Array.from({ length: 16 }, (_, b) => sample(h3export, b) - sample(h3edited, b)).join(" ")}`);
    const h3zoomRef = engine.readPixels(large, h3r, 128, 64, 7, false, s3view);
    const h3zoom = engine.readPixels(large, h3r, 128, 64, 7, false, s3view, undefined, a);
    assert(same(h3zoomRef, h3zoom, 2), 'Zoom changed Highlights 3');
    assert(same(read(a, h3r), read(a, normalizeRecipe(JSON.parse(JSON.stringify(h3r)))!)), 'Sidecar round-trip changed Highlights 3');
    const h3built = lane().adaptiveTone.analyses;
    for (let i = 0; i < 8; i++) read(a, { ...h3r, highlights: -i * 12 });
    assert(lane().adaptiveTone.analyses === h3built, 'A Highlights 3 drag repeated image analysis');
    // Whites processing 3: both signs against whitellf.ts (the photo's analysis, the same guide), alone,
    // after Highlights and with Shadows; the tones below grey left alone; the slider linear; export,
    // zoom and sidecar agreement; a drag reuses the analysis.
    const w3 = { ...base, toneVersions: { ...base.toneVersions, shadows: 3 as const, highlights: 3 as const, whites: 3 as const } };
    for (const [shadows, highlights, whites] of [[0, 0, 100], [0, 0, -100], [0, 0, 45], [0, -60, 70], [50, -40, -80]]) {
      const pixels = read(a, { ...w3, shadows, highlights, whites });
      const analysis: ToneAnalysis = lane().adaptiveTone.made.analysis;
      const guideAt = guideRead();
      for (let band = 0; band < 16; band++) {
        const y = 2 ** (-10 + band * 0.8), u = (band * 16 + 8.5) / W;
        const [ga, gb] = guideAt(u), q = shadowLevel([y, y, y]);
        const [o] = localToneRgb([y, y, y], ga * q + gb, localToneFactors(shadows, highlights, analysis, whites), whites);
        const expected = Math.min(255, Math.round(toneForward(o) * 255));
        assert(Math.abs(sample(pixels, band) - expected) <= 2, `Whites 3 at ${whites} (Shadows ${shadows}, Highlights ${highlights}): GPU/reference mismatch in band ${band}: ${sample(pixels, band)} vs ${expected}`);
      }
    }
    const w3up = read(a, { ...w3, whites: 100 }), w3down = read(a, { ...w3, whites: -100 });
    const w3half = read(a, { ...w3, whites: 50 }), w3halfDown = read(a, { ...w3, whites: -50 });
    assert(sample(w3up, 13) > sample(neutral, 13) + 5, 'Whites 3 did not raise the top');
    assert(sample(w3down, 14) < sample(neutral, 14) - 5, 'Whites 3 did not lower the top');
    for (const px of [w3up, w3down]) assert(Math.abs(sample(px, 6) - sample(neutral, 6)) <= 1, 'Whites 3 moved the shadows');
    for (const [half, full, band] of [[w3half, w3up, 13], [w3halfDown, w3down, 14]] as const) {
      const share = (sample(half, band) - sample(neutral, band)) / (sample(full, band) - sample(neutral, band));
      assert(share > 0.35 && share < 0.65, `Whites 3: 50 did ${Math.round(share * 100)}% of 100`);
    }
    const w3r = { ...w3, shadows: 40, highlights: -50, whites: 60 };
    const w3edited = read(source(3), w3r);
    const w3export = read(large, w3r);
    for (let band = 0; band < 16; band++) assert(Math.abs(sample(w3export, band) - sample(w3edited, band)) <= 2, `Whites 3: preview/export drift in band ${band}: ${sample(w3export, band)} vs ${sample(w3edited, band)}`);
    const w3zoomRef = engine.readPixels(large, w3r, 128, 64, 7, false, s3view);
    const w3zoom = engine.readPixels(large, w3r, 128, 64, 7, false, s3view, undefined, a);
    assert(same(w3zoomRef, w3zoom, 2), 'Zoom changed Whites 3');
    assert(same(read(a, w3r), read(a, normalizeRecipe(JSON.parse(JSON.stringify(w3r)))!)), 'Sidecar round-trip changed Whites 3');
    // A saved processing 2 Whites edit still renders through processing 2 (checked exactly above).
    assert(!same(read(a, { ...w3, whites: 60 }), read(a, { ...w3, whites: 60, toneVersions: { ...w3.toneVersions, whites: 2 as const } }), 2), 'Whites 2 and 3 rendered alike');
    const w3built = lane().adaptiveTone.analyses;
    for (let i = 0; i < 8; i++) read(a, { ...w3r, whites: 100 - i * 25 });
    assert(lane().adaptiveTone.analyses === w3built, 'A Whites 3 drag repeated image analysis');
    const saved = normalizeRecipe(JSON.parse(JSON.stringify(r)))!;
    assert(same(edited, read(a, saved)), 'Sidecar round-trip changed adaptive pixels');
    const shadowRecipe = { ...base, shadows: 75 };
    const settings = normalizeSettings(JSON.parse(JSON.stringify(settingsFromRecipe(shadowRecipe, null))))!;
    assert(same(read(a, shadowRecipe), read(a, recipeFromSettings(base, settings))), 'Saving adaptive Shadows as a look changed pixels');
    const exportPixels = read(large, r);
    for (let band = 0; band < 16; band++) assert(Math.abs(sample(exportPixels, band) - sample(edited, band)) <= 2, `Preview/export drift in band ${band}`);
    const view = { x: 0.25, y: 0.25, w: 0.2, h: 0.5 };
    assert((engine as any).regionPlan(large, r, { target: 'screen', view }), 'Zoom check fell back to the whole source');
    const zoomReference = engine.readPixels(large, r, 128, 64, 7, false, view);
    const zoomed = engine.readPixels(large, r, 128, 64, 7, false, view, undefined, a);
    assert(same(zoomReference, zoomed, 2), `Zoom changed adaptive processing: max delta ${Math.max(...zoomReference.map((v, i) => Math.abs(v - zoomed[i])))}`);
    const sixteen = await engine.readPixels16Async(a, r, W, H, 7);
    for (let i = 0; i < sixteen.length; i++) assert(Math.abs(sixteen[i] / 257 - edited[Math.floor(i / 3) * 4 + i % 3]) <= 2, '16-bit export differs from preview');
    const darker = source(1, -1);
    read(darker, r);
    const other: ToneAnalysis = lane().adaptiveTone.made.analysis;
    assert(measured.some((v, i) => Math.abs(v - other[i]) > 0.8), 'Analysis did not adapt to a darker photo');
    const grey = source(1, Math.log2(SIGMOID_GREY) + 10);
    assert(Math.abs(sample(read(grey, { ...base, blacks: 100 }), 0) - sample(read(grey, base), 0)) <= 1, 'Positive Blacks moved middle grey');
    const legacy = { ...r, toneVersions: undefined };
    assert(same(read(a, legacy), read(a, normalizeRecipe(JSON.parse(JSON.stringify(legacy)))!)), 'Legacy processing changed after sidecar reload');
    const extended = { ...legacy, shadows: 400 };
    assert(same(read(a, extended), read(a, normalizeRecipe(JSON.parse(JSON.stringify(extended)))!)), 'Normalizing old +400 changed legacy rendering');
    // Fuji's camera Highlight/Shadow controls remain in the baked recipe transform. The photo's
    // adaptive HDR controls adjust its input, retaining WB shifts and the camera controls exactly.
    setLooksBase('/looks/');
    const negative = fujiSimulations().find(s => String(s.id) === 'emulsion-fuji-classic-negative')!.id;
    for (const sim of [DEFAULT_FUJI_SIM, negative]) {
      const cameraRecipe = { ...FUJI_NEUTRAL, highlight: -1, shadow: 2, wbShift: [2, -3] as [number, number] };
      const fuji = withFujiLook(base, `tone-${sim}`, 'Tone test', fujiLookSettings(sim, cameraRecipe)!);
      const file = recipeLookFile(fuji)!;
      assert(await loadLut(file), `Could not load ${sim}'s baked recipe LUT`);
      const originalRecipe = JSON.stringify(fujiOf(fuji.lookSnapshot!.settings));
      const plain = read(a, fuji);
      assert(same(plain, read(a, { ...fuji, toneVersions: undefined })), `${sim}: zero HDR changed the recipe`);
      const adjusted = { ...fuji, ...controls };
      const result = read(a, adjusted);
      assert(recipeLookFile(adjusted) === file, `${sim}: HDR changed the baked camera recipe`);
      assert(JSON.stringify(fujiOf(adjusted.lookSnapshot!.settings)) === originalRecipe, `${sim}: HDR mutated the Fuji recipe settings`);
      assert(!same(result, plain, 3), `${sim}: adaptive controls did nothing`);
      const restored = normalizeRecipe(JSON.parse(JSON.stringify(adjusted)))!;
      // Normalization can canonicalize curve field order in the generated LUT key. As the
      // real view does, wait for the reopened recipe's LUT before comparing its pixels.
      assert(await loadLut(recipeLookFile(restored)!), `${sim}: reopened LUT did not load`);
      const restoredPixels = read(a, restored);
      assert(same(result, restoredPixels), `${sim}: saved adaptive edits changed the recipe`);
    }
    assert(engine.gpu.gl.getError() === engine.gpu.gl.NO_ERROR, 'WebGL error');
    const grid = document.createElement('div'); grid.style.cssText = 'display:grid;gap:12px;padding:20px;width:768px';
    for (const [label, px] of [['Neutral', neutral], ['Adaptive: Shadows +70, Highlights −75, Blacks −20, Whites +25', edited]] as const) {
      const title = document.createElement('div'); title.textContent = label;
      const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; canvas.style.cssText = 'width:768px;height:192px;image-rendering:pixelated';
      canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px), W, H), 0, 0);
      grid.append(title, canvas);
    }
    document.getElementById('root')!.append(grid);
    document.body.dataset.result = 'PASS: neutral zero, adaptive GPU/reference, Shadows 3, Highlights 3 and Whites 3 GPU/reference and round trips, stronger shadows/highlights, cached analysis, saved legacy/new edits and looks, normalized legacy +400, zoom and 8/16-bit export agreement, Classic Chrome/Classic Negative Fuji recipes with WB shift and camera Highlight/Shadow';
  } finally { sources.forEach(s => engine.release(s)); engine.dispose(); }
}
main().catch(e => document.body.dataset.result = `FAIL: ${String(e)}`);
