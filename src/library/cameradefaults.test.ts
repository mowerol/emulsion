// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../backend/api', () => ({
  writeSidecar: vi.fn(() => Promise.resolve()),
  scanFolder: vi.fn(),
  whitePoints: vi.fn(() => Promise.resolve([])),
  thumbnail: vi.fn(),
  loadImage: vi.fn(),
  isTauri: () => false,
  logToTerminal: () => {},
}));
vi.mock('../backend/ipc', () => ({ invoke: vi.fn(() => Promise.resolve()) }));

const { editRecipes, undo, useApp } = await import('./store');
const { savePreset } = await import('./presets');
const { defaultRecipe, uneditedRecipe, withSlider } = await import('../film/recipe');
const { NOISE_DEFAULTS } = await import('../film/noisereduction');
const { defaultNoiseRefused, defaultPresetFor, deletePresetAndDefaults, normalizeCameraDefaults, removeCameraDefault, setCameraDefault, setDefaultForAll, uneditedThumbRecipe, useCameraDefaults, usesOfDefault } = await import('./cameradefaults');
type Preset = import('../film/presets').Preset;

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const preset = (n: number, name: string, recipe: object, groups: Preset['groups']): Preset => ({ version: 1, id: id(n), name, groups, recipe: { ...defaultRecipe(), ...recipe } });
const punchy = preset(1, 'Punchy', { contrast: 20, exposure: 1 }, ['Tone']);
const soft = preset(2, 'Soft', { contrast: -15 }, ['Tone']);
const clean = preset(3, 'Clean', { noiseReduction: { ...NOISE_DEFAULTS, enabled: true } }, ['Detail']);
const OM3 = { key: 'om-3', name: 'OM System OM-3' };
const shot = (path: string, camera: string | null, raw = true, simulation: string | null = null) => ({ path, rel: path, name: path, size: 1, modified: 0, recipe: null, seed: 1, white: null, rating: 0, label: null, flag: null, raw, pair: null, capture: { camera, date: null, lens: null, simulation, read: 3 } });
const om3 = shot('a.orf', 'OM Digital Solutions OM-3'), fuji = shot('b.raf', 'Fujifilm X-T30 II', true, 'classic-chrome'), jpeg = shot('c.jpg', 'OM Digital Solutions OM-3', false);

beforeEach(async () => {
  useCameraDefaults.setState({ all: null, cameras: [] });
  for (const p of [punchy, soft, clean]) await savePreset(p);
  useApp.setState({ photos: [om3, fuji, jpeg], active: 0, selected: new Set(['a.orf']) });
});

it('starts an unedited RAW with its camera’s preset, whichever way the file names the camera', () => {
  setCameraDefault(OM3, punchy.id);
  // Only the groups the preset includes.
  expect(uneditedRecipe(om3)).toEqual({ ...defaultRecipe(), contrast: 20 });
  // LibRaw calls OM System's cameras Olympus.
  expect(uneditedRecipe(shot('d.orf', 'Olympus OM-3')).contrast).toBe(20);
  // Other cameras, and the same camera's JPEGs, are left alone.
  expect(uneditedRecipe(fuji).contrast).toBe(0);
  expect(uneditedRecipe(jpeg)).toMatchObject({ contrast: 0, stock: 'neutral' });
});

it('uses the default for all cameras unless a camera has its own', () => {
  setDefaultForAll(punchy.id);
  expect(uneditedRecipe(om3).contrast).toBe(20);
  // A camera not read (or not named by its file) follows it too.
  expect(uneditedRecipe(shot('x.dng', null)).contrast).toBe(20);
  setCameraDefault(OM3, soft.id);
  expect(uneditedRecipe(om3).contrast).toBe(-15);
  expect(uneditedRecipe(fuji).contrast).toBe(20);
  setCameraDefault(OM3, null);
  expect(uneditedRecipe(om3)).toEqual(defaultRecipe());
  removeCameraDefault(OM3.key);
  expect(uneditedRecipe(om3).contrast).toBe(20);
});

it('keeps a Fujifilm RAW’s film simulation unless the preset brings a look', () => {
  setDefaultForAll(punchy.id);
  expect(uneditedRecipe(fuji)).toMatchObject({ stock: 'emulsion-fuji-classic-chrome', contrast: 20 });
});

it('keeps the recipe’s identity until the default or the preset changes', async () => {
  setCameraDefault(OM3, punchy.id);
  const before = uneditedRecipe(om3);
  expect(uneditedRecipe({ ...om3 })).toBe(before);
  const version = useCameraDefaults.getState().version;
  await savePreset({ ...punchy, recipe: { ...punchy.recipe, contrast: 35 } });
  expect(useCameraDefaults.getState().version).toBeGreaterThan(version);
  expect(uneditedRecipe(om3).contrast).toBe(35);
});

it('starts the first edit from the preset, names it for what changed, and keeps it when the default changes', () => {
  setCameraDefault(OM3, punchy.id);
  editRecipes(['a.orf'], r => r);
  expect(useApp.getState().photos[0].recipe).toBeNull();
  editRecipes(['a.orf'], r => withSlider(r!, 'exposure', 0.5));
  expect(useApp.getState().photos[0].recipe).toMatchObject({ contrast: 20, exposure: 0.5 });
  expect(useApp.getState().history.undo).toBe('Exposure');
  setCameraDefault(OM3, soft.id);
  expect(useApp.getState().photos[0].recipe).toMatchObject({ contrast: 20 });
  undo();
  expect(useApp.getState().photos[0].recipe).toBeNull();
  expect(uneditedRecipe(useApp.getState().photos[0]).contrast).toBe(-15);
});

it('develops thumbnails with the preset but without AI Noise Reduction', () => {
  expect(uneditedThumbRecipe(om3)).toBeNull();
  setCameraDefault(OM3, punchy.id);
  expect(uneditedThumbRecipe(om3)).toBe(uneditedRecipe(om3));
  expect(uneditedThumbRecipe(jpeg)).toBeNull();
  setCameraDefault(OM3, clean.id);
  expect(uneditedRecipe(om3).noiseReduction?.enabled).toBe(true);
  expect(uneditedThumbRecipe(om3)?.noiseReduction).toBeNull();
  expect(uneditedThumbRecipe(om3)).toBe(uneditedThumbRecipe(om3));
});

it('leaves out a model a photo’s sensor can’t use, for that photo only', async () => {
  await savePreset({ ...clean, recipe: { ...clean.recipe, hotPixels: true, noiseReduction: { ...NOISE_DEFAULTS, enabled: true, model: 'noisetamer-v1' } } });
  setDefaultForAll(clean.id);
  const why = 'NoiseTamer denoises Bayer RAWs only. Choose RawNIND.';
  // Only that refusal, and only for unedited photos: a missing model or an edit's own choice still says so.
  expect(defaultNoiseRefused(fuji, 'Model missing')).toBe(false);
  expect(defaultNoiseRefused({ ...fuji, recipe: uneditedRecipe(fuji) }, why)).toBe(false);
  const version = useCameraDefaults.getState().version;
  expect(defaultNoiseRefused(fuji, Error(why))).toBe(true);
  expect(useCameraDefaults.getState().version).toBeGreaterThan(version);
  expect(uneditedRecipe(fuji)).toMatchObject({ noiseReduction: null, hotPixels: true });
  expect(uneditedRecipe(fuji)).toBe(uneditedRecipe(fuji));
  expect(uneditedRecipe(om3).noiseReduction?.model).toBe('noisetamer-v1');
  // Refused once: a second failure is a real one, and RawNIND works on every sensor.
  expect(defaultNoiseRefused(fuji, why)).toBe(false);
  await savePreset(clean);
  expect(uneditedRecipe(fuji).noiseReduction?.enabled).toBe(true);
  expect(uneditedThumbRecipe(om3)?.hotPixels).toBeUndefined();
});

it('drops the defaults that chose a deleted preset, and ignores a missing one', async () => {
  setDefaultForAll(punchy.id);
  setCameraDefault(OM3, punchy.id);
  expect(usesOfDefault(punchy.id)).toEqual(['all cameras', 'OM System OM-3']);
  await deletePresetAndDefaults(punchy.id);
  expect(useCameraDefaults.getState()).toMatchObject({ all: null, cameras: [] });
  expect(uneditedRecipe(om3)).toEqual(defaultRecipe());
  setDefaultForAll(id(9));
  expect(defaultPresetFor(om3)).toBeNull();
  expect(uneditedRecipe(om3)).toEqual(defaultRecipe());
});

it('reads saved settings, dropping what it can’t use', () => {
  expect(normalizeCameraDefaults(undefined)).toEqual({ all: null, cameras: [] });
  expect(normalizeCameraDefaults({ all: 3, cameras: [{ key: 'z 6', name: 'Nikon Z 6', preset: 'p' }, null, { key: 'x' }, { ...OM3, preset: 7 }, { key: 'z 6', name: 'Nikon Z 6', preset: 'q' }] }))
    .toEqual({ all: null, cameras: [{ key: 'z 6', name: 'Nikon Z 6', preset: 'q' }, { ...OM3, preset: null }] });
});

it('exports an unedited photo without the model its sensor refuses, and still fails for other reasons', async () => {
  const { loadImage: mocked } = await import('../backend/api');
  const loadImage = vi.mocked(mocked).mockImplementation(async (_path, _edge, decode) => {
    if (decode) throw Error('NoiseTamer denoises Bayer RAWs only. Choose RawNIND.');
    return { width: 2, height: 1, fullWidth: 2, fullHeight: 1 } as Awaited<ReturnType<typeof mocked>>;
  });
  const { decodeFor } = await import('./export');
  await savePreset({ ...clean, recipe: { ...clean.recipe, noiseReduction: { ...NOISE_DEFAULTS, enabled: true, model: 'noisetamer-v1' } } });
  setDefaultForAll(clean.id);
  await decodeFor({ ...fuji, path: 'export.raf' }, null, 4096);
  expect(loadImage.mock.calls.map(c => c[2])).toEqual(['noisetamer-v1', null]);
  loadImage.mockRejectedValueOnce(Error('Model missing'));
  await expect(decodeFor(om3, null, 4096)).rejects.toThrow('Model missing');
});
