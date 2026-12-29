import { normalizeNoiseReduction, normalizeProfiledDenoise } from './noisereduction';
// SPDX-License-Identifier: GPL-3.0-or-later
// A recipe is everything Emulsion knows about how one frame is developed.
// It is what gets saved to the photo's sidecar.

import { normalizeSettings, type ProfileSettings } from './creative';
import { captureLook } from './looks';
import { normalizeLens, type LensAdjust } from '../engine/lenscorrection';
import { normalizePerspective, type Perspective } from '../engine/perspective';
import { normalizeGrading, type ColourGrading } from './grading';
import { STOCK, isStockId, type StockId } from './stocks';
import { isScannerId, type ScannerId } from './scanners';
import { normalizeCurve, type ToneCurve } from './curve';
import { clampWhiteBalance, type WhiteBalance } from '../engine/whitebalance';
import { normalizeCrop, type Crop } from './crop';
import { normalizeMasks, type Mask } from './masks';
import { normalizeRetouch, normalizeRetouchScales, type RetouchScales, type RetouchSpot } from './retouch';
import { ISO_MAX, ISO_MIN } from '../engine/grain';
import { SOFTNESS_DEFAULT } from '../engine/filmgrain';
import { MAX_SHADOWS_LIFT } from '../engine/colorbalance';
import { maskingFollowingRadius } from '../engine/usm';
import { isGlowFilter, type GlowFilter } from '../engine/optics';
import { BLACK_LIFT_MAX } from '../engine/tone';
import { CURRENT_TONE, TONE_KEYS, copyToneVersions, normalizeToneVersions, type ToneVersions } from '../engine/adaptivetone';
import { DEFAULT_PACK, PACK, isPackId, resolveUserLook, simulationLook, withLook, type PackId } from './looks';

export const RECIPE_VERSION = 1;

export type Push = -1 | 0 | 1 | 2;
/** Standard: darktable's grain (engine/grain.ts); Film: the Boolean film grain model (engine/filmgrain.ts). */
export type GrainType = 'classic' | 'film';
/** Whether a slider applies to the recipe's grain type (the grain group's are per type). */
export const sliderApplies = (d: { grainType?: GrainType }, r: Pick<Recipe, 'grainType'> | null | undefined) => !d.grainType || d.grainType === grainTypeOf(r);
export const grainTypeOf = (r: Pick<Recipe, 'grainType'> | null | undefined): GrainType => (r?.grainType === 'film' ? 'film' : 'classic');
/** The diffusion filter Glow uses: Black Pro-Mist when the recipe names none. */
export const glowFilterOf = (r: Pick<Recipe, 'glowFilter'> | null | undefined): GlowFilter => r?.glowFilter ?? 'black-pro-mist';
export type LookBlend = 'normal' | 'color';

export interface Recipe {
  noiseReduction: import('./noisereduction').NoiseReduction | null;
  /** denoise (profiled): a setting, null (off) or 'auto' (the photo kind's default; see noisereduction.ts). */
  profiledDenoise?: import('./noisereduction').ProfiledSetting;
  /** Hot pixel repair on a RAW's sensor data before demosaicing (src-tauri hotpixels.rs). Absent is off. */
  hotPixels?: boolean;
  /** Colour fringes (lateral chromatic aberration) corrected on a Bayer RAW's sensor data before
   * demosaicing, measured from the photo itself (src-tauri native/cacorrect.cpp). Absent is off. */
  rawCa?: boolean;
  v: typeof RECIPE_VERSION;
  /** Processing follows each HDR control independently, including partial copies and presets. */
  toneVersions?: ToneVersions;
  lookSnapshot?: { id: string; name: string; revision: number; kind?: 'lut' | 'look'; settings: ProfileSettings };
  /** A creative look is optional; the camera's standard matrix is always the base. */
  lookEnabled: boolean;
  stock: StockId;
  /** The look pack whose LUT renders the stock (Emulsion's own rendering where it has none). */
  pack: PackId;
  /** How much of the pack's LUT to apply, 0 to 100: a blend with Neutral (as Lightroom profiles' Amount). */
  lookAmount: number;
  /**
   * How the look's LUT combines with the photo: 'normal' takes all of it; 'color' takes only its hue
   * and saturation and keeps the photo's lightness (darktable's color blend mode), so the tone
   * controls keep the highlights. A custom look keeps its own (in its settings).
   */
  lookBlend: LookBlend;
  /** Absent retains the original RGB spatial rendering; 2 uses film-layer processing. */
  filmVersion?: 2;
  /**
   * Spectral Film's scanner sharpening: on a film stock, darktable spektrafilm's scanner unsharp mask
   * (0.7 px, 0.7) on the scan (engine/scanusm.ts). Choosing a stock turns it on, as darktable has it
   * on by default; absent (saved edits from before it) is off, so they keep their rendering.
   */
  scanSharpening?: boolean;
  push: Push;
  scanner: ScannerId;
  /** True follows the captured look finish; absent in legacy photos means an explicit scanner choice. */
  scannerFromLook?: boolean;
  exposure: number;
  contrast: number;
  /** Softer/harder output tone curve, independent of grain. */
  toneCharacter: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  texture: number;
  clarity: number;
  /** Darktable's haze removal strength and maximum removal distance. */
  dehaze: number;
  dehazeDistance: number;
  /** RawTherapee's capture sharpening (RAWs only): 0 to 100, the deconvolution's iterations. */
  captureSharpening: number;
  /** RawTherapee's unsharp mask: amount 0 to 100 (its amount / 10), radius in pixels, masking 0 to 100. */
  sharpen: number;
  sharpenRadius: number;
  sharpenMasking: number;
  /** Masking's model (engine/usm.ts): absent on edits saved before 2 keeps RawTherapee's contrast mask; from 3, Masking follows Radius. */
  sharpenVersion?: 2 | 3;
  vibrance: number;
  saturation: number;
  halation: number;
  glow: number;
  /**
   * Film structure, 0–100 (100 the film's own): light scattering in the film's layers (Film softness,
   * darktable's scatter amount, engine/scatter.ts) and the spatial part of its DIR couplers (Film
   * edges, engine/filmdev.ts) together, as they always occur in film. Read through filmStructureOf.
   */
  filmStructure: number;
  /**
   * Film edges and Film softness as saved when they were two sliders (0–200), present only when the
   * pair is not one Film structure value; they render as saved until Film structure is moved.
   */
  filmEdges?: number;
  filmSoftness?: number;
  halationSize: number;
  glowSize: number;
  /** Absent: original renderer; 2: still/strong; 3: still/weak anti-halation. */
  halationVersion?: 2 | 3;
  /** Absent preserves an active effect saved with the original renderer. */
  glowVersion?: 2;
  /** Glow's diffusion filter (darktable's families); absent is Black Pro-Mist, as before there was a choice. */
  glowFilter?: Exclude<GlowFilter, 'black-pro-mist'>;
  vignette: number;
  grain: number;
  /** Grain size: darktable's coarseness, in its ISO units; the stock's film speed by default. */
  grainIso: number;
  /** darktable's grain mid-tones bias, 0 to 100: how much grain falls off in shadows and highlights. */
  grainMidtones: number;
  /** Film (new edits): the Boolean film grain model; absent keeps saved Standard grain (engine/grain.ts). */
  grainType?: 'film';
  /** Film grain: how many times its grains have been reshuffled (engine/filmgrain.ts grainSeed). */
  grainSeed?: number;
  /** Film grain: the deviation of the model's filter, in output pixels (its softness). */
  grainSoftness: number;
  /** Point curve on the final display image; null is a straight line. */
  curve: ToneCurve | null;
  /** White balance; null keeps the as-shot white. */
  wb: WhiteBalance | null;
  /** Crop and straighten; null is the whole frame. */
  crop: Crop | null;
  /** Colour (darktable's color equalizer) per hue node, red to magenta; null leaves every colour. */
  color: ColorAdjust | null;
  /** Additional controls for the recipe colour balance instance, in upstream units. */
  grading: ColourGrading | null;
  lens: LensAdjust | null;
  transform: Perspective | null;
  /** Local adjustments (film/masks.ts), applied in order; empty when there are none. */
  masks: Mask[];
  /** Clone and heal spots (film/retouch.ts, darktable's retouch), applied in order; empty when there are none. */
  retouch: RetouchSpot[];
  /** darktable retouch's wavelet decomposition for the spots: the detail scales and where they merge. */
  retouchScales: RetouchScales;
}

/** Eight values per channel, red to magenta, with zero at rest. */
export interface ColorAdjust {
  /** Missing on existing edits and looks, which use the original slider response. */
  version?: 2;
  hue: number[];
  sat: number[];
  bright: number[];
}

const HUE_MAX = 120;
export const CURRENT_COLOR_VERSION = 2;
const LEGACY_COLOR_RANGE = { hue: 36, sat: 0.5, bright: 0.3 };
/**
 * Displacement at full slider travel in darktable's units (degrees or gain from 1).
 * See docs/research/hsl-response.md for the Capture One Basic chart measurements.
 */
const COLOR_RANGE = { hue: 24, sat: 0.8, bright: 1 };
const DESATURATION_RANGE = 0.6;

export type ColorChannel = keyof typeof COLOR_RANGE;

export function colorSliderOffset(channel: ColorChannel, value: number, version: ColorAdjust['version']): number {
  const calibrated = version === CURRENT_COLOR_VERSION;
  const ranges = calibrated ? COLOR_RANGE : LEGACY_COLOR_RANGE;
  const range = calibrated && channel === 'sat' && value < 0 ? DESATURATION_RANGE : ranges[channel];
  return (value * range) / (channel === 'hue' ? HUE_MAX : 100);
}

export const COLOR_CHANNELS = [
  { key: 'hue', label: 'Hue', min: -HUE_MAX, max: HUE_MAX },
  { key: 'sat', label: 'Saturation', min: -100, max: 100 },
  { key: 'bright', label: 'Brightness', min: -100, max: 100 },
] as const;

/** A colour adjustment with every value at rest, as null. */
export const tidyColor = (c: ColorAdjust | null): ColorAdjust | null =>
  c && [...c.hue, ...c.sat, ...c.bright].some((v) => v !== 0) ? c : null;

/** An edit starts on the current response. Keep the saved response while the adjustment exists. */
export function withColorValue(r: Recipe, channel: ColorChannel, index: number, value: number): Recipe {
  const color = r.color ?? { version: CURRENT_COLOR_VERSION, hue: Array(8).fill(0), sat: Array(8).fill(0), bright: Array(8).fill(0) };
  const values = color[channel].map((v, i) => i === index ? value : v);
  return { ...r, color: tidyColor({ ...color, [channel]: values }) };
}

export function normalizeColor(input: unknown): ColorAdjust | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const list = (v: unknown, lo: number, hi: number) =>
    Array.from({ length: 8 }, (_, i) => {
      const x = Array.isArray(v) ? v[i] : 0;
      return typeof x === 'number' && Number.isFinite(x) ? clamp(x, lo, hi) : 0;
    });
  return tidyColor({
    ...(o.version === CURRENT_COLOR_VERSION ? { version: CURRENT_COLOR_VERSION } : {}),
    hue: list(o.hue, -HUE_MAX, HUE_MAX), sat: list(o.sat, -100, 100), bright: list(o.bright, -100, 100),
  });
}

export type SliderKey = Exclude<keyof Recipe, 'filmVersion' | 'scanSharpening' | 'filmEdges' | 'filmSoftness' | 'grainType' | 'grainSeed' | 'toneVersions' | 'halationVersion' | 'glowVersion' | 'glowFilter' | 'sharpenVersion' | 'noiseReduction' | 'profiledDenoise' | 'hotPixels' | 'rawCa' | 'v' | 'lookEnabled' | 'stock' | 'pack' | 'lookBlend' | 'push' | 'scanner' | 'scannerFromLook' | 'curve' | 'wb' | 'crop' | 'color' | 'grading' | 'lens' | 'transform' | 'masks' | 'retouch' | 'retouchScales' | 'lookSnapshot'>;

export interface SliderDef {
  key: SliderKey;
  label: string;
  group: 'look' | 'adjust' | 'detail' | 'optics' | 'grain';
  min: number;
  max: number;
  step: number;
  /** When set, the default comes from the stock rather than zero. */
  stockKey?: 'halation' | 'grain' | 'grainIso';
  /** Drawn on a logarithmic scale (film speeds). */
  log?: boolean;
  /** What the slider does, shown on hover. */
  hint?: string;
  /** The default when it is not zero and not the stock's. */
  default?: number;
  /** Shown only for this grain type (the grain group). */
  grainType?: GrainType;
  /** The recommended value, marked on the track. */
  mark?: number;
  format?: (v: number) => string;
}

const MINUS = '−';
export const formatSigned = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `${MINUS}${Math.abs(v)}` : '0');
export const formatEv = (v: number) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(2)} EV`;

/** Sharpening's Radius and Masking on new edits, and what they were: Radius until sharpenVersion 3,
 * Masking on version 2 and before it (RawTherapee's default). */
const DEFAULT_RADIUS = 0.8;
const DEFAULT_MASKING = 12;
const OLD_RADIUS = 0.5;
const V2_MASKING = 4;
const LEGACY_MASKING = 10;

export const SLIDERS: SliderDef[] = [
  { key: 'lookAmount', label: 'Amount', group: 'look', min: 0, max: 100, step: 1, default: 100, hint: 'How strongly the look applies: 0 is Neutral, 100 the full look.', format: (v) => `${v}%` },
  { key: 'exposure', label: 'Exposure', group: 'adjust', min: -5, max: 5, step: 0.05, format: formatEv },
  { key: 'toneCharacter', label: 'Tone character', group: 'adjust', min: -100, max: 100, step: 1, default: 0, format: formatSigned, hint: 'Softer ← 0 → Harder. Changes the output tone curve independently of grain.' },
  { key: 'contrast', label: 'Contrast', group: 'adjust', min: -50, max: 50, step: 1, format: formatSigned },
  { key: 'highlights', label: 'Highlights', group: 'adjust', min: -100, max: 100, step: 1, format: formatSigned, hint: 'Recover or brighten lighter regions using ranges adapted to the photo, while retaining local detail.' },
  { key: 'shadows', label: 'Shadows', group: 'adjust', min: -100, max: 100, step: 1, format: formatSigned, hint: 'Lift or deepen darker regions using ranges adapted to the photo, with up to 3.5 stops of lift through the shadow range.' },
  { key: 'whites', label: 'Whites', group: 'adjust', min: -100, max: 100, step: 1, format: formatSigned, hint: 'Set the bright endpoint. Positive values bring more bright tones to white; negative values soften the brightest tones.' },
  { key: 'blacks', label: 'Blacks', group: 'adjust', min: -100, max: 100, step: 1, format: formatSigned, hint: 'Set the dark endpoint. Negative values deepen and clip the darkest tones; positive values open near-black detail while keeping true black anchored.' },
  { key: 'vibrance', label: 'Vibrance', group: 'adjust', min: -100, max: 100, step: 1, format: formatSigned },
  { key: 'saturation', label: 'Saturation', group: 'adjust', min: -100, max: 100, step: 1, format: formatSigned },
  { key: 'texture', label: 'Texture', group: 'detail', min: -100, max: 100, step: 1, format: formatSigned },
  { key: 'clarity', label: 'Clarity', group: 'detail', min: -100, max: 100, step: 1, format: formatSigned },
  { key: 'dehaze', label: 'Dehaze', group: 'detail', min: -100, max: 100, step: 1, format: formatSigned, hint: 'Darktable haze removal: positive values remove haze; negative values add it.' },
  { key: 'dehazeDistance', label: 'Distance', group: 'detail', min: 0, max: 100, step: 1, default: 20, format: (v) => `${v}%`, hint: 'The maximum distance over which haze is removed.' },
  { key: 'sharpen', label: 'Sharpening', group: 'detail', min: 0, max: 100, step: 1, default: 20, hint: 'RawTherapee\'s unsharp mask; 20 is its default amount. Shows best at 100% zoom.' },
  { key: 'sharpenRadius', label: 'Radius', group: 'detail', min: 0.3, max: 3, step: 0.05, default: DEFAULT_RADIUS, format: (v) => `${v.toFixed(2)} px` },
  { key: 'sharpenMasking', label: 'Masking', group: 'detail', min: 0, max: 100, step: 1, default: DEFAULT_MASKING },
  { key: 'captureSharpening', label: 'Capture', group: 'detail', min: 0, max: 100, step: 1, default: 100, hint: 'Undoes the lens and sensor blur of RAW files, at the pixel level. 100 is RawTherapee\'s default.' },
  { key: 'halation', label: 'Halation', group: 'optics', min: 0, max: 100, step: 1, stockKey: 'halation' },
  { key: 'halationSize', label: 'Halation size', group: 'optics', min: 20, max: 400, step: 1, default: 100, format: v => `${v}%`, hint: 'How far the warm halo spreads around bright areas.' },
  { key: 'glow', label: 'Glow', group: 'optics', min: 0, max: 100, step: 1, hint: 'Diffuses light around bright areas and softens contrast.' },
  { key: 'glowSize', label: 'Glow size', group: 'optics', min: 20, max: 400, step: 1, default: 100, format: v => `${v}%`, hint: 'How far the diffused light spreads.' },
  { key: 'filmStructure', label: 'Film structure', group: 'optics', min: 0, max: 100, step: 1, hint: 'Softens the finest texture and crisps edges, as film does (spektrafilm’s scatter and DIR couplers). Best judged at 100% zoom.' },
  { key: 'vignette', label: 'Vignette', group: 'optics', min: -100, max: 100, step: 1, format: formatSigned, hint: 'Darkens the corners of the crop; negative values brighten them instead.' },
  { key: 'grain', label: 'Amount', group: 'grain', min: 0, max: 100, step: 1, stockKey: 'grain' },
  { key: 'grainIso', label: 'Speed', group: 'grain', min: ISO_MIN, max: ISO_MAX, step: 1, stockKey: 'grainIso', log: true, hint: 'The film’s speed (ISO): faster film has coarser grain.', format: (v) => `${Math.round(v)}` },
  { key: 'grainMidtones', label: 'Mid-tones', group: 'grain', grainType: 'classic', min: 0, max: 100, step: 1, default: 100, hint: 'How much the grain fades in shadows and highlights, as on a photographic print. At 0 it is even across every tone.', format: (v) => `${v}%` },
  { key: 'grainSoftness', label: 'Softness', group: 'grain', grainType: 'film', min: 3, max: 15, step: 0.25, default: SOFTNESS_DEFAULT, hint: 'How softly the grains are seen, and the photo with them, as a blur on the film. 5.75 µm is as crisp as a lab scan; softer is more like a print.', format: (v) => `${v.toFixed(1)} µm` },
];

export const SLIDER: Record<SliderKey, SliderDef> = Object.fromEntries(SLIDERS.map((s) => [s.key, s])) as Record<SliderKey, SliderDef>;

export const PUSHES: { value: Push; label: string; hint: string; phrase: string }[] = [
  { value: -1, label: 'Pull 1', hint: 'Pulled one stop. Finer grain.', phrase: 'pulled one stop' },
  { value: 0, label: 'Box', hint: 'Box speed. Developed as rated.', phrase: 'at box speed' },
  { value: 1, label: 'Push 1', hint: 'Pushed one stop. Coarser grain.', phrase: 'pushed one stop' },
  { value: 2, label: 'Push 2', hint: 'Pushed two stops. Heavy grain.', phrase: 'pushed two stops' },
];

/** A slider's default. `raw: false` (a JPEG or other ordinary photo) starts Sharpening at 0, as it
 * is already sharpened (Lightroom's JPEG default); unknown counts as a RAW. */
export function sliderDefault(def: SliderDef, stock: StockId, raw?: boolean): number {
  if (raw === false && def.key in KIND_DEFAULTS) return KIND_DEFAULTS[def.key as keyof typeof KIND_DEFAULTS];
  return def.stockKey ? STOCK[stock][def.stockKey] : (def.default ?? 0);
}

/**
 * Film grain's own reference for a grain slider: Amount 50, typical film's grain at this speed
 * (engine/filmgrain.ts TYPICAL_FILM), which Amount's tick, changed state and double-click reset
 * follow. Null where the Look's default applies (Standard grain, and every other slider).
 */
export function filmGrainReference(key: SliderKey, r: Recipe | null): number | null {
  return r && grainTypeOf(r) === 'film' && key === 'grain' ? 50 : null;
}

/** What an ordinary (non-RAW) photo starts with differently from a RAW. */
const KIND_DEFAULTS = { sharpen: 0 } as const;
const kindDefaults = (photo?: { raw: boolean }): Partial<Recipe> => photo && !photo.raw ? KIND_DEFAULTS : {};

/** The stock new edits start from. */
export const DEFAULT_STOCK: StockId = 'emulsion-standard';

export function defaultRecipe(stock: StockId = DEFAULT_STOCK, scanner: ScannerId = 'straight'): Recipe {
  const s = STOCK[stock];
  return {
    v: RECIPE_VERSION,
    toneVersions: { ...CURRENT_TONE },
    noiseReduction: null,
    profiledDenoise: 'auto',
    lookEnabled: stock !== 'neutral',
    stock,
    pack: PACK['emulsion-looks'].looks[stock] ? 'emulsion-looks' : DEFAULT_PACK,
    lookAmount: 100,
    lookBlend: 'normal',
    filmVersion: 2,
    push: 0,
    scanner,
    exposure: 0,
    contrast: 0,
    toneCharacter: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    texture: 0,
    clarity: 0,
    dehaze: 0,
    dehazeDistance: 20,
    captureSharpening: 100,
    sharpen: 20,
    sharpenRadius: DEFAULT_RADIUS,
    sharpenMasking: DEFAULT_MASKING,
    sharpenVersion: 3,
    vibrance: 0,
    saturation: 0,
    halation: s.halation,
    glow: 0,
    filmStructure: 0,
    halationSize: 100,
    glowSize: 100,
    halationVersion: 3,
    glowVersion: 2,
    vignette: 0,
    grain: s.grain,
    grainIso: s.grainIso,
    grainMidtones: 100,
    grainType: 'film',
    grainSoftness: SOFTNESS_DEFAULT,
    curve: null,
    wb: null,
    crop: null,
    color: null,
    grading: null,
    lens: null,
    transform: null,
    masks: [],
    retouch: [],
    retouchScales: { scales: 0, mergeFrom: 0 },
  };
}

/** What `uneditedRecipe` reads of a photo. */
export interface UneditedPhoto {
  path?: string;
  raw: boolean;
  capture?: { simulation?: string | null; camera?: string | null } | null;
  camera?: { make: string; model: string } | null;
}
/** A RAW's recipe with the preset chosen for its camera, or null when there is none. */
export type RawDefault = (photo: UneditedPhoto, builtin: () => Recipe) => Recipe | null;
let rawDefault: RawDefault = () => null;
/** The camera defaults (`library/cameradefaults.ts`) give their answer here, so every reader of
 * `uneditedRecipe` follows them. */
export const setRawDefault = (f: RawDefault) => { rawDefault = f; };

/** What a photo without an edit develops with. A JPEG or other ordinary photo, which its camera or
 * app has already developed, opens as Neutral and so renders as it is. A RAW gets the default look
 * (Emulsion Standard), or, for a Fujifilm RAW, the look matching the film simulation it was shot
 * with (`simulationLook`; Oli, 2026-11-14). The preset chosen for its camera in Settings, if any,
 * goes on top of that. */
export function uneditedRecipe(photo: UneditedPhoto): Recipe {
  // Already sharpened by its camera or app, so no output sharpening either (Lightroom's JPEG default).
  if (!photo.raw) return { ...defaultRecipe('neutral'), ...kindDefaults(photo) };
  const builtin = () => {
    const look = simulationLook(photo.capture?.simulation);
    return look ? withLook(defaultRecipe(), 'emulsion-looks', look) : defaultRecipe();
  };
  return rawDefault(photo, builtin) ?? builtin();
}

/**
 * Switch stock (look). A look never moves a slider (Lightroom's model): grain, its size and
 * halation stay as they are, and a first edit starts from the defaults.
 */
export function withStock(recipe: Recipe | null, stock: StockId): Recipe {
  const base = recipe ?? defaultRecipe();
  const pack = PACK[base.pack].looks[stock] ? base.pack : PACK['emulsion-looks'].looks[stock] ? 'emulsion-looks' : DEFAULT_PACK;
  return { ...base, pack, stock, lookSnapshot: undefined, lookEnabled: stock !== 'neutral' };
}

/** Reset the sliders, keeping stock, development, scanner, crop, masks and retouching. */
export function resetAdjustments(recipe: Recipe, photo?: { raw: boolean }): Recipe {
  return { ...defaultRecipe(recipe.stock, recipe.scanner), ...kindDefaults(photo), lookEnabled: recipe.lookEnabled, pack: recipe.pack, lookAmount: recipe.lookAmount, lookBlend: recipe.lookBlend, filmVersion: recipe.filmVersion, scanSharpening: recipe.scanSharpening, push: recipe.push, scannerFromLook: recipe.scannerFromLook, lookSnapshot: recipe.lookSnapshot, crop: recipe.crop, transform: recipe.transform, masks: recipe.masks, retouch: recipe.retouch, retouchScales: recipe.retouchScales };
}

/**
 * Another frame's settings applied to this one. The crop, masks and retouching stay this frame's own:
 * they belong to the composition, and frames differ in shape and content.
 */
export const withSettingsFrom = (from: Recipe, target: Recipe | null): Recipe => ({ ...from, crop: target?.crop ?? null, transform: target?.transform ?? null, masks: target?.masks ?? [], retouch: target?.retouch ?? [], retouchScales: target?.retouchScales ?? { scales: 0, mergeFrom: 0 } });

/** Panel sections that can be reset on their own. */
export type SectionId = 'masks' | 'development' | 'scanner' | 'crop' | 'transform' | 'adjust' | 'curve' | 'color' | 'grading' | 'lens' | 'whitebalance' | 'colour-basics' | 'tone' | 'exposure' | 'hdr' | 'refine-optics' | 'detail' | 'optics' | 'grain' | 'noise';

const SECTION_FIELDS: Record<SectionId, (keyof Recipe)[]> = {
  masks: ['masks'],
  development: ['push'],
  scanner: ['scanner', 'scannerFromLook'],
  crop: ['crop'],
  transform: ['transform'],
  adjust: ['wb', ...SLIDERS.filter((d) => d.group === 'adjust').map((d) => d.key)],
  curve: ['curve'],
  color: ['color'],
  grading: ['grading', 'shadows', 'saturation'],
  lens: ['lens', 'rawCa'],
  whitebalance: ['wb'],
  exposure: ['exposure', 'contrast', 'toneCharacter', 'saturation', 'vibrance'],
  hdr: ['highlights', 'shadows', 'whites', 'blacks'],
  'refine-optics': ['halationVersion', 'glowVersion', 'glowFilter', 'filmEdges', 'filmSoftness', ...SLIDERS.filter(d => d.group === 'optics').map(d => d.key)],
  'colour-basics': ['vibrance', 'saturation'],
  tone: SLIDERS.filter(d => d.group === 'adjust' && d.key !== 'vibrance' && d.key !== 'saturation').map(d => d.key),
  detail: ['sharpenVersion', ...SLIDERS.filter((d) => d.group === 'detail').map((d) => d.key)],
  noise: ['noiseReduction', 'profiledDenoise', 'hotPixels'],
  optics: ['halationVersion', 'glowVersion', 'glowFilter', 'filmEdges', 'filmSoftness', ...SLIDERS.filter((d) => d.group === 'optics').map((d) => d.key)],
  grain: ['grainType', 'grainSeed', ...SLIDERS.filter((d) => d.group === 'grain').map((d) => d.key)],
};

/** The recipe with one section back to its defaults (stock defaults where the stock owns them). */
export function resetSection(recipe: Recipe, section: SectionId, photo?: { raw: boolean }): Recipe {
  const base = { ...defaultRecipe(recipe.stock), ...kindDefaults(photo) };
  const out = { ...recipe } as Record<keyof Recipe, unknown>;
  for (const k of SECTION_FIELDS[section]) out[k] = base[k];
  out.toneVersions = copyToneVersions(base.toneVersions, recipe.toneVersions, SECTION_FIELDS[section]);
  return out as unknown as Recipe;
}

/** Whether a section differs from its defaults. */
export const sectionChanged = (recipe: Recipe | null, section: SectionId, photo?: { raw: boolean }) =>
  !!recipe && JSON.stringify({ ...resetSection(recipe, section, photo), toneVersions: undefined }) !== JSON.stringify({ ...recipe, toneVersions: undefined });

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function normalizeWhiteBalance(input: unknown): WhiteBalance | null {
  if (!input || typeof input !== 'object') return null;
  const { temperature, tint } = input as Record<string, unknown>;
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || typeof tint !== 'number' || !Number.isFinite(tint)) return null;
  return clampWhiteBalance({ temperature, tint });
}

/**
 * Turn anything read from a sidecar into a valid recipe, or `null` when it is
 * not a recipe at all. Unknown stocks fall back to Neutral; missing or
 * out-of-range values fall back to defaults or are clamped.
 */
export function normalizeRecipe(input: unknown): Recipe | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  // A look needs a pack that supplies it. Edits made with Emulsion's retired parametric stocks
  // (no pack, or pack "emulsion") open as Neutral.
  // Custom looks and LUT files may not be listed yet: hold their place (and update older ids).
  const user = resolveUserLook(o.pack, o.stock);
  const pack: PackId = user?.pack ?? (isPackId(o.pack) ? o.pack : DEFAULT_PACK);
  const supplied = !!user || (isStockId(o.stock) && isPackId(o.pack) && !!PACK[pack].looks[o.stock]);
  // Saved edits keep the old neutral fallback. The new-photo default must not select a look
  // for a sidecar that never had one, or replace an unavailable/retired stock with Standard.
  const stock: StockId = user?.stock ?? (supplied ? o.stock as StockId : 'neutral');
  const scanner: ScannerId = isScannerId(o.scanner) ? o.scanner : 'frontier';
  const base = defaultRecipe(stock, scanner);
  const push = typeof o.push === 'number' && [-1, 0, 1, 2].includes(o.push) ? (o.push as Push) : 0;
  const lookEnabled = supplied && (typeof o.lookEnabled === 'boolean' ? o.lookEnabled : true);
  const out: Recipe = { ...base, noiseReduction: normalizeNoiseReduction(o.noiseReduction), lookEnabled, pack, push, lookBlend: o.lookBlend === 'color' ? 'color' : 'normal', curve: normalizeCurve(o.curve), wb: normalizeWhiteBalance(o.wb), crop: normalizeCrop(o.crop), color: normalizeColor(o.color), grading: normalizeGrading(o.grading), lens: normalizeLens(o.lens), transform: normalizePerspective(o.transform), masks: normalizeMasks(o.masks), retouch: normalizeRetouch(o.retouch), retouchScales: normalizeRetouchScales(o.retouchScales) };
  out.filmVersion = o.filmVersion === 2 ? 2 : undefined;
  out.scanSharpening = typeof o.scanSharpening === 'boolean' ? o.scanSharpening : undefined;
  out.toneVersions = normalizeToneVersions(o.toneVersions);
  // Capture sharpening was saved as `sharpening` before the unsharp mask came. Edits saved before
  // either existed had them off, and keep them off rather than taking today's defaults.
  const read = (key: string) =>
    key === 'captureSharpening' ? o.captureSharpening ?? o.sharpening ?? 0 : key === 'sharpen' ? o.sharpen ?? 0 : o[key];
  for (const def of SLIDERS) {
    const v = read(def.key);
    if (typeof v === 'number' && Number.isFinite(v)) out[def.key] = clamp(v, def.min, def.max);
  }
  // Blacks went to +200 before processing 3. Those edits keep their value, and so their rendering.
  if (out.toneVersions?.blacks !== 3 && typeof o.blacks === 'number' && Number.isFinite(o.blacks) && o.blacks > 100) {
    out.blacks = clamp(o.blacks, 0, BLACK_LIFT_MAX);
  }
  // Preserve edits saved with the former extended positive range without exposing +400 in UI.
  if (out.toneVersions?.shadows !== 2 && out.toneVersions?.shadows !== 3 && out.toneVersions?.shadows !== 1 && typeof o.shadows === 'number' && Number.isFinite(o.shadows) && o.shadows > 100) {
    out.shadows = clamp(o.shadows / MAX_SHADOWS_LIFT, 0, 100);
    out.toneVersions = { ...out.toneVersions, shadows: 1 };
  }
  // Film edges and Film softness were two 0–200 sliders before Film structure (2026-11-28). A pair
  // that one Film structure value renders the same way opens as that value; any other is kept.
  const pair = (['filmEdges', 'filmSoftness'] as const).map(k => typeof o[k] === 'number' && Number.isFinite(o[k]) ? clamp(o[k] as number, 0, 200) : null);
  if (pair[0] !== null || pair[1] !== null) {
    const [edges, softness] = [pair[0] ?? 0, pair[1] ?? 0];
    if (edges === softness && edges <= 100 && typeof o.filmStructure !== 'number') out.filmStructure = edges;
    else if (edges !== softness || edges > 100) {
      out.filmEdges = edges; out.filmSoftness = softness;
      if (typeof o.filmStructure !== 'number') out.filmStructure = Math.min(100, Math.round((edges + softness) / 2));
    }
  }
  // Only active old effects need the legacy renderer. New adjustments start with the new model.
  out.halationVersion = out.halation === 0 ? 3 : o.halationVersion === 2 || o.halationVersion === 3 ? o.halationVersion : undefined;
  out.glowVersion = o.glowVersion === 2 || out.glow === 0 ? 2 : undefined;
  if (o.sharpenVersion !== 3) {
    out.sharpenVersion = o.sharpenVersion === 2 ? 2 : undefined;
    const missing = (v: unknown) => typeof v !== 'number' || !Number.isFinite(v);
    if (missing(o.sharpenRadius)) out.sharpenRadius = OLD_RADIUS;
    if (missing(o.sharpenMasking)) out.sharpenMasking = out.sharpenVersion === 2 ? V2_MASKING : LEGACY_MASKING;
    if (out.sharpen === 0) Object.assign(out, currentSharpening(out));
    else if (out.sharpenVersion === 2) {
      // The same threshold on the slider that follows Radius. Past its end, the edit keeps version 2.
      const masking = Math.round(maskingFollowingRadius(out.sharpenMasking, out.sharpenRadius));
      if (masking <= 100) { out.sharpenMasking = masking; out.sharpenVersion = 3; }
    }
  }
  // Sidecars from before it existed have no field: off, so they render as they did.
  out.profiledDenoise = normalizeProfiledDenoise(o.profiledDenoise);
  if (o.hotPixels === true) out.hotPixels = true;
  if (o.rawCa === true) out.rawCa = true;
  if (typeof o.scannerFromLook === 'boolean') out.scannerFromLook = o.scannerFromLook;
  // Missing means Standard in saved edits, even though new edits now select Film.
  out.grainType = o.grainType === 'film' ? 'film' : undefined;
  if (isGlowFilter(o.glowFilter) && o.glowFilter !== 'black-pro-mist') out.glowFilter = o.glowFilter;
  if (typeof o.grainSeed === 'number' && Number.isInteger(o.grainSeed) && o.grainSeed > 0) out.grainSeed = o.grainSeed;
  const snap = o.lookSnapshot as Recipe['lookSnapshot'];
  if (snap && typeof snap.id === 'string' && typeof snap.name === 'string' && Number.isSafeInteger(snap.revision)) {
    const settings = normalizeSettings(snap.settings);
    if (settings) out.lookSnapshot = { id: snap.id, name: snap.name, revision: snap.revision, kind: snap.kind === 'lut' || snap.kind === 'look' ? snap.kind : settings.adaptiveShadows || settings.grey || settings.colorBalance || settings.curve || settings.color || settings.scanner && settings.scanner !== 'straight' ? 'look' : 'lut', settings };
  }
  return captureLook(out);
}

export const recipeKey = (r: Recipe | null) => (r ? JSON.stringify(r) : 'original');

/** Choose Glow's filter. Like Glow size, it moves an edit saved with the original renderer onto darktable's. */
export function withGlowFilter(recipe: Recipe, filter: GlowFilter): Recipe {
  const out: Recipe = { ...recipe, glowVersion: 2 };
  if (filter === 'black-pro-mist') delete out.glowFilter;
  else out.glowFilter = filter;
  return out;
}

/** Sharpening on today's mask, for an edit with it at 0. An untouched Radius or Masking moves to today's default. */
function currentSharpening(r: Recipe): Partial<Recipe> {
  if (r.sharpenVersion === 3) return {};
  const v2 = r.sharpenVersion === 2;
  const masking = r.sharpenMasking === (v2 ? V2_MASKING : LEGACY_MASKING) ? DEFAULT_MASKING
    : v2 ? Math.min(100, Math.round(maskingFollowingRadius(r.sharpenMasking, r.sharpenRadius))) : r.sharpenMasking;
  return { sharpenVersion: 3, sharpenMasking: masking, sharpenRadius: r.sharpenRadius === OLD_RADIUS ? DEFAULT_RADIUS : r.sharpenRadius };
}

/** Keep an active legacy effect until it is cleared, or its new size control is used. */
export function withSlider(recipe: Recipe, key: SliderKey, value: number): Recipe {
  const out = { ...recipe, [key]: value };
  // Existing active edits keep their processing. Clearing a control makes its next use current.
  const tone = TONE_KEYS.find(k => k === key);
  if (tone && (recipe[tone] === 0 || value === 0)) out.toneVersions = { ...recipe.toneVersions, [tone]: CURRENT_TONE[tone] };
  if (key === 'halationSize' || key === 'halation' && (recipe.halation === 0 || value === 0)) out.halationVersion = 3;
  if (key === 'glowSize' || key === 'glow' && (recipe.glow === 0 || value === 0)) out.glowVersion = 2;
  if (key === 'sharpen' && (recipe.sharpen === 0 || value === 0)) Object.assign(out, currentSharpening(recipe));
  if (key === 'filmStructure') { delete out.filmEdges; delete out.filmSoftness; }
  return out;
}

/** What Film structure asks of Film edges and Film softness (0–200, 100 the film's own). */
export function filmStructureOf(r: Pick<Recipe, 'filmStructure' | 'filmEdges' | 'filmSoftness'>): { edges: number; softness: number } {
  return { edges: r.filmEdges ?? r.filmStructure ?? 0, softness: r.filmSoftness ?? r.filmStructure ?? 0 };
}
