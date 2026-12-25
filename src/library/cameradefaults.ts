// SPDX-License-Identifier: GPL-3.0-or-later
// Camera defaults: the preset a RAW starts with until it is edited, for every camera or for one
// (Lightroom's Raw Defaults). They are read live by `uneditedRecipe`, not written into photos: a
// photo stays unedited until it is changed, Reset photo returns to the default, and choosing
// another preset (or updating the one chosen) changes every unedited RAW it applies to. An edited
// photo has its whole recipe saved, so it never changes.
//
// JPEGs and other ordinary photos are left alone: their camera has already developed them.
import { create } from 'zustand';
import { applyPreset, type Preset } from '../film/presets';
import { NOISE_MODELS, noiseModelOf } from '../film/noisereduction';
import { setRawDefault, uneditedRecipe, type Recipe, type UneditedPhoto } from '../film/recipe';
import { getSetting, setSetting } from './appsettings';
import { photoCamera } from './cameras';
import { deletePreset, onPresetsChanged, presetEntries } from './presets';

/** One camera's own default. `preset` null is Emulsion's default, whatever every other camera has. */
export interface CameraDefault { key: string; name: string; preset: string | null }
export interface CameraDefaults {
  /** The preset id for every camera without its own, or null for Emulsion's default. */
  all: string | null;
  cameras: CameraDefault[];
}
const KEY = 'emulsion.cameraDefaults' as const;
const presetId = (v: unknown) => typeof v === 'string' && v ? v : null;
const byName = (a: CameraDefault, b: CameraDefault) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

export function normalizeCameraDefaults(v: unknown): CameraDefaults {
  const o = v && typeof v === 'object' ? v as Partial<CameraDefaults> : {};
  const cameras = new Map<string, CameraDefault>();
  for (const c of Array.isArray(o.cameras) ? o.cameras : []) {
    if (c && typeof c.key === 'string' && c.key && typeof c.name === 'string' && c.name) cameras.set(c.key, { key: c.key, name: c.name, preset: presetId(c.preset) });
  }
  return { all: presetId(o.all), cameras: [...cameras.values()].sort(byName) };
}

/** `version` counts changes to the defaults or to any preset: what an unedited RAW's recipe depends on. */
export const useCameraDefaults = create<CameraDefaults & { version: number }>(() => ({ ...normalizeCameraDefaults(getSetting(KEY)), version: 0 }));
/** Re-render when an unedited photo may develop differently. */
export const useCameraDefaultsVersion = () => useCameraDefaults(s => s.version);

// Recipes already worked out, so an unedited photo's recipe keeps its identity between renders.
let recipes = new Map<string, Recipe>();
const changed = (patch: Partial<CameraDefaults> = {}) => {
  recipes = new Map();
  useCameraDefaults.setState(s => ({ ...patch, version: s.version + 1 }));
};
function save(patch: Partial<CameraDefaults>) {
  changed(patch);
  const { all, cameras } = useCameraDefaults.getState();
  setSetting(KEY, { all, cameras });
}
onPresetsChanged(() => changed());

export const setDefaultForAll = (preset: string | null) => save({ all: preset });
export const setCameraDefault = (camera: { key: string; name: string }, preset: string | null) =>
  save({ cameras: [...useCameraDefaults.getState().cameras.filter(c => c.key !== camera.key), { key: camera.key, name: camera.name, preset }].sort(byName) });
/** The camera follows the default for all cameras again. */
export const removeCameraDefault = (key: string) => save({ cameras: useCameraDefaults.getState().cameras.filter(c => c.key !== key) });

/** The names of what starts with `preset`, for asking before it is deleted. */
export function usesOfDefault(preset: string, d: CameraDefaults = useCameraDefaults.getState()): string[] {
  return [...(d.all === preset ? ['all cameras'] : []), ...d.cameras.filter(c => c.preset === preset).map(c => c.name)];
}

/** Delete a preset, and the defaults that chose it. */
export async function deletePresetAndDefaults(id: string) {
  await deletePreset(id);
  const { all, cameras } = useCameraDefaults.getState();
  if (usesOfDefault(id).length) save({ all: all === id ? null : all, cameras: cameras.filter(c => c.preset !== id) });
}

/** The preset an unedited `photo` starts with, or null: not a RAW, none chosen, or it is missing. */
export function defaultPresetFor(photo: UneditedPhoto): Preset | null {
  if (!photo.raw) return null;
  const { all, cameras } = useCameraDefaults.getState();
  if (!all && !cameras.length) return null;
  const camera = photoCamera(photo), own = camera && cameras.find(c => c.key === camera.key);
  const id = own ? own.preset : all;
  return id ? presetEntries().find(p => p.id === id) ?? null : null;
}

setRawDefault((photo, builtin) => {
  const preset = defaultPresetFor(photo);
  if (!preset) return null;
  const key = `${preset.id}|${photo.capture?.simulation ?? ''}`;
  let recipe = recipes.get(key);
  if (!recipe) recipes.set(key, recipe = applyPreset(preset, builtin()));
  return photo.path && refused.has(photo.path) && bayerOnly(recipe) ? withoutNoise(recipe) : recipe;
});

// A default for all cameras can name a model made for Bayer sensors (NoiseTamer), and only decoding
// a RAW tells its sensor. Photos it was refused for go without AI Noise Reduction, instead of not opening.
const refused = new Set<string>();
const bayerOnly = (r: Recipe) => !!NOISE_MODELS.find(m => m.id === noiseModelOf(r))?.bayerOnly;
/** After a decode failed: whether that was a camera default's model refusing this photo's sensor
 * (src-tauri noise_cache.rs `bayer_shot`). If so `uneditedRecipe` now leaves it out: decode again. */
export function defaultNoiseRefused(photo: UneditedPhoto & { recipe: Recipe | null }, error: unknown): boolean {
  if (photo.recipe || !photo.path || !String(error).includes('Bayer RAWs only') || !defaultPresetFor(photo) || !bayerOnly(uneditedRecipe(photo))) return false;
  refused.add(photo.path);
  useCameraDefaults.setState(s => ({ version: s.version + 1 }));
  return true;
}

const quiet = new WeakMap<Recipe, Recipe>();
/** `r` without AI Noise Reduction, the same object each time. */
function withoutNoise(r: Recipe): Recipe {
  let out = quiet.get(r);
  if (!out) quiet.set(r, out = { ...r, noiseReduction: null });
  return out;
}
// Thumbnails go without AI Noise Reduction and hot pixel repair: neither can be seen at that size,
// and they would run on every photo scrolled past.
const small = new WeakMap<Recipe, Recipe>();
/** What an unedited photo's thumbnail is developed with; null shows the camera's own preview. */
export function uneditedThumbRecipe(photo: UneditedPhoto): Recipe | null {
  if (!defaultPresetFor(photo)) return null;
  const recipe = uneditedRecipe(photo);
  if (!recipe.noiseReduction?.enabled && !recipe.hotPixels) return recipe;
  let out = small.get(recipe);
  if (!out) small.set(recipe, out = { ...recipe, noiseReduction: null, hotPixels: undefined });
  return out;
}
