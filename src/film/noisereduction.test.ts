// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from 'vitest';
import { defaultRecipe, normalizeRecipe, resetSection } from './recipe';
import { CHROMA_ONLY, NOISE_DEFAULTS, NOISE_MODELS, decodeOf, decodeParts, effectiveProfiled, noiseBlend, noiseDefaultsFor, noiseEnabled, noiseModelSupports, normalizeNoiseReduction, profiledEnabled } from './noisereduction';
import { applyPreset } from './presets';

it('keeps old photos off and preserves noise reduction through sidecar and Detail presets', () => {
  const base = defaultRecipe();
  expect(noiseEnabled(normalizeRecipe({ ...base, noiseReduction: undefined }))).toBe(false);
  const recipe = { ...base, noiseReduction: { ...NOISE_DEFAULTS, enabled: true, amount: 37 } };
  const loaded = normalizeRecipe(JSON.parse(JSON.stringify(recipe)))!;
  expect(loaded.noiseReduction).toEqual(recipe.noiseReduction);
  expect(resetSection(loaded, 'noise').noiseReduction).toBeNull();
  expect(resetSection(loaded, 'detail').noiseReduction).toEqual(recipe.noiseReduction);
  expect(applyPreset({ version: 1, id: 'noise', name: 'Noise', groups: ['Detail'], recipe }, null).noiseReduction).toEqual(recipe.noiseReduction);
  expect(normalizeRecipe({ ...base, noiseReduction: { enabled: true, amount: 999 } })?.noiseReduction?.amount).toBe(100);
});

it('blends signed scene-linear RAW values with exact endpoints', () => {
  expect(noiseBlend(-0.2, 0.4, 0)).toBe(-0.2);
  expect(noiseBlend(-0.2, 0.4, 100)).toBe(0.4);
  expect(noiseBlend(-0.2, 0.4, 50)).toBeCloseTo(0.1);
});

it('starts new RAWs with colour noise reduction and leaves older edits as they were', () => {
  const fresh = defaultRecipe();
  expect(fresh.profiledDenoise).toBe('auto');
  // An unedited photo (no recipe) and a new recipe: RAWs get darktable's chroma-only preset.
  expect(effectiveProfiled(null, true)).toEqual(CHROMA_ONLY);
  expect(effectiveProfiled(fresh, true)).toEqual(CHROMA_ONLY);
  expect(effectiveProfiled(fresh, false)).toBeNull();
  // Saved and reloaded, it stays 'auto'.
  expect(normalizeRecipe(JSON.parse(JSON.stringify(fresh)))!.profiledDenoise).toBe('auto');
  // A sidecar from before it existed has no field: off, so it renders as it did.
  const old = JSON.parse(JSON.stringify(fresh));
  delete old.profiledDenoise;
  expect(effectiveProfiled(normalizeRecipe(old), true)).toBeNull();
  // An explicit setting wins; both forces at 0 does nothing.
  const set = { ...CHROMA_ONLY, luma: 30, chroma: 0 };
  expect(effectiveProfiled(normalizeRecipe({ ...fresh, profiledDenoise: set }), true)).toEqual(set);
  expect(profiledEnabled({ ...CHROMA_ONLY, chroma: 0 })).toBe(false);
  // Each section resets only its own controls.
  const edited = { ...fresh, sharpen: 40, profiledDenoise: set };
  expect(resetSection(edited, 'noise')).toEqual({ ...edited, profiledDenoise: 'auto' });
  expect(resetSection(edited, 'detail')).toEqual({ ...edited, sharpen: fresh.sharpen });
});

it('offers RawNIND and NoiseTamer, and opens edits saved with a model it does not know', () => {
  expect(NOISE_MODELS.map(({ id }) => id)).toEqual(['rawnind-linear-v1', 'noisetamer-v1']);
  expect(normalizeNoiseReduction({ enabled: true, amount: 80, model: 'noisetamer-v1' })?.model).toBe('noisetamer-v1');
  expect(normalizeNoiseReduction({ enabled: true, amount: 80, model: 'emulsion-om3-v1' })).toEqual({ enabled: true, amount: 80, model: 'noisetamer-v1' });
  expect(normalizeNoiseReduction({ enabled: true, amount: 80, model: 'something-else' })?.model).toBe('rawnind-linear-v1');
  expect(noiseModelSupports('noisetamer-v1', 'bayer')).toBe(true);
  expect(noiseModelSupports('noisetamer-v1', 'xtrans')).toBe(false);
  expect(noiseModelSupports('rawnind-linear-v1', 'xtrans')).toBe(true);
});

it('turning it on starts an OM-3 photo with NoiseTamer and strand detail 1, other cameras with RawNIND', () => {
  const om3 = noiseDefaultsFor({ make: 'OM Digital Solutions', model: 'OM-3' });
  expect(om3).toEqual({ enabled: false, amount: 100, model: 'noisetamer-v1', strands: 1 });
  expect(noiseDefaultsFor({ make: 'OLYMPUS', model: 'OM-3 ' }).model).toBe('noisetamer-v1');
  expect(noiseDefaultsFor({ make: 'OM Digital Solutions', model: 'OM-1' })).toEqual(NOISE_DEFAULTS);
  expect(noiseDefaultsFor({ make: 'FUJIFILM', model: 'X-T5' })).toEqual(NOISE_DEFAULTS);
  expect(noiseDefaultsFor(null)).toEqual(NOISE_DEFAULTS);
  expect(NOISE_DEFAULTS.enabled).toBe(false);
});

it('strand detail travels with noise reduction, only for the model it is fitted for', async () => {
  const { noiseStrands } = await import('./noisereduction');
  expect(normalizeNoiseReduction({ enabled: true, amount: 100, model: 'noisetamer-v1', strands: 1.5 })?.strands).toBe(1.5);
  expect(normalizeNoiseReduction({ enabled: true, amount: 100, model: 'noisetamer-v1', strands: 7 })?.strands).toBe(2);
  expect(normalizeNoiseReduction({ enabled: true, amount: 100, model: 'noisetamer-v1' })).not.toHaveProperty('strands');
  expect(noiseStrands({ noiseReduction: { enabled: true, amount: 100, model: 'noisetamer-v1', strands: 1 } })).toBe(1);
  expect(noiseStrands({ noiseReduction: { enabled: true, amount: 100, model: 'rawnind-linear-v1', strands: 1 } })).toBe(0);
  expect(noiseStrands({ noiseReduction: { enabled: false, amount: 100, model: 'noisetamer-v1', strands: 1 } })).toBe(0);
});

it('decodes with hot pixel repair alongside or without the AI model', () => {
  const r = defaultRecipe();
  const ai = { ...NOISE_DEFAULTS, enabled: true, model: 'noisetamer-v1' as const };
  expect(decodeOf(r)).toBeNull();
  expect(decodeOf({ ...r, noiseReduction: ai })).toBe('noisetamer-v1');
  expect(decodeOf({ ...r, hotPixels: true })).toBe('+hot-pixels');
  expect(decodeOf({ ...r, noiseReduction: ai, hotPixels: true })).toBe('noisetamer-v1+hot-pixels');
  // Off AI noise reduction is a plain decode, whatever its model.
  expect(decodeOf({ ...r, noiseReduction: { ...ai, enabled: false }, hotPixels: true })).toBe('+hot-pixels');
  expect(decodeOf({ ...r, rawCa: true })).toBe('+raw-ca');
  expect(decodeOf({ ...r, noiseReduction: ai, hotPixels: true, rawCa: true })).toBe('noisetamer-v1+hot-pixels+raw-ca');
  for (const d of [null, 'rawnind-linear-v1', '+hot-pixels', '+raw-ca', 'noisetamer-v1+hot-pixels', 'noisetamer-v1+raw-ca', '+hot-pixels+raw-ca', 'noisetamer-v1+hot-pixels+raw-ca']) {
    const { model, hotPixels, rawCa } = decodeParts(d);
    expect(`${model ?? ''}${hotPixels ? '+hot-pixels' : ''}${rawCa ? '+raw-ca' : ''}` || null).toBe(d);
  }
  expect(decodeParts('+hot-pixels')).toEqual({ model: null, hotPixels: true, rawCa: false });
});

it('keeps hot pixel repair through saving, and resets it with noise reduction', () => {
  const on = normalizeRecipe(JSON.parse(JSON.stringify({ ...defaultRecipe(), hotPixels: true })))!;
  expect(on.hotPixels).toBe(true);
  expect(normalizeRecipe({ ...defaultRecipe(), hotPixels: 'yes' })!.hotPixels).toBeUndefined();
  // Edits saved before it existed open without it.
  expect('hotPixels' in normalizeRecipe(defaultRecipe())!).toBe(false);
  expect(resetSection(on, 'noise').hotPixels).toBeUndefined();
});

it('keeps colour fringe correction through saving, and resets it with the lens corrections', () => {
  const on = normalizeRecipe(JSON.parse(JSON.stringify({ ...defaultRecipe(), rawCa: true })))!;
  expect(on.rawCa).toBe(true);
  expect('rawCa' in normalizeRecipe({ ...defaultRecipe(), rawCa: 1 })!).toBe(false);
  expect('rawCa' in normalizeRecipe(defaultRecipe())!).toBe(false);
  expect(resetSection(on, 'lens').rawCa).toBeUndefined();
  expect(resetSection(on, 'noise').rawCa).toBe(true);
});

