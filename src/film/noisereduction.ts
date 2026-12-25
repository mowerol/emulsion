// Copyright (C) 2026 darktable developers.
// Scalar RAW strength blend from restore_raw_linear.c at
// 0c67b465033205c46735c5a194f2b23d55e68363; GLSL twin: noise.frag.glsl.
// SPDX-License-Identifier: GPL-3.0-or-later
export type NoiseModel = 'rawnind-linear-v1' | 'noisetamer-v1';
export interface NoiseReduction {
  enabled: boolean; amount: number; model: NoiseModel;
  /** Strand detail (engine/strands.ts), 0 to 2: 0 off, 1 faithful to the scene, 2 crisper. Absent is 0. */
  strands?: number;
}
/** The models strand detail is fitted for. */
export const STRAND_MODELS: readonly NoiseModel[] = ['noisetamer-v1'];
/** The AI denoisers offered, with whether they work on a sensor. */
export const NOISE_MODELS: { id: NoiseModel; label: string; bayerOnly: boolean }[] = [
  { id: 'rawnind-linear-v1', label: 'RawNIND', bayerOnly: false },
  { id: 'noisetamer-v1', label: 'NoiseTamer v1', bayerOnly: true },
];
export const noiseModelSupports = (model: NoiseModel, sensor: 'bayer' | 'xtrans' | 'other' | null | undefined) =>
  model === 'rawnind-linear-v1' || sensor === 'bayer';
/** Turning it on starts at full strength. Saved edits keep their own amount. */
export const NOISE_DEFAULTS: NoiseReduction = { enabled: false, amount: 100, model: 'rawnind-linear-v1' };
/** Strand detail when NoiseTamer is chosen and the edit has none yet: faithful to the scene. */
export const STRAND_DEFAULT = 1;
/** The camera NoiseTamer knows best, as LibRaw names it. */
export const isOm3 = (camera: { make: string; model: string } | null | undefined) =>
  !!camera && /om digital|om system|olympus/i.test(camera.make) && camera.model.trim().toUpperCase() === 'OM-3';
/** What turning AI noise reduction on starts with for this camera: NoiseTamer for the OM-3, RawNIND otherwise. */
export const noiseDefaultsFor = (camera: { make: string; model: string } | null | undefined): NoiseReduction =>
  isOm3(camera) ? { ...NOISE_DEFAULTS, model: 'noisetamer-v1', strands: STRAND_DEFAULT } : NOISE_DEFAULTS;
export function normalizeNoiseReduction(value: unknown): NoiseReduction | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<NoiseReduction>;
  // Development builds saved NoiseTamer's forerunners as emulsion-om3-*.
  const saved = String(v.model).startsWith('emulsion-om3-') ? 'noisetamer-v1' : v.model;
  const model = NOISE_MODELS.find(({ id }) => id === saved)?.id ?? NOISE_DEFAULTS.model;
  const out: NoiseReduction = { enabled: v.enabled === true, amount: typeof v.amount === 'number' && Number.isFinite(v.amount) ? Math.min(100, Math.max(0, v.amount)) : 50, model };
  if (typeof v.strands === 'number' && Number.isFinite(v.strands)) out.strands = Math.min(2, Math.max(0, v.strands));
  return out;
}
export const noiseEnabled = (recipe: { noiseReduction?: NoiseReduction | null } | null | undefined) => recipe?.noiseReduction?.enabled === true;
/** The model to decode with, or null when AI noise reduction is off. */
export const noiseModelOf = (recipe: { noiseReduction?: NoiseReduction | null } | null | undefined): NoiseModel | null =>
  recipe?.noiseReduction?.enabled ? recipe.noiseReduction.model : null;
const HOT_PIXELS = '+hot-pixels';
const RAW_CA = '+raw-ca';
/**
 * What a RAW is decoded with, as one string for `loadImage` and every decode cache key: the AI model
 * (or nothing), then `+hot-pixels` when hot pixel repair is on (src-tauri hotpixels.rs) and `+raw-ca`
 * when colour fringes are corrected on the sensor data (src-tauri native/cacorrect.cpp). null for a
 * plain decode.
 */
export const decodeOf = (recipe: { noiseReduction?: NoiseReduction | null; hotPixels?: boolean; rawCa?: boolean } | null | undefined): string | null =>
  `${noiseModelOf(recipe) ?? ''}${recipe?.hotPixels === true ? HOT_PIXELS : ''}${recipe?.rawCa === true ? RAW_CA : ''}` || null;
/** `decodeOf`'s string back into the AI model and the sensor data switches. */
export const decodeParts = (decode: string | null | undefined): { model: string | null; hotPixels: boolean; rawCa: boolean } => {
  let rest = decode ?? '';
  const take = (suffix: string) => {
    const has = rest.endsWith(suffix);
    if (has) rest = rest.slice(0, -suffix.length);
    return has;
  };
  const rawCa = take(RAW_CA), hotPixels = take(HOT_PIXELS);
  return { model: rest || null, hotPixels, rawCa };
};
/** The strand detail to apply (0 to 2): 0 when noise reduction is off or the model isn't fitted for it. */
export const noiseStrands = (recipe: { noiseReduction?: NoiseReduction | null } | null | undefined): number => {
  const n = recipe?.noiseReduction;
  return n?.enabled && STRAND_MODELS.includes(n.model) ? Math.min(2, Math.max(0, n.strands ?? 0)) : 0;
};
export const noiseBlend = (original: number, denoised: number, amount: number) => original * (1 - amount / 100) + denoised * amount / 100;

/**
 * denoise (profiled), darktable's wavelets mode (engine/denoiseprofile.ts). Stacks after the AI
 * pass when both are on. Strength is darktable's; Luma and Chroma are the flat Y0 and U0V0 force
 * curves (50 = upstream's default 0.5).
 */
export interface ProfiledDenoise {
  enabled: boolean; strength: number; luma: number; chroma: number;
  /** darktable's "preserve shadows" (0 to 1.8) and "bias correction"; absent = inferred from the profile. */
  shadows?: number; bias?: number;
}
export const PROFILED_DEFAULTS: ProfiledDenoise = { enabled: false, strength: 1, luma: 50, chroma: 50 };
/** denoiseprofile.c init_presets "wavelets: chroma only": strength 1.2, Y0 force 0, no VST shadows or bias. */
export const CHROMA_ONLY: ProfiledDenoise = { enabled: true, strength: 1.2, luma: 0, chroma: 50, shadows: 0, bias: 0 };
const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
/**
 * The recipe's value: an explicit setting, null (off), or 'auto', the photo kind's default: a RAW
 * starts with darktable's chroma-only preset (colour noise removed, as Lightroom and Capture One
 * start with colour noise reduction on); other images start with it off. Recipes saved before it
 * existed have no field and load as null, so they render as they did.
 */
export type ProfiledSetting = ProfiledDenoise | 'auto' | null;
export const RAW_PROFILED_DEFAULT = CHROMA_ONLY;
/** Both sliders at 0: what the panel shows for "off". */
export const PROFILED_OFF: ProfiledDenoise = { ...CHROMA_ONLY, enabled: false, chroma: 0 };

export function normalizeProfiledDenoise(value: unknown): ProfiledSetting {
  if (value === 'auto') return 'auto';
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<ProfiledDenoise>;
  const out: ProfiledDenoise = { enabled: v.enabled === true, strength: num(v.strength, 0, 4, 1), luma: num(v.luma, 0, 100, 50), chroma: num(v.chroma, 0, 100, 50) };
  if (typeof v.shadows === 'number' && Number.isFinite(v.shadows)) out.shadows = num(v.shadows, 0, 1.8, 0);
  if (typeof v.bias === 'number' && Number.isFinite(v.bias)) out.bias = num(v.bias, -1000, 100, 0);
  return out;
}

/** The settings that apply to this photo; null when off. A missing recipe is an unedited photo ('auto'). */
export function effectiveProfiled(recipe: { profiledDenoise?: ProfiledSetting } | null | undefined, raw: boolean): ProfiledDenoise | null {
  const d = recipe ? recipe.profiledDenoise : 'auto';
  if (d === 'auto') return raw ? RAW_PROFILED_DEFAULT : null;
  return d ?? null;
}

/** On, and doing something: strength above 0 and either force above 0. */
export const profiledEnabled = (d: ProfiledDenoise | null | undefined): d is ProfiledDenoise =>
  !!d && d.enabled && d.strength > 0 && (d.luma > 0 || d.chroma > 0);
