import { removeSetup, type RemoveContext } from './removequeue';
import { prepareHeal } from './healkernel';
import { compiledAutoContrast, prepareContrast } from './capturekernel';
import type { PatchRequest } from './remove';
import noiseShader from './shaders/noise.frag.glsl?raw';
import tileCopyShader from './shaders/tilecopy.frag.glsl?raw';
import { SpatialTiles, SPATIAL_TILE_PIXELS, SPATIAL_TILE_CORE } from './spatialtiles';
import { RESAMPLE_MIN_SCALE, resampledSize } from './resample';
import { effectiveProfiled, noiseEnabled, noiseStrands, profiledEnabled } from '../film/noisereduction';
import { StrandDetailGpu } from './strandsgpu';
import { CONTRAST_FLOOR, strandLuma, strandMix } from './strands';
import { ProfiledDenoiser, type Tile } from './denoisegpu';
import { denoiseSetup, domainMatrices, GENERIC_NOISE, wbFromNeutral, type DenoiseSetup } from './denoiseprofile';
import type { RetouchSpot } from '../film/retouch';
import { RetouchCache, appendedSpots, reducedRegion, retouchReduced, retouchInputs, type RetouchSetup, type Roi } from './retouch';
import { BrushGpu, brushShapes, brushSize } from './brushgpu';
import { ObjectGpu, objectLayers, objectShapes } from './objectgpu';
import { MASK_UNIT, MaskStack, refinedLayer } from './maskstack';
import { MaskRefineGpu, refineSize, type RefineJob } from './maskrefinegpu';
import { postOperations } from './maskrefine';
import { packShapes } from './masks';
// SPDX-License-Identifier: GPL-3.0-or-later
// The develop engine: uploads sources and runs the pass graph.
//
//   source ─┬─ extract (1/4) ─ blur ─┬─────────────── halation ─┐
//           │                        └─ down (1/8) ─ blur ─ glow ┤
//           ├─ down (1/2) ─ blur ────────────────── sharpen ─────┤
//           └────────────────────────────────────────────── develop ─ output

import type { Recipe } from '../film/recipe';
import { OpticsGpu, opticsSize, type MaskedGlow } from './opticsgpu';
import { GLOW_FILTERS } from './optics';
import { lensCenter, lensColourUniforms, lensSpline, lensUniforms, type LensMetadata } from './lenscorrection';
import { geometryMatrix, hasPerspective } from './perspective';
import { FULL, resolveFrame, orientedSize, type Crop, type Orientation, type Rect } from '../film/crop';
import { Gpu, GpuError, Lru, type Program, type SpareSpec, type Target } from './gpu';
import { InputMode, LUT_UNIT, MASK_GLOW_UNIT, colorBalanceUniforms, developUniforms, llParams, needsPasses, type Uniforms } from './params';
import { maskActive } from '../film/masks';
import { ShadowMap } from './shadowmap';
import { shadowMapSize } from './shadowllf';
import { localToneFactors } from './highlightllf';
import { textureData } from './lut3d';
import { filmTextureData } from './film';
import { FilmDevGpu } from './filmdevgpu';
import { pixelUmFor } from './scatter';
import { type LoadedLut, loadLut, lutFor, lutPending } from './lutstore';
import { FILM_REFERENCE, filmReferenceNeeded, recipeLookFile } from '../film/looks';
import { filmGrainColor } from '../film/grain';
import { GLOW_SIGMA, HALATION_SIGMA, blurPlan, pyramidFor, type Pyramid } from './pyramid';
import { MASK_SIGMA } from './toneequalizer';
import { adaptiveToneTransform, type ToneAnalysis } from './adaptivetone';
import { AdaptiveToneGpu } from './adaptivetonegpu';
import { ANALYSIS_MAX, SQRT_EPS, ambientLight, minTransmission, windows } from './dehaze';
import { GAMMAS, LOG_GAMMAS, clarityScale, levelSize, numLevels } from './locallaplacian';
import { amountScales, scales, regionFineScales, isRegionCoarse } from './equalizer';
import { usmAtScale, usmKernel, usmParams, type UsmParams } from './usm';
import { SCAN_USM_AMOUNT, scanUsmKernel, scanUsmSigma } from './scanusm';
import { DEFAULTS as CE, SAT_SHIFT, WHITE, colorEqLuts, pixelUvl, type ColorEqLuts, type ColorEqParams } from './colorequal';
import { colorSliderOffset, CURRENT_COLOR_VERSION, filmStructureOf, type ColorAdjust } from '../film/recipe';
import { autoContrast, borderFor, gaussian1d, iterationsFor, kernelFor, TILE } from './capture';
import { columnMajor, invert3 } from './color';
import type { Mat3, Vec3 } from '../film/stocks';
import { CURVE_RES } from '../film/curve';
/** The straight point curve's table, (master, red, green, blue) at each step (stages/curve.glsl). */
const IDENTITY_CURVE = Array.from({ length: CURVE_RES * 4 }, (_, i) => Math.floor(i / 4) / (CURVE_RES - 1));
import { composedCurveTable, lookColorFor } from '../film/creative';
import { profileSettingsFor } from '../film/looks';
import type { Xy } from './whitebalance';
import { SHADERS, SHADER_FILES } from './shaders';
import { warmRecipe, type WarmStage } from './warm';
import { chooseRegionWithin, REGION_SHARE, regionReach, regionWorthIt, stageReach, visibleSource, type PixelRect, type StageReach } from './region';
import { displayDensity, workingScale } from './viewscale';
import { FILM_TILE, TYPICAL_FILM, bakeParams, filmAmounts, filmGrainGain, filmGrainParams, filmMargin, filmViewEnergy } from './filmgrain';
import { FilmGrainGpu, type FilmView } from './filmgraingpu';
/** The whole source shrunk for Fit: its size, and darktable's one scale for the taps. */
type Fit = { scale: number; w: number; h: number };

const DEHAZE_UNIT = 12;
const LIVE_ANALYSIS_EDGE = 768;

export { GpuError, InputMode };

/** Pixels decoded by the backend: RGBA half floats. */
export interface HalfImage {
  frame?: Rect | null;
  denoised?: Uint16Array;
  camera?: import('../film/profiles').CameraMetadata | null;
  lens?: LensMetadata | null;
  width: number;
  height: number;
  mode: InputMode;
  /** As-shot white point of a RAW, CIE xy. */
  white: Xy | null;
  /** Size of the full-resolution image this was decoded from. */
  fullWidth: number;
  fullHeight: number;
  data: Uint16Array;
}

/** The part of the image a render shows, in image texture coordinates (y = 0 at the top). */
export interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FULL_VIEW: View = { x: 0, y: 0, w: 1, h: 1 };

export interface Source {
  frame?: Rect | null;
  denoised?: WebGLTexture;
  camera?: import('../film/profiles').CameraMetadata | null;
  lens?: LensMetadata | null;
  tex: WebGLTexture;
  w: number;
  h: number;
  mode: InputMode;
  /** As-shot white point; null for D65 (anything that is not a RAW, or not known yet). */
  white: Xy | null;
  /** Size of the full-resolution image; the texture may be smaller. */
  fullW: number;
  fullH: number;
  /** A RAW's capture sharpening data, once attached (see attachCapture). */
  capture?: Capture;
  /** Internal: this source already contains noise reduction and whole-source capture sharpening. */
  captureApplied?: boolean;
  /** Internal: a strip readback reuses the already corrected early-stage source. */
  lensApplied?: boolean;
  /** Which photo this is (its path), so the view can stand in one of its sources for another. */
  origin?: string;
  /**
   * For a region of a larger source (docs/plans/roi.md): the part of the whole photo the texture
   * holds, in whole-source coordinates (0 to 1). Absent for a whole source.
   */
  roi?: { x: number; y: number; w: number; h: number };
}

/** The source's pixels per full-resolution pixel (a region keeps its source's scale). */
export const pxScale = (s: Source) => s.w / (s.fullW * (s.roi?.w ?? 1));

/** The whole photo's size in the source's pixels: the source itself, unless it is a region. */
export const wholeSize = (s: Source): [number, number] => (s.roi ? [Math.round(s.w / s.roi.w), Math.round(s.h / s.roi.h)] : [s.w, s.h]);

/** What capture sharpening reads from a RAW's sensor data (src-tauri/src/capture.rs). */
export interface Capture {
  /** RawTherapee's auto radius, in sensor pixels. */
  radius: number;
  /** Working Rec.2020 to 16-bit camera RGB, row major. */
  toCam: number[];
  /** The clip mask at the texture's size: 0 near clipped sensor pixels. */
  clip: WebGLTexture;
  /** RawTherapee's auto contrast threshold, once measured. */
  threshold?: number;
}

/** Capture-only work, including waits between yielded GPU passes, for the native perf driver. */
export interface CaptureWork { builds: number; hits: number; steps: number; cpuMs: number; elapsedMs: number; thresholdMs: number }

interface Chain {
  optics?: OpticsGpu;
  /** Highlight pyramid; levels[0] is quarter resolution. */
  levels: Target[];
  halTmp: Target;
  glowTmp: Target;
  pyramid: Pyramid;
  /** Half-resolution blur for scanner sharpness. */
  hA: Target;
  hB: Target;
  /** Tone equalizer brightness map, quarter resolution down to the halation level; made on first use. */
  teq?: Target[];
  teqTmp?: Target;
  /** The tone equalizer instances' blurred maps side by side (the photo's, then each masked one's). */
  teqAtlas?: Target;
  teqMade?: { input: WebGLTexture; key: string };
  /** Shadows processing 3's map levels (and twice their size, for a large source); made on first use. */
  shadowLevels?: Target;
  shadowLevels2?: Target;
}

/** Haze removal's working images at one source size, all 32-bit (see Engine.dehazeMap). */
interface DehazeTargets {
  w: number;
  h: number;
  /** The source the instance was last made from, and keys for its input, guide's means, transmission and fold. */
  input: WebGLTexture | null;
  inputKey: string;
  guideKey: string;
  abKey: string;
  foldKey: string;
  /** The mask in r1; transmission filtering reuses that scratch and invalidates it. */
  maskKey?: string;
  /** A masked instance's ambient light and depth, and the input they were measured on. */
  ambient?: { key: string; A0: [number, number, number]; distanceMax: number };
  /** The instance's input. */
  I: Target;
  /** The instances up to this one folded together: (β, α), so x becomes αx + β. */
  F: Target;
  r1: Target;
  r2: Target;
  /** s1 ends holding the filter's mean a and b. */
  s1: Target;
  s2: Target;
  /** The guide's means: (r, g, b, rr), (rg, rb, gg, gb), (bb). */
  g0: Target;
  g1: Target;
  g2: Target;
  split: Target;
  guide: Target;
}
type DehazeMask = { slot: number; strength: number; key: string; maskKey: string };

/** The clarity filter's pyramids, from full size down: remapped images (A: levels 0-3, B: 4-5 and the lightness), and the output.
 *  With detail before Exposure, ten levels (LOG_GAMMAS): A 0-3, B 4-7, C 8-9 and the lightness. */
interface Ll {
  A: Target[];
  B: Target[];
  C?: Target[];
  O: Target[];
  /** The change in lightness of the photo's instance and the masked ones, folded together (two, in turn). */
  D: Target[];
}

/** A mask's masked instance of Texture or Clarity: its packed slot and its slider value. */
interface Masked {
  slot: number;
  value: number;
}

/** The uniforms a stage file declares, read from its source. */
const uniformsOf = (file: string) => [...SHADER_FILES[file].matchAll(/uniform\s+\w+\s+(\w+)/g)].map((m) => m[1]);

/**
 * The uniforms of the stages before each whole-photo map's input, in pipeline
 * order (see develop.frag), so a map is remade only when something upstream of
 * it changes. optics.glsl holds both the scanner's sharpness (first) and
 * halation and glow (later), so it is split by hand.
 */
// Masks (exposure and colour balance) sit in both ranges; showing one as an overlay changes no map.
// uMaskRasters stands for the stack's drawn contents (brush strokes, AI objects), which no uniform holds.
// The masks' Glow sits after the photo's optics (OPTICS_STAGE), not before the masks.
const MASK_GLOW = ['uMaskGlow', 'uMaskGlowCount', 'uMaskGlowTex', 'uMaskGlowUpTo'];
const MASK_UNIFORMS = uniformsOf('stages/masks.glsl').filter((n) => n !== 'uMaskShow' && !MASK_GLOW.includes(n)).concat('uMaskRasters');
/** What a mask's refinement depends on: everything up to the masks' exposure instances. */
// Haze removal's texture follows its instances (dehazeMap sets uDehazeKey), so that joins the keys.
const BEFORE_MASKS = ['stages/input.glsl', 'stages/dehaze.glsl', 'stages/exposure.glsl'].flatMap(uniformsOf).concat('uSharp', 'uStore', 'uDehazeKey', ...MASK_UNIFORMS);
const OPTICS_INPUT = ['stages/input.glsl', 'stages/dehaze.glsl', 'stages/exposure.glsl', 'stages/toneequalizer.glsl'].flatMap(uniformsOf).concat('uSharp', 'uStore', 'uDehazeKey', ...MASK_UNIFORMS);
const PHOTO_OPTICS = ['uHalModel', 'uGlowModel', 'uHalStrength', 'uGlowFraction', 'uGlowFilter', 'uHalSize', 'uGlowSize', 'uHal', 'uGlow'];
const OPTICS_STAGE = [...PHOTO_OPTICS, 'uMaskGlow'];
const BEFORE_TEXTURE = [...OPTICS_INPUT, ...OPTICS_STAGE];
const TEXTURE_STAGE = uniformsOf('stages/texture.glsl').concat('uTextureMix');
/** What Texture's input depends on with detail before Exposure (detaillog.ts): the input stage
 *  and haze removal, not Exposure, the tone equalizer or anything after. */
const BEFORE_TEXTURE_LOG = ['stages/input.glsl', 'stages/dehaze.glsl'].flatMap(uniformsOf).concat('uSharp', 'uStore', 'uDehazeKey');
const TEXTURE_INPUT = TEXTURE_STAGE.filter(k => k !== 'uTextureMix');
const COLOR_STAGE = uniformsOf('stages/colorequal.glsl');
const BEFORE_CLARITY = ['stages/colorbalance.glsl', 'stages/lens.glsl', 'stages/tone.glsl', 'stages/blacks.glsl', 'stages/lut.glsl'].flatMap(uniformsOf).concat('uFilmKey', 'uFilmAmount', 'uHalCol', 'uLutId', ...OPTICS_STAGE);
// The light the film stage sees (Film structure's input, tap 15) after the colour stage: grey mixer,
// colour balance, vignette and the original optics. Tone is there for its inverse (camera JPEGs).
const BEFORE_FILM = ['stages/greymix.glsl', 'stages/colorbalance.glsl', 'stages/lens.glsl', 'stages/tone.glsl'].flatMap(uniformsOf).concat('uHalCol', ...OPTICS_STAGE);
// uClarityScale only rescales a finished map, so it is never part of one's key.
const CLARITY_STAGE = uniformsOf('stages/clarity.glsl').filter((n) => n !== 'uClarityScale').concat('uLl');
const pick = (u: Uniforms, names: string[]) => JSON.stringify(names.map((n) => u[n] ?? null));
/** The masks' Glow instances, in slot order, from their uniforms (maskUniforms). */
const maskGlowInstances = (u: Uniforms): MaskedGlow[] => {
  const g = (u.uMaskGlow as number[] | undefined) ?? [];
  return Array.from({ length: g.length / 4 }, (_, slot) => ({ slot, fraction: g[slot * 4], size: g[slot * 4 + 2], filter: GLOW_FILTERS[g[slot * 4 + 3]] ?? 'black-pro-mist' })).filter((m) => m.fraction > 0);
};

/**
 * What a region render takes from the whole photo (docs/plans/roi.md), as darktable's full pipe
 * takes it from the preview pipe: the tone equalizer map, halation and glow (all at a fraction
 * of the frame), and haze removal's ambient light and depth.
 */
interface Products {
  toneAnalysis?: ToneAnalysis;
  maskedAmbient?: Map<number, { A0: [number, number, number]; distanceMax: number }>;
  mask?: WebGLTexture;
  texture?: Map<number, { target: Target; source: Source }>;
  clarity?: Map<number, ClarityBoundary>;
  /** The preview's finished maps of Texture's and Clarity's change (every instance folded, Clarity's
   *  times `scale`), which a live region render shows in place of remaking its own. */
  textureMap?: WebGLTexture;
  clarityMap?: { tex: WebGLTexture; scale: number };
  /** The preview's haze removal map (every instance folded) and its uDehazeKey, likewise. */
  dehazeMap?: { tex: WebGLTexture; key: number };
  /** Live colour's scene-linear RGB change, added to the sharp regional input. */
  colorDelta?: WebGLTexture;
  usmMap?: WebGLTexture;
  teq?: WebGLTexture;
  /** The tone equalizer atlas's layout (uTeqAtlas), with Shadows' base guide. */
  teqAtlas?: number[];
  hal?: WebGLTexture;
  glow?: WebGLTexture;
  /** The masks' Glow fields (a texture array, OpticsGpu.renderMasked). */
  maskGlow?: WebGLTexture;
  ambient?: { A0: [number, number, number]; distanceMax: number } | null;
}

interface ClarityBoundary {
  source: Source;
  /** The slider value the levels were kept at (llkeep.frag stores their change, so they scale). */
  amount: number;
  first: number;
  top: number;
  levels: Target[];
  base: Target | null;
}

/** A region render's rectangle, the visible part of the source in it, and the stages' reach (source pixels). */
interface RegionPlan {
  rect: PixelRect;
  visible: PixelRect;
  reach: number;
  /** How far around the view each per-edit map must be right (region.ts stageReach). */
  stages: StageReach;
}

const clampRect = (r: PixelRect, W: number, H: number): PixelRect => {
  const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
  return { x, y, w: Math.max(1, Math.min(W, Math.ceil(r.x + r.w)) - x), h: Math.max(1, Math.min(H, Math.ceil(r.y + r.h)) - y) };
};

/** Programs the lanes' mask helpers draw with, made once. */
interface LanePrograms {
  brush: Program;
  object: Program;
  refine: Program;
}

type ColorCache = Pick<Lane, 'ce' | 'ceScene' | 'ceMade' | 'ceLookMade'>;

/**
 * Everything the engine keeps per source between renders: the maps and their keys, the mask
 * stack and the working targets. Two lanes, so the whole photo (the fit view, the histogram, the
 * whole-photo products of a region render) and the region shown at full resolution (docs/plans/
 * roi.md) never evict each other's caches.
 */
class Lane {
  adaptiveTone: AdaptiveToneGpu | null = null;
  textureBoundaries = new Map<number, { target: Target; source: Source }>();
  clarityBoundaries = new Map<number, ClarityBoundary>();
  stack: MaskStack;
  brushes: BrushGpu;
  objects: ObjectGpu;
  refiner: MaskRefineGpu;
  refineMade: { tex: WebGLTexture; key: string } | null = null;
  /** The clarity filter's pyramids: full-size ones are large, so only the latest two sizes. */
  lls: Lru<Ll>;
  /** What the clarity map in `lls` was last made from, so panning and zooming reuse it. */
  llMade: { tex: WebGLTexture; key: string; own: string; out: Target; coarse: boolean; amount: number } | null = null;
  /** The capture-sharpened source for the latest size, and what it was made from. */
  csOut: Target | null = null;
  csMade: { tex: WebGLTexture; capture: Capture; iterations: number } | null = null;
  /** The texture map's ping-pong targets for the latest source size, and what it was made from. */
  /** Texture's targets: a, b hold the detail sums and mask (RGBA), ia, ib the image at each
   *  scale (one channel, what the 25 taps read), ga, gb draw into a + ia and b + ib at once;
   *  coarse adds the preview's coarse capture as a third output. */
  eq: { w: number; h: number; a: Target; b: Target; ia: Target; ib: Target; ga: Target; gb: Target; d: Target[]; coarse?: { a: Target; b: Target; pa: Target; pb: Target } } | null = null;
  eqMade: { tex: WebGLTexture; key: string; own: string; out: Target; coarse: boolean } | null = null;
  /** The photo's own Texture decomposition (eq target a or b), the same for every amount: a
   *  Texture drag only folds it again. Dropped when a masked instance reuses those targets. */
  eqPhoto: { tex: WebGLTexture; key: string; out: Target; coarse: boolean } | null = null;
  /** Sharpening's ping-pong targets for the latest source size, and what its map was made from. */
  usm: { w: number; h: number; a: Target; b: Target } | null = null;
  usmMade: { tex: WebGLTexture; key: string; own: string; out: Target } | null = null;
  /** The print Clarity's photo tap measured (its input), kept in usm.b until Sharpening's map
   *  overwrites it, so Sharpening's input resumes from it (develop.frag tap 11); and the target
   *  drawing into the tap's lightness and usm.b at once. */
  printMade: { tex: WebGLTexture; key: string } | null = null;
  printGroup: { o: WebGLTexture; b: WebGLTexture; t: Target } | null = null;
  /** The colour equalizer's five 32-bit targets for the latest source size, and what its map was made from. */
  ce: { w: number; h: number; t: Target[]; pair: Target } | null = null;
  /** Mode 2's scene-only analysis stays in ce.t[3] across colour slider changes. */
  ceScene: { tex: WebGLTexture; key: string } | null = null;
  ceMade: { tex: WebGLTexture; key: string; out: Target } | null = null;
  /** Preview-only live colour change; the finished RGB map itself would blur a zoomed image. */
  ceDelta: Target | null = null;
  ceDeltaMade: Lane['ceMade'] = null;
  /** Colour's RGB change at display density, applied to the full-density sharp input. */
  ceDisplayDelta: Target | null = null;
  ceDisplayDeltaMade: Lane['ceMade'] = null;
  /** A look's colour equalizer instance (before the photo's): its output, in ce.t[5], and what it was made from. */
  ceLookMade: { tex: WebGLTexture; key: string } | null = null;
  ceTiles: SpatialTiles | null = null;
  usmTiles: SpatialTiles | null = null;
  textureTiles: SpatialTiles | null = null;
  dehazeTiles: SpatialTiles[] = [];
  dehazeTiled: { input: WebGLTexture; key: string; out: Target } | null = null;
  /** Bounded live colour keeps its working images when the exact preview is rendered. */
  ceDraft: ColorCache | null = null;
  /** The AI blend; `strands` is strand detail's key (strandJob), '' when off. */
  noiseMade: { input: WebGLTexture; amount: number; strands: string; out: Target } | null = null;
  /** denoise (profiled), after the AI blend: its input, settings key and output. */
  /** `approx`: made smaller during a drag; `live`: made while a pointer was held (capture sharpening waits). */
  profMade: { input: WebGLTexture; key: string; out: Target; approx?: boolean; live?: boolean } | null = null;
  lensMade: { input: WebGLTexture; key: string; out: Target } | null = null;
  /** Film softness and Film edges on the light (filmDeveloped): made from `input` for `key`; `live` leaves out exposure and white balance. */
  filmDevMade: { input: WebGLTexture; key: string; live: string; out: Target } | null = null;
  /** Film structure (film version 2): the change it makes to the light the film sees, made from `input` for `key`; `shape` is everything but its amount, which a live drag scales. */
  filmStructMade: { input: WebGLTexture; key: string; shape: string; amount: number; out: Target } | null = null;
  /** Spectral Film's scanner sharpening: its change to the scan, made from `input` for `key`; `shape` is its blur and size, which a live drag keeps. */
  scanUsmMade: { input: WebGLTexture; key: string; shape: string; out: Target } | null = null;
  /** The retouched source: made from `input` at 1/k for `spots`; `src` is the source it stands for. */
  /** `list`: the spots it holds, in order, so a spot added after them runs on `out` alone. */
  retouchMade: { input: WebGLTexture; spots: string; list: RetouchSpot[]; removeKey: string; k: number; out: Target; src: Source } | null = null;
  /** Haze removal's targets for the latest source size (see dehazeMap), and what they were made from. */
  dh: DehazeTargets | null = null;
  /** The bounded live transmission, retained separately from the settled preview's maps. */
  dhLive: DehazeTargets | null = null;
  /** The masks' masked haze removal instances, in order. */
  dhMasked: DehazeTargets[] = [];
  /** The ambient light and depth of the latest source, measured on a small copy. */
  dhAmbient: { input: WebGLTexture; key: string; A0: [number, number, number]; distanceMax: number } | null = null;
  /** A live drag's stand-in for the region's haze removal map, read from the preview's. */
  dhStandIn: Target | null = null;

  constructor(gpu: Gpu, p: LanePrograms) {
    this.stack = new MaskStack(gpu);
    this.brushes = new BrushGpu(gpu, p.brush);
    this.objects = new ObjectGpu(gpu, p.object);
    this.refiner = new MaskRefineGpu(gpu, p.refine);
    this.lls = new Lru<Ll>(2, (l) => [...l.A, ...l.B, ...(l.C ?? []), ...l.O, ...l.D].forEach((t) => gpu.free(t)));
  }
}

/** The part of a region its per-edit maps must cover: the view in it, grown by the stages' reach. */
function clipNeed({ rect, visible, reach }: RegionPlan, r = reach): PixelRect {
  return clampRect({ x: visible.x - rect.x - r - 2, y: visible.y - rect.y - r - 2, w: visible.w + 2 * r + 4, h: visible.h + 2 * r + 4 }, rect.w, rect.h);
}

/**
 * The clips the region's per-edit maps are made in, for a view: each stage's need (clipNeed at
 * its own reach) grown by the same pan margin `m`. `all` is the widest, for everything else.
 */
function regionClips(plan: RegionPlan, m: number): { all: PixelRect } & StageReach_<PixelRect> {
  const grow = (r: PixelRect) => clampRect({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m }, plan.rect.w, plan.rect.h);
  const s = plan.stages;
  return { all: grow(clipNeed(plan)), dehaze: grow(clipNeed(plan, s.dehaze)), texture: grow(clipNeed(plan, s.texture)), color: grow(clipNeed(plan, s.color)), clarity: grow(clipNeed(plan, s.clarity)), usm: grow(clipNeed(plan, s.usm)) };
}
type StageReach_<T> = { [K in keyof StageReach]: T };
type RegionClips = ReturnType<typeof regionClips>;

/** Whether clips made for an earlier view still hold this view's needs, stage by stage. */
const clipsCover = (c: RegionClips | null, plan: RegionPlan) =>
  !!c && covers(c.all, clipNeed(plan)) && (Object.keys(plan.stages) as (keyof StageReach)[]).every((k) => covers(c[k], clipNeed(plan, plan.stages[k])));

const covers = (outer: PixelRect | null, inner: PixelRect) =>
  !!outer && outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;

/** A display-encoded 0-1 value as a 16-bit sample. */
const to16 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 65535);

export class Engine {
  readonly gpu: Gpu;
  /** Admission/core budget for exact local-filter scratch; overridable by the GPU probe. */
  spatialTilePixels = SPATIAL_TILE_PIXELS;
  private tileCopyP: Program;
  captureWork: CaptureWork = { builds: 0, hits: 0, steps: 0, cpuMs: 0, elapsedMs: 0, thresholdMs: 0 };
  /** One full-resolution result, independent of preview/histogram lane ownership. */
  cacheCapture = true;
  private fullCapture: Pick<Lane, 'csOut' | 'csMade' | 'noiseMade' | 'profMade'> = { csOut: null, csMade: null, noiseMade: null, profMade: null };
  private captureOwner: Source | null = null;
  private captureInputs: ReturnType<Engine['captureKey']> = null;
  private captureBuilding = false;
  private captureGeneration = 0;
  private captureBuildMs = 0;
  private capturePasses = 0;

  get captureCacheStat() {
    const out = this.fullCapture.csOut;
    let bytes = 0;
    if (out) for (let w = out.w, h = out.h; ; w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) {
      bytes += w * h * 8;
      if (!this.fullCapture.csMade || w === 1 && h === 1) break;
    }
    const noise = this.fullCapture.noiseMade?.out;
    if (noise) bytes += noise.w * noise.h * 8;
    const prof = this.fullCapture.profMade?.out;
    if (prof) bytes += prof.w * prof.h * 8;
    return { generation: this.captureGeneration, ready: !!this.fullCapture.csMade, preparing: !!out && !this.fullCapture.csMade, steps: this.capturePasses, buildMs: this.captureBuildMs, retainedMiB: bytes / 2 ** 20 };
  }
  /** The lane for the whole photo, the lane for a region shown at full resolution, and the one in use. */
  private whole: Lane;
  private region: Lane;
  /** Interaction maps retain their buffers without resizing the faithful settled lane. */
  private display: Lane;
  private displayBuilt = new Set<keyof RegionClips>();
  private L: Lane;
  /** During a region render, what it takes from the whole photo. */
  private inject: Products | null = null;
  private toneAnalysisP: Program;
  private regionProductsSource: WebGLTexture | null = null;
  private regionP: Program;
  private viewSourceP: Program;
  private retouchStandP: Program;
  private resampleP: Program;
  private nearestSampler: WebGLSampler | null = null;
  private linearSampler: WebGLSampler | null = null;
  /**
   * The whole photo's source shrunk to the size it is shown at (darktable's Lanczos3 display
   * scaling, resample.ts): `origin` is the source the render was given, `input` the texture
   * shrunk (after capture sharpening, denoise, lens correction and retouch).
   */
  private fitMade: { origin: WebGLTexture; input: WebGLTexture; fit: Fit; source: Source; target: Target } | null = null;
  private sharpSampler: WebGLSampler | null = null;
  /** A retained copy for effect analysis; the displayed image keeps its sharp source. */
  private viewMade: { input: WebGLTexture; scale: number; source: Source; target: Target } | null = null;
  /** The region of a full-size source last copied out, and the copy (docs/plans/roi.md). */
  private regionMade: { input: WebGLTexture; rect: PixelRect; source: Source; targets: Target[] } | null = null;
  /** Where in the region its per-edit maps are made (region pixels). */
  private regionClip: RegionClips | null = null;
  /** During a live render: the clip a live map is remade in (the view and 2 px), else null. */
  private liveClip: PixelRect | null = null;
  /** The region maps made since the lane's last invalidation, so a live render narrows only a map
   *  whose targets already hold this place around the view. */
  private regionBuilt = new Set<keyof RegionClips>();
  /** A live render narrowed a region map: the next exact render must remake them all. */
  private regionLive = false;
  /** A live render scaled the region's Clarity map made at another amount (clarityScale): exact for
   *  the whole photo, not for a region, whose boundary adds a change at any amount. */
  private regionClarityScaled = false;
  /** A live render showed the preview's Texture or Clarity map in the region instead of remaking
   *  the region's own: everything from Texture on must be made again at the settle. */
  private regionFromPreview = false;
  /** Only the colour cache is swapped while making bounded preview products. */
  private inColorDraft = false;
  /** A live screen render held a detail map made before the drag (Texture's, Clarity's or
   *  Sharpening's, whose own settings were unchanged though an edit before it moved): the settle
   *  remakes it, as its key no longer matches. */
  private mapsHeld = false;
  /** Whether the last screen render was live and narrowed a map, so an exact one is owed. */
  get inexact() { return this.regionLive || this.regionClarityScaled || this.regionFromPreview || this.mapsHeld || this.profiledOwed || this.retouchOwed; }
  /**
   * Whether rendering `recipe` would first bake Film grain's film (a new grain spread: one bake is
   * kept, about a second or more). The develop loop then prepares the frame in steps (prepareFrame),
   * keeping the last frame and its status up, rather than freezing in one render.
   */
  filmBakeOwed(src: Source, recipe: Recipe | null): boolean {
    if (!recipe || recipe.grainType !== 'film' || !this.gpu.hdr) return false;
    const p = filmGrainParams(recipe, src.fullW, src.fullH, 0);
    return !!p && !this.filmGpu?.baked(FilmGrainGpu.filmKey(bakeParams(p), FILM_TILE));
  }
  /** The last region admission decision, for the perf driver: why a zoomed view fell back to the whole photo. */
  regionStat: { admitted: boolean; reach: number; margin: number; visibleShare: number; share: number; kept: boolean; stages: Record<string, number> } | null = null;
  /** Which parts of `inexact` hold, for the perf driver's settle diagnosis. */
  get inexactParts() {
    const parts = { regionLive: this.regionLive, regionClarityScaled: this.regionClarityScaled, regionFromPreview: this.regionFromPreview, mapsHeld: this.mapsHeld, profiledOwed: this.profiledOwed, retouchOwed: this.retouchOwed };
    return (Object.keys(parts) as (keyof typeof parts)[]).filter(k => parts[k]);
  }
  /**
   * A screen render showed a source without its denoise (profiled), which it had no result for
   * yet (a photo just opened, a region just made): the refining render builds it in steps.
   */
  private profiledOwed = false;
  /** A Heal/Clone source edit still shows its last patch while the worker makes the new one. */
  private retouchOwed = false;
  /** This render's denoise (profiled) builds, for the perf driver: sizes made (× the reduction). */
  profiledWork = { builds: 0, cpuMs: 0, sizes: [] as string[] };
  /**
   * Whether the last screen render showed the preview in place of a region it would have had to
   * build (`moving`): render again once the view settles to show the full resolution.
   */
  stoodIn = false;
  /** While a draft screen render runs: the smaller target it draws into instead of the canvas. */
  private draftTarget: Target | null = null;
  private develop: Program;
  private dehazeP: Program;
  private extract: Program;
  private teqMask: Program;
  private shadowMap?: ShadowMap;
  private sampleP: Program;
  /** The point curve's lookup table, re-uploaded only when the curve changes. */
  private curveData: number[] | null = null;
  private curveKey = '';
  /** Look LUTs on the GPU, by LUT id; a few are kept so the stock tiles do not re-upload. */
  private lutTex: Lru<WebGLTexture>;
  private blurP: Program;
  private down: Program;
  private chains: Lru<Chain>;
  private llCurve: Program;
  private llReduce: Program;
  private llCollapse: Program;
  private llCollapseLog: Program;
  private llBoundary: Program;
  private llKeep: Program;
  private eqP: Program;
  private foldP: Program;
  private csP: Program;
  private usmP: Program;
  private scanUsmP: Program;
  private ceP: Program;
  /** The equalizer's LUTs for the latest few settings (a look's and the photo's instances alternate). */
  private ceLuts = new Map<string, ColorEqLuts>();
  private outs: Lru<Target>;
  private store: number;
  private noiseP: Program;
  /** Film grain (filmgrain.ts): its passes, the developed frames it reads (live and exact, so a
   *  live frame drawn between an exact build's steps does not change what the build reads), its
   *  change at every output pixel (two, so a build abandoned part way leaves the last one whole)
   *  and what the last finished one was made from: `key` everything the frame depends on, `held`
   *  what a live frame may still show it for (the same photo, view, size and grain). */
  private filmGpu: FilmGrainGpu | null = null;
  private filmShown: { live: Target | null; exact: Target | null; still: Target | null } = { live: null, exact: null, still: null };
  private filmDeltas: Target[] = [];
  private filmFormats = new WeakMap<Target, string>();
  /** The change for a render into a target (an export, a thumbnail): made each time, not kept. */
  private filmStill: Target | null = null;
  /** The screen's last Film grain change: its key, what a live frame may show it for (`held`), and
   * its grain's radius and filter energy, to rescale it while Size or Softness is dragged. */
  private filmMade: { key: string; held: string; out: Target; radius: number; energy: number } | null = null;
  /** What the exact lane's developed frame (filmShown.exact) holds, so the settle's last render reuses it. */
  private filmShownKey: string | null = null;
  private denoiser: ProfiledDenoiser | null = null;
  private strander: StrandDetailGpu | null = null;
  private lensP: Program;
  /** Each spot's last result, so moving one spot does not heal the others again. */
  private retouchCache = new RetouchCache();
  private retouchAsync: { worker: Worker; onDone: () => void; job: { id: number; src: Source; spots: string; list: RetouchSpot[]; removeKey: string; k: number; region: Roi; lane: Lane; released: boolean } | null } | null = null;
  private retouchJobs = 0;
  private retouchFbo: WebGLFramebuffer | null = null;
  private removalLane: Lane;
  private dehazeGfP: Program;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    void prepareHeal();
    void prepareContrast();
    this.gpu = new Gpu(canvas);
    this.tileCopyP = this.gpu.program(SHADERS.vertex, tileCopyShader);
    this.noiseP = this.gpu.program(SHADERS.vertex, noiseShader);
    this.lensP = this.gpu.program(SHADERS.vertex, SHADERS.lenscorrect);
    this.develop = this.gpu.program(SHADERS.vertex, SHADERS.develop);
    this.dehazeP = this.gpu.program(SHADERS.vertex, SHADERS.dehaze);
    this.dehazeGfP = this.gpu.program(SHADERS.vertex, SHADERS.dehazeGf);
    this.extract = this.gpu.program(SHADERS.vertex, SHADERS.extract);
    this.teqMask = this.gpu.program(SHADERS.vertex, SHADERS.toneeqmask);
    this.toneAnalysisP = this.gpu.program(SHADERS.vertex, SHADERS.toneanalysis);
    const programs: LanePrograms = {
      brush: this.gpu.program(SHADERS.brushVert, SHADERS.brushFrag),
      object: this.gpu.program(SHADERS.vertex, SHADERS.objectFrag),
      refine: this.gpu.program(SHADERS.vertex, SHADERS.maskrefine),
    };
    this.regionP = this.gpu.program(SHADERS.vertex, SHADERS.regionFrag);
    this.viewSourceP = this.gpu.program(SHADERS.vertex, SHADERS.viewsource);
    this.retouchStandP = this.gpu.program(SHADERS.vertex, SHADERS.retouchstand);
    this.resampleP = this.gpu.program(SHADERS.vertex, SHADERS.resample);
    this.whole = new Lane(this.gpu, programs);
    this.region = new Lane(this.gpu, programs);
    this.display = new Lane(this.gpu, programs);
    this.removalLane = new Lane(this.gpu, programs);
    this.L = this.whole;
    this.sampleP = this.gpu.program(SHADERS.vertex, SHADERS.sample);
    this.blurP = this.gpu.program(SHADERS.vertex, SHADERS.blur);
    this.down = this.gpu.program(SHADERS.vertex, SHADERS.down);
    this.store = this.gpu.hdr ? 1 : 0.25;
    this.lutTex = new Lru<WebGLTexture>(10, (t) => this.gpu.gl.deleteTexture(t));
    this.chains = new Lru<Chain>(6, (c) => { c.optics?.dispose(); [...c.levels, c.halTmp, c.glowTmp, c.hA, c.hB, ...(c.teq ?? []), ...(c.teqTmp ? [c.teqTmp] : []), ...(c.teqAtlas ? [c.teqAtlas] : []), ...(c.shadowLevels ? [c.shadowLevels] : []), ...(c.shadowLevels2 ? [c.shadowLevels2] : [])].forEach((t) => this.gpu.free(t)); });
    this.outs = new Lru<Target>(12, (t) => this.gpu.free(t));
    this.llCurve = this.gpu.program(SHADERS.vertex, SHADERS.llcurve);
    this.llReduce = this.gpu.program(SHADERS.vertex, SHADERS.llreduce);
    this.llCollapse = this.gpu.program(SHADERS.vertex, SHADERS.llcollapse);
    this.llCollapseLog = this.gpu.program(SHADERS.vertex, SHADERS.llcollapse.replace('#version 300 es', '#version 300 es\n#define LL_LOG 1'));
    this.llBoundary = this.gpu.program(SHADERS.vertex, SHADERS.llboundary);
    this.llKeep = this.gpu.program(SHADERS.vertex, SHADERS.llkeep);
    this.eqP = this.gpu.program(SHADERS.vertex, SHADERS.eq);
    this.csP = this.gpu.program(SHADERS.vertex, SHADERS.cs);
    this.usmP = this.gpu.program(SHADERS.vertex, SHADERS.usm);
    this.scanUsmP = this.gpu.program(SHADERS.vertex, SHADERS.scanusm);
    this.ceP = this.gpu.program(SHADERS.vertex, SHADERS.ce);
    // Full-size pyramids are large: keep only the latest two sizes (preview and full resolution).
    this.foldP = this.gpu.program(SHADERS.vertex, SHADERS.maskFold);
  }

  get maxTextureSize() { return this.gpu.maxTextureSize; }

  /** A fence after the last screen render, to tell when the GPU has finished it. */
  private fence: WebGLSync | null = null;

  /**
   * Whether the GPU has finished the last screen render. Rendering again before
   * then only queues more work, so a slider drag falls further and further behind.
   */
  idle(): boolean {
    if (!this.fence) return true;
    const gl = this.gpu.gl;
    if (gl.getSyncParameter(this.fence, gl.SYNC_STATUS) !== gl.SIGNALED) return false;
    gl.deleteSync(this.fence);
    this.fence = null;
    return true;
  }

  /**
   * Draw the finished frame onto the canvas and fence it for `idle`, or, inside a draft render,
   * into the draft's smaller target, which the draft then scales onto the canvas.
   */
  private toScreen(program: Program, w: number, h: number) {
    const g = this.gpu;
    if (this.draftTarget) {
      g.draw(program, this.draftTarget, w, h, false);
      return;
    }
    g.draw(program, null, w, h, true);
    this.fenceWork();
  }

  /** Include a presentation-only draw/copy in the same GPU backpressure as a developed frame. */
  fencePresentation() { this.fenceWork(); }

  private fenceWork() {
    const g = this.gpu;
    if (this.fence) g.gl.deleteSync(this.fence);
    this.fence = g.gl.fenceSync(g.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    g.gl.flush();
  }

  /** Upload decoded half-float pixels. */
  sourceFromHalf(img: HalfImage): Source {
    const gl = this.gpu.gl;
    const tex = gl.createTexture()!;
    this.gpu.scratch();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, img.width, img.height, 0, gl.RGBA, gl.HALF_FLOAT, img.data);
    const mips = this.gpu.hdr;
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    this.gpu.params(mips);
    return { denoised: img.denoised ? this.sourceFromHalf({ ...img, data: img.denoised, denoised: undefined }).tex : undefined, tex, w: img.width, h: img.height, mode: img.mode, white: img.white, lens: img.lens, camera: img.camera, frame: img.frame, fullW: img.fullWidth, fullH: img.fullHeight };
  }

  /** Upload an sRGB image (a thumbnail), shot for `white` (a RAW's camera preview) or D65. */
  sourceFromImage(img: TexImageSource, w: number, h: number, white: Xy | null = null): Source {
    const gl = this.gpu.gl;
    const tex = gl.createTexture()!;
    this.gpu.scratch();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.gpu.params(true);
    return { tex, w, h, mode: InputMode.DisplayEncoded, white, fullW: w, fullH: h };
  }

  /**
   * Ahead of a Dehaze drag on `src`: measure haze removal's ambient light, which depends on the
   * source and not on the strength (dehazeAmbient keeps it per source). The first drag paid this
   * (a read back from the GPU, 20–90 ms) in its first frame. A products render with no filter that
   * needs the dehazed photo measures only that, as a region render's whole-photo products do.
   */
  measureAhead(src: Source, recipe: Recipe) {
    if (!this.gpu.hdr || !this.gpu.float32) return;
    const t = this.gpu.target(16, 16, false);
    const r: Recipe = { ...recipe, dehaze: recipe.dehaze || 10, texture: 0, clarity: 0, masks: [] };
    // Measured on what the screen develops: the source shrunk for Fit, when it is.
    const fit = this.fitMade?.origin === src.tex ? this.fitMade.fit : undefined;
    try { this.render(src, r, { target: t, width: src.w, height: src.h, seed: 1, products: {}, fit }); } finally { this.gpu.free(t); }
  }

  /**
   * Ahead of a first Texture or Dehaze drag on `src` (the whole photo): steps that each make one
   * of the working targets that drag's first frame would make (Gpu.reserve), the ones the whole
   * lane doesn't already hold at the source's size. Run one per idle moment: made all at once
   * they block the main thread ~75 ms, and in the drag's first frame they froze it 100–240 ms.
   * They hold ~320 MB of GPU memory at a 1664 × 1111 preview, which that drag would make anyway.
   */
  prepareSteps(src: Source): (() => void)[] {
    const g = this.gpu;
    if (!g.hdr || !g.float32) { g.freeSpares(); return []; }
    // At the size the screen develops: the source shrunk for Fit, when it is.
    const { w, h } = this.fitMade?.origin === src.tex ? this.fitMade.source : src;
    const L = this.whole;
    const wanted: SpareSpec[] = [];
    const add = (n: number, precise: boolean, single: boolean | 'rg') => {
      for (let i = 0; i < n; i++) wanted.push([w, h, true, precise, single]);
    };
    // Zoomed in (a region shown at full resolution), a drag develops the region, not the
    // Fit-size photo, so the Fit-size targets (13 RGBA32F, ~360 MiB on a 20 MP photo) would only
    // add to the memory macOS counts against the page and kills it for above 8 GB (issue #3).
    // keepSpares frees them; they are made again while idle once the view is back at Fit
    // (zooming out frees the region).
    const fit = !this.regionMade;
    // dehazeTargets: six RGBA and three one-channel, 32-bit.
    if (fit && (!L.dh || L.dh.w !== w || L.dh.h !== h)) { add(6, true, false); add(3, true, true); }
    // eqTargets (two RGBA, four one-channel), the coarse capture (two RG) and the photo's
    // boundary (one RG), as a screen render's textureMap makes them.
    const eqFits = !!L.eq && L.eq.w === w && L.eq.h === h;
    if (fit && !eqFits) { add(2, g.float32, false); add(4, g.float32, true); }
    if (fit && (!eqFits || !L.eq!.coarse)) add(2, true, 'rg');
    const b = L.textureBoundaries.get(-1);
    if (fit && (!b || b.target.w !== w || b.target.h !== h)) add(1, true, 'rg');
    // Colour's live analysis and its exact preview/regional targets, one allocation per
    // idle step. They are the buffers a cold activation/release would otherwise make at once.
    if (fit && (!L.ce || L.ce.w !== w || L.ce.h !== h)) add(5, true, false);
    const ratio = Math.min(1, LIVE_ANALYSIS_EDGE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * ratio)), ch = Math.max(1, Math.round(h * ratio));
    if (!L.ceDraft?.ce || L.ceDraft.ce.w !== cw || L.ceDraft.ce.h !== ch)
      for (let i = 0; i < 5; i++) wanted.push([cw, ch, true, true, false]);
    if (!L.ceDelta || L.ceDelta.w !== cw || L.ceDelta.h !== ch) wanted.push([cw, ch, true, true, false]);
    if (!L.dhLive || L.dhLive.w !== cw || L.dhLive.h !== ch) {
      for (let i = 0; i < 6; i++) wanted.push([cw, ch, true, true, false]);
      for (let i = 0; i < 3; i++) wanted.push([cw, ch, true, true, true]);
    }
    for (const [region, lane] of [[this.regionMade?.source, this.region], [this.viewMade?.source, this.display]] as const) {
      const ce = lane.ce;
      if (region && (!ce || ce.w !== region.w || ce.h !== region.h))
        for (let i = 0; i < 5; i++) wanted.push([region.w, region.h, true, true, false]);
    }
    return g.keepSpares(wanted).map((s) => () => g.reserve(...s));
  }

  /**
   * Free what is kept only to make the next drag start faster: the targets reserved ahead
   * (prepareSteps) and denoise (profiled)'s working images. For when texture memory is past the
   * develop loop's budget (PREPARE_BUDGET_BYTES): nothing on screen depends on them.
   */
  relieveMemory() {
    this.gpu.freeSpares();
    this.denoiser?.dispose();
    this.strander?.dispose();
  }

  release(src: Source | null | undefined) {
    if (!src) return;
    if (this.captureOwner?.tex === src.tex) this.clearCaptureCache();
    if (this.viewMade?.input === src.tex) this.freeViewSource();
    if (this.fitMade?.origin === src.tex || this.fitMade?.input === src.tex) this.freeFitSource();
    this.gpu.gl.deleteTexture(src.tex);
    if (src.denoised) this.gpu.gl.deleteTexture(src.denoised);
    this.eachLane(() => {
      const prof = this.L.profMade;
      if (prof && (prof.input === src.tex || prof.input === src.denoised || prof.input === this.L.noiseMade?.out.tex && this.L.noiseMade.input === src.tex)) { this.gpu.free(prof.out); this.L.profMade = null; }
      if (this.L.noiseMade?.input === src.tex) { this.gpu.free(this.L.noiseMade.out); this.L.noiseMade = null; }
      if (this.L.dh?.input === src.tex || this.L.dhLive?.input === src.tex || this.L.dhMasked.some((d) => d.input === src.tex)) this.freeDehaze();
      if (this.L.dhAmbient?.input === src.tex) this.L.dhAmbient = null;
      const fs = this.L.filmStructMade;
      if (fs && [src.tex, src.denoised, this.L.noiseMade?.out.tex, this.L.profMade?.out.tex, this.L.lensMade?.out.tex, this.L.retouchMade?.out.tex].includes(fs.input)) { this.gpu.free(fs.out); this.L.filmStructMade = null; }
      const su = this.L.scanUsmMade;
      if (su && [src.tex, src.denoised, this.L.noiseMade?.out.tex, this.L.profMade?.out.tex, this.L.lensMade?.out.tex, this.L.retouchMade?.out.tex].includes(su.input)) { this.gpu.free(su.out); this.L.scanUsmMade = null; }
      const fd = this.L.filmDevMade;
      if (fd && (fd.input === src.tex || fd.input === this.L.lensMade?.out.tex || fd.input === this.L.retouchMade?.out.tex)) { this.gpu.free(fd.out); this.L.filmDevMade = null; }
      if (this.L.lensMade?.input === src.tex) { this.gpu.free(this.L.lensMade.out); this.L.lensMade = null; }
      if (this.L.retouchMade?.input === src.tex) { this.gpu.free(this.L.retouchMade.out); this.L.retouchMade = null; }
    });
    if (this.retouchAsync?.job?.src.tex === src.tex) this.retouchAsync.job.released = true;
    if (this.regionMade?.input === src.tex) this.freeRegion();
    if (src.capture) this.gpu.gl.deleteTexture(src.capture.clip);
  }

  /** Run `f` once with each lane in use, then go back to the lane that was. */
  private eachLane(f: () => void) {
    const was = this.L;
    try {
      for (const lane of [this.whole, this.region, this.display, this.removalLane]) {
        this.L = lane;
        f();
      }
    } finally {
      this.L = was;
    }
  }

  /** Free every working target the lane in use holds (its caches go with them). */
  private freeLaneTargets() {
    const g = this.gpu;
    const L = this.L;
    if (this.retouchAsync?.job?.lane === L) this.retouchAsync.job.released = true;
    for (const b of L.clarityBoundaries.values()) { b.levels.forEach(t => g.free(t)); if (b.base) g.free(b.base); }
    L.clarityBoundaries.clear();
    for (const b of L.textureBoundaries.values()) g.free(b.target);
    L.textureBoundaries.clear();
    this.freeDehaze();
    L.dhAmbient = null;
    if (L.noiseMade) g.free(L.noiseMade.out);
    if (L.profMade) g.free(L.profMade.out);
    if (L.lensMade) g.free(L.lensMade.out);
    if (L.filmDevMade) g.free(L.filmDevMade.out);
    if (L.filmStructMade) g.free(L.filmStructMade.out);
    if (L.scanUsmMade) g.free(L.scanUsmMade.out);
    if (L.retouchMade) g.free(L.retouchMade.out);
    if (L.csOut) g.free(L.csOut);
    this.freeEq();
    if (L.usm) [L.usm.a, L.usm.b].forEach((t) => g.free(t));
    if (L.printGroup) g.freePair(L.printGroup.t);
    L.printGroup = L.printMade = null;
    if (L.ce) { g.freePair(L.ce.pair); L.ce.t.forEach((t) => g.free(t)); }
    L.ceTiles?.release(); L.usmTiles?.release(); L.textureTiles?.release();
    if (L.ceDraft?.ce) { g.freePair(L.ceDraft.ce.pair); L.ceDraft.ce.t.forEach((t) => g.free(t)); }
    L.ceDraft = null;
    if (L.ceDelta) g.free(L.ceDelta);
    if (L.ceDisplayDelta) g.free(L.ceDisplayDelta);
    L.ceDisplayDelta = L.ceDisplayDeltaMade = null;
    L.ceDelta = L.ceDeltaMade = null;
    L.lls.clear();
    L.adaptiveTone?.dispose(); L.adaptiveTone = null;
    L.refiner.release();
    L.stack.release();
    L.brushes.reset();
    L.objects.reset();
    L.noiseMade = L.profMade = L.lensMade = L.filmDevMade = L.filmStructMade = L.scanUsmMade = L.retouchMade = L.eq = L.usm = L.ce = null;
    L.csOut = null;
    L.csMade = L.eqMade = L.eqPhoto = L.usmMade = L.ceMade = L.ceScene = L.ceLookMade = L.llMade = L.refineMade = null;
  }

  private freeDehazeTargets(d: DehazeTargets) {
    [d.I, d.r1, d.r2, d.s1, d.s2, d.g0, d.g1, d.g2, d.F].forEach((t) => this.gpu.free(t));
    [d.split, d.guide].forEach((t) => this.gpu.freePair(t));
  }

  private freeDehaze() {
    this.L.dehazeTiles.forEach(t => t.release()); this.L.dehazeTiled = null;
    if (this.L.dh) this.freeDehazeTargets(this.L.dh);
    if (this.L.dhLive) this.freeDehazeTargets(this.L.dhLive);
    this.L.dhMasked.forEach((d) => this.freeDehazeTargets(d));
    this.L.dh = null;
    this.L.dhLive = null;
    this.L.dhMasked = [];
    if (this.L.dhStandIn) this.gpu.free(this.L.dhStandIn);
    this.L.dhStandIn = null;
  }

  /** An instance's working images at w × h, kept if they already have that size. */
  private dehazeTargets(d: DehazeTargets | undefined | null, w: number, h: number): DehazeTargets {
    if (d && d.w === w && d.h === h) return d;
    if (d) this.freeDehazeTargets(d);
    const g = this.gpu;
    const rgba = () => g.target(w, h, true, true);
    const one = () => g.target(w, h, true, true, true);
    const [I, s1, s2, g0, g1, F] = [rgba(), rgba(), rgba(), rgba(), rgba(), rgba()];
    const [r1, r2, g2] = [one(), one(), one()];
    return { w, h, input: null, inputKey: '', guideKey: '', abKey: '', foldKey: '', I, r1, r2, s1, s2, g0, g1, g2, F, split: g.group([s1, s2, r1]), guide: g.group([g0, g1, g2]) };
  }

  /** One step of the haze removal passes (dehazegf.frag) at the source's size. */
  private dehazeStep(w: number, h: number, mode: number, to: Target, tex: Partial<Record<'I' | 'A' | 'B' | 'C' | 'D', WebGLTexture>>, extra: Uniforms = {}) {
    const g = this.gpu;
    // Every input unit is bound, unused ones to black: a target left bound would be a feedback loop.
    (['I', 'A', 'B', 'C', 'D'] as const).forEach((k, unit) => g.bind(unit, tex[k] ?? g.blackTexture));
    this.dehazeGfP.set({ uI: 0, uA: 1, uB: 2, uC: 3, uD: 4, uPrevTail: 5, uPrevSplit: 0, uPrevRect: [0, 0, 1, 1], uDir: [1, 0], uMin: 0, uEps: SQRT_EPS * SQRT_EPS, uPrevOn: 0, uWeighted: 0, uGfScale: 1, ...extra, uMode: mode });
    g.draw(this.dehazeGfP, to, w, h);
  }

  /**
   * darktable's ambient light and maximum depth of an instance's input, measured at most
   * ANALYSIS_MAX pixels across (darktable's darkroom takes them from its small preview pipe), so
   * the preview and an export see the same values. The input is the source's (dehaze.frag),
   * through `prev`, the instances before it (none for the photo's own).
   */
  private dehazeMeasure(src: Source, u: Uniforms, prev: Target | null) {
    const g = this.gpu;
    const gl = g.gl;
    const scale = Math.min(1, ANALYSIS_MAX / Math.max(src.w, src.h));
    const aw = Math.max(1, Math.round(src.w * scale)), ah = Math.max(1, Math.round(src.h * scale));
    const t = g.target(aw, ah, true, true);
    const t2 = prev ? g.target(aw, ah, true, true) : null;
    try {
      g.bind(0, src.tex);
      this.dehazeP.set({ ...u, uSrc: 0, uInputRect: [0, 0, 1, 1] });
      g.draw(this.dehazeP, t, aw, ah);
      if (t2) this.dehazeStep(aw, ah, 9, t2, { I: t.tex, A: prev!.tex });
      const px = new Float32Array(aw * ah * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, (t2 ?? t).fbo);
      gl.readPixels(0, 0, aw, ah, gl.RGBA, gl.FLOAT, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return ambientLight(px, aw, ah, windows(aw / src.fullW).w1);
    } finally {
      g.free(t);
      if (t2) g.free(t2);
    }
  }

  /** The photo's ambient light and depth, kept per source. */
  private dehazeAmbient(src: Source, u: Uniforms) {
    // A region takes the whole photo's, as darktable's full pipe takes the preview pipe's.
    if (this.inject?.ambient) return this.inject.ambient;
    const key = `${src.w}x${src.h}|${pick(u, ['uInputMode', 'uToWorking', 'uSigN'])}`;
    if (this.L.dhAmbient?.input === src.tex && this.L.dhAmbient.key === key) return this.L.dhAmbient;
    this.L.dhAmbient = { input: src.tex, key, ...this.dehazeMeasure(src, u, null) };
    return this.L.dhAmbient;
  }

  /**
   * An instance's transmission, from its input in d.I: the guide's means when `guideKey`
   * changes, then darktable's transition map and guided filter when A0 or the strength's sign
   * change. Leaves the filter's mean a (rgb) and b in d.s1, for a strength of ±1: the fold (mode
   * 7, uGfScale) scales them to the instance's strength, so dragging Dehaze redoes one pass, not
   * ten. That is exact: with s = σk (σ the sign, k ≥ 0), 1 - s·m = (1 - k) + k(1 - σm), the box
   * maximum and minimum commute with that increasing map, and the guided filter is linear in its
   * input and keeps constants, so its output is (1 - k) + k times its output for strength σ.
   */


  private *dehazeTransmissionSteps(d: DehazeTargets, src: Source, A0: number[], strength: number, guideKey: string): Generator<void> {
    const { w, h } = d;
    const { w1, w2 } = windows(pxScale(src));
    const sign = Math.sign(strength);
    const step = (mode: number, to: Target, tex: Partial<Record<'I' | 'A' | 'B' | 'C' | 'D', WebGLTexture>>, extra: Uniforms = {}) =>
      this.dehazeStep(w, h, mode, to, tex, { uW: w2, uA0: A0, uStrength: sign, ...extra });
    yield;
    if (d.guideKey !== guideKey) {
      // The guide's means: along rows, then columns.
      step(3, d.split, { I: d.I.tex });
    yield;
      step(4, d.guide, { A: d.s1.tex, B: d.s2.tex, C: d.r1.tex }, { uDir: [0, 1] });
    yield;
      d.guideKey = guideKey;
      d.abKey = '';
    }
    const abKey = JSON.stringify([A0, sign]);
    if (d.abKey === abKey) return;
    d.maskKey = undefined;
    // The transition map, its box maximum then box minimum (radius w1).
    step(1, d.r1, { I: d.I.tex }, { uW: w1 });
    yield;
    step(2, d.r2, { A: d.r1.tex }, { uW: w1, uDir: [0, 1] });
    yield;
    step(2, d.r1, { A: d.r2.tex }, { uW: w1, uMin: 1 });
    yield;
    step(2, d.r2, { A: d.r1.tex }, { uW: w1, uMin: 1, uDir: [0, 1] });
    yield;
    // The guided filter (radius w2): means of t and t × guide, a and b, then their means.
    step(5, d.s1, { I: d.I.tex, A: d.r2.tex });
    yield;
    step(4, d.s2, { A: d.s1.tex }, { uDir: [0, 1] });
    yield;
    step(6, d.s1, { A: d.s2.tex, B: d.g0.tex, C: d.g1.tex, D: d.g2.tex });
    yield;
    step(4, d.s2, { A: d.s1.tex });
    yield;
    step(4, d.s1, { A: d.s2.tex }, { uDir: [0, 1] });
    yield;
    d.abKey = abKey;
  }

  /**
   * Whether dehazeMap would redo at most each instance's fold (one pass): its input, guide's
   * means and transmission are made for these settings. A live region render that would remake
   * more shows the preview's map instead. Mirrors dehazeMap's keys.
   */
  private dehazeFoldsOnly(src: Source, u: Uniforms, photoOn: boolean, masked: { strength: number; key: string }[]): boolean {
    const d0 = this.L.dh;
    const inputKey = `${pick(u, ['uInputMode', 'uToWorking', 'uSigN'])}`;
    if (!d0 || d0.w !== src.w || d0.h !== src.h || d0.input !== src.tex || d0.inputKey !== inputKey) return false;
    let chain = inputKey;
    if (photoOn) {
      const { A0, distanceMax } = this.dehazeAmbient(src, u);
      const strength = u.uDehazeStrength as number;
      if (d0.guideKey !== inputKey || d0.abKey !== JSON.stringify([A0, Math.sign(strength)])) return false;
      chain += `|${JSON.stringify([A0, strength, minTransmission(u.uDehazeDistance as number, distanceMax)])}`;
    }
    return masked.every((m, k) => {
      const d = this.L.dhMasked[k];
      const before = chain;
      chain += `|${m.key}`;
      if (!d || d.w !== src.w || d.h !== src.h || d.input !== src.tex) return false;
      if (d.foldKey === chain) return true;
      return d.ambient?.key === before && d.guideKey === before && d.abKey === JSON.stringify([d.ambient.A0, Math.sign(m.strength)]);
    });
  }

  /**
   * Haze removal over the whole source: the photo's instance (darktable's hazeremoval, before
   * exposure), then each mask's masked instance, each on its own input (the source through the
   * instances before it), with its own ambient light, transition map and guided filter, blended
   * normally by its mask. Every instance is per-pixel affine (x to αx + β), so all of them fold
   * into one texture of (β, α), which the develop pass applies. `maskTap(slot, prev, to)` draws
   * mask `slot`'s value at its instance's input into `to` (refining it there first if it has
   * Refine settings). Sets uDehazeOn and uDehazeKey (what the result depends on) in `u`.
   */


  private *dehazeMapSteps(src: Source, u: Uniforms, photoOn: boolean, masked: DehazeMask[], maskTap: (slot: number, prev: Target | null, to: Target) => void): Generator<void, WebGLTexture> {
    const g = this.gpu;
    const { w, h } = src;
    if (!src.roi && w * h > this.spatialTilePixels) {
      const key = `${w}x${h}|${pick(u, ['uInputMode', 'uToWorking', 'uSigN', 'uDehazeStrength', 'uDehazeDistance'])}|${photoOn}|${JSON.stringify(masked)}`;
      if (this.L.dehazeTiled?.input !== src.tex || this.L.dehazeTiled.key !== key) {
        const out = yield* this.dehazeTileSteps(src, u, photoOn, masked, maskTap);
        this.L.dehazeTiled = { input: src.tex, key, out };
      }
      u.uDehazeOn = 1; u.uDehazeKey = hashKey(key);
      return this.L.dehazeTiled.out.tex;
    }
    if (!this.L.dh || this.L.dh.w !== w || this.L.dh.h !== h) {
      yield* this.reserveSteps([...Array.from({ length: 6 }, (): SpareSpec => [w, h, true, true, false]),
        ...Array.from({ length: 3 }, (): SpareSpec => [w, h, true, true, true])]);
    }
    const d0 = (this.L.dh = this.dehazeTargets(this.L.dh, w, h));
    const inputKey = `${pick(u, ['uInputMode', 'uToWorking', 'uSigN'])}`;
    if (d0.input !== src.tex || d0.inputKey !== inputKey) {
      // The module's input: the source after the input stage.
      g.bind(0, src.tex);
      this.dehazeP.set({ ...u, uSrc: 0, uInputRect: [0, 0, 1, 1] });
      g.draw(this.dehazeP, d0.I, w, h);
    yield;
      d0.input = src.tex;
      d0.inputKey = inputKey;
      d0.guideKey = '';
      d0.foldKey = '';
    }
    const distance = u.uDehazeDistance as number;
    let prev: Target | null = null;
    let chain = inputKey;
    if (photoOn) {
      const { A0, distanceMax } = this.dehazeAmbient(src, u);
      const strength = u.uDehazeStrength as number;
      yield* this.dehazeTransmissionSteps(d0, src, A0, strength, inputKey);
      const tMin = minTransmission(distance, distanceMax);
      chain += `|${JSON.stringify([A0, strength, tMin])}`;
      if (d0.foldKey !== chain) {
        this.dehazeStep(w, h, 7, d0.F, { I: d0.I.tex, B: d0.s1.tex }, { uA0: A0, uTmin: tMin, uGfScale: Math.abs(strength) });
    yield;
        d0.foldKey = chain;
      }
      prev = d0.F;
    }
    for (const [k, m] of masked.entries()) {
      const d = (this.L.dhMasked[k] = this.dehazeTargets(this.L.dhMasked[k], w, h));
      const before = chain;
      chain += `|${m.key}`;
      if (d.input === src.tex && d.foldKey === chain) {
        prev = d.F;
        continue;
      }
      // Its input: the source through the instances before it.
      const sameInput = d.input === src.tex && d.inputKey === before;
      if (!sameInput) {
        this.dehazeStep(w, h, 8, d.I, { I: d0.I.tex, A: prev?.tex }, { uPrevOn: prev ? 1 : 0 });
        d.inputKey = before;
        d.guideKey = '';
        d.maskKey = undefined;
        yield;
      }
      // Its ambient light depends on its input, not on its strength.
      if (d.input !== src.tex || d.ambient?.key !== before) d.ambient = { key: before, ...(this.inject?.maskedAmbient?.get(m.slot) ?? this.dehazeMeasure(src, u, prev)) };
      const { A0, distanceMax } = d.ambient;
      yield* this.dehazeTransmissionSteps(d, src, A0, m.strength, before);
      const tMin = minTransmission(distance, distanceMax);
      // The mask's value at this input, into r1 (free once the filter is done).
      const maskKey = `${before}|${m.maskKey}`;
      if (d.maskKey !== maskKey) {
        maskTap(m.slot, prev, d.r1);
        d.maskKey = maskKey;
      }
      this.dehazeStep(w, h, 7, d.F, { I: d.I.tex, A: prev?.tex, B: d.s1.tex, C: d.r1.tex }, { uA0: A0, uTmin: tMin, uPrevOn: prev ? 1 : 0, uWeighted: 1, uGfScale: Math.abs(m.strength) });
    yield;
      d.input = src.tex;
      d.foldKey = chain;
      prev = d.F;
    }
    this.L.dhMasked.splice(masked.length).forEach((d) => this.freeDehazeTargets(d));
    u.uDehazeOn = prev ? 1 : 0;
    // A hash: uniforms hold numbers. The map keys pick it up.
    u.uDehazeKey = hashKey(chain);
    return prev ? (prev as Target).tex : g.blackTexture;
  }

  /** Each full-density affine instance reads the preceding one, with bounded filter scratch. */
  private *dehazeTileSteps(src: Source, u: Uniforms, photoOn: boolean, masked: DehazeMask[], maskTap: (slot: number, prev: Target | null, to: Target) => void): Generator<void, Target> {
    const L = this.L, g = this.gpu, clip = g.clip;
    L.dehazeTiled = null; L.dehazeTiles.forEach(t => t.release());
    let scratch: DehazeTargets | null = null, previous: Target | null = null, complete = false;
    const { w1, w2 } = windows(pxScale(src));
    const instances = [...(photoOn ? [{ slot: -1, strength: u.uDehazeStrength as number }] : []), ...masked];
    try {
      g.clip = null;
      for (const [index, instance] of instances.entries()) {
        const prev: Target | null = previous;
        const ambient: { A0: [number, number, number]; distanceMax: number } = instance.slot < 0 ? this.dehazeAmbient(src, u)
          : this.inject?.maskedAmbient?.get(instance.slot) ?? this.dehazeMeasure(src, u, prev);
        const tiles = L.dehazeTiles[index] ??= new SpatialTiles(g, this.tileCopyP);
        previous = yield* tiles.render(src.w, src.h, 2 * w1 + 3 * w2, Math.min(SPATIAL_TILE_CORE, Math.floor(Math.sqrt(this.spatialTilePixels))), 'rgba',
          function* (this: Engine, tile: Tile): Generator<void, Target> {
            const d = scratch = this.dehazeTargets(scratch, tile.pw, tile.ph);
            const rect = [tile.px / src.w, tile.py / src.h, tile.pw / src.w, tile.ph / src.h];
            g.bind(0, src.tex);
            this.dehazeP.set({ ...u, uSrc: 0, uInputRect: rect });
            g.draw(this.dehazeP, prev ? d.F : d.I, d.w, d.h);
            yield;
            const prevUniforms = { uPrevOn: prev ? 1 : 0, uPrevSplit: prev?.blue ? 1 : 0, uPrevRect: rect };
            if (prev) {
              g.bind(5, prev.blue?.tex ?? g.blackTexture);
              this.dehazeStep(d.w, d.h, 8, d.I, { I: d.F.tex, A: prev.tex }, prevUniforms);
              yield;
            }
            // The source/full ratio remains the whole photo's, not the tile's dimensions.
            const local = { ...src, w: d.w, h: d.h, roi: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } };
            d.guideKey = d.abKey = '';
            yield* this.dehazeTransmissionSteps(d, local, ambient.A0, instance.strength, `${index}:${tile.px}:${tile.py}`);
            if (instance.slot >= 0) {
              d.r1.area = { x: tile.px, y: tile.py, w: d.w, h: d.h, fullW: src.w, fullH: src.h };
              maskTap(instance.slot, prev, d.r1);
            }
            g.bind(5, prev?.blue?.tex ?? g.blackTexture);
            this.dehazeStep(d.w, d.h, 7, d.F, { I: d.I.tex, A: prev?.tex, B: d.s1.tex, C: d.r1.tex }, {
              ...prevUniforms, uA0: ambient.A0, uTmin: minTransmission(u.uDehazeDistance as number, ambient.distanceMax),
              uGfScale: Math.abs(instance.strength), uWeighted: instance.slot >= 0 ? 1 : 0,
            });
            yield;
            return d.F;
          }.bind(this));
        if (index) L.dehazeTiles[index - 1].release();
      }
      complete = true;
      return previous!;
    } finally {
      if (scratch) this.freeDehazeTargets(scratch);
      g.clip = clip;
      if (!complete) L.dehazeTiles.forEach(t => t.release());
    }
  }

  /** Give a RAW source its capture sharpening data: the radius, the camera matrix and the clip mask at the source's size. */
  attachCapture(src: Source, radius: number, toCam: number[], mask: Uint8Array) {
    if (this.captureOwner?.tex === src.tex) this.clearCaptureCache();
    const gl = this.gpu.gl;
    const clip = gl.createTexture()!;
    this.gpu.scratch();
    gl.bindTexture(gl.TEXTURE_2D, clip);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const pixels = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) pixels[i] = mask[i] ? 255 : 0;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, src.w, src.h, 0, gl.RED, gl.UNSIGNED_BYTE, pixels);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.gpu.params(false);
    if (src.capture) gl.deleteTexture(src.capture.clip);
    src.capture = { radius, toCam, clip };
    if (this.viewMade?.input === src.tex) this.freeViewSource();
    // A region copied before this asynchronous metadata arrived has no clip mask.
    // Replacing metadata must also discard its previous capture result.
    if (this.regionMade?.input === src.tex) this.freeRegion();
  }

  /**
   * RawTherapee's capture sharpening of a RAW source: a texture of the source
   * with its luminance deconvolved, kept until the source or iterations change.
   */
  private *captureSteps(src: Source, iterations: number, lane: Pick<Lane, 'csMade' | 'csOut'>): Generator<void, WebGLTexture> {
    const work = this.captureWork, start = performance.now();
    const steps = this.captureBuildSteps(src, iterations, lane);
    let count = 0;
    try {
      while (true) {
        const t = performance.now(), next = steps.next();
        work.cpuMs += performance.now() - t;
        if (next.done) { if (count) work.builds++; else work.hits++; return next.value; }
        count++; work.steps++;
        if (lane === this.fullCapture) this.capturePasses = count;
        yield;
      }
    } finally {
      steps.return(src.tex);
      if (count) work.elapsedMs += performance.now() - start;
    }
  }

  private *captureBuildSteps(src: Source, iterations: number, lane: Pick<Lane, 'csMade' | 'csOut'>): Generator<void, WebGLTexture> {
    const g = this.gpu;
    const gl = g.gl;
    const cap = src.capture!;
    const made = lane.csMade;
    // Metadata can change while noise reduction keeps the same derived texture.
    const sameInput = made?.tex === src.tex && made.capture === cap;
    if (lane.csOut && sameInput && made.iterations === iterations && lane.csOut.w === src.w && lane.csOut.h === src.h) return lane.csOut.tex;
    const { w, h } = src;
    // The radius is in sensor pixels; a smaller texture (a preview) sees it smaller.
    const sigma = cap.radius * pxScale(src);
    const kernel = kernelFor(sigma);
    const border = borderFor(sigma, iterations);
    const tiles = [Math.max(1, Math.ceil((w - 2 * border) / TILE)), Math.max(1, Math.ceil((h - 2 * border) / TILE))];
    const scratch: Target[] = [];
    const one = () => { const t = g.target(w, h, true, true, true); scratch.push(t); return t; };
    // Regional capture inherits the threshold measured over the whole source.
    if (!src.roi && !sameInput) cap.threshold = undefined;
    if (lane.csOut && (lane.csOut.w !== w || lane.csOut.h !== h || !sameInput || made.iterations !== iterations)) {
      g.free(lane.csOut);
      lane.csOut = null;
    }
    const out = (lane.csOut ??= g.target(w, h, true));
    let complete = false;
    try {
    yield;
    const Y = one(); yield;
    const L = one(); yield;
    const blend = one(); yield;
    const estA = one(); yield;
    const estB = one(); yield;
    const flags: Target[] = [];
    for (let i = 0; i < 2; i++) { const t = g.target(tiles[0], tiles[1], true); scratch.push(t); flags.push(t); yield; }
    const rows = g.target(tiles[0], h, true, false, true); scratch.push(rows); yield;
    const base = {
      uS: 0, uY: 1, uL: 2, uClip: 3, uEst: 4, uR: 5, uBl: 6, uF: 8,
      uToCam: columnMajor([cap.toCam.slice(0, 3), cap.toCam.slice(3, 6), cap.toCam.slice(6, 9)] as Mat3), uK: kernel.weights.flat(), uKHalf: kernel.half, uBorder: border, uTiles: tiles,
    };
    const step = (mode: number, to: Target, tex: Partial<Record<'S' | 'Y' | 'L' | 'Clip' | 'Est' | 'R' | 'Bl' | 'F', WebGLTexture>>, extra = {}) => {
      // Every unit the program reads gets bound, the unused ones to black: a target
      // still bound from an earlier step would be a feedback loop.
      const units = { S: 0, Y: 1, L: 2, Clip: 3, Est: 4, R: 5, Bl: 6, F: 8 } as const;
      // The source is always bound: the shader takes the working images' size from it.
      const all = { S: src.tex, ...tex };
      for (const [k, unit] of Object.entries(units)) g.bind(unit, all[k as keyof typeof units] ?? g.blackTexture);
      this.csP.set({ ...base, ...extra, uMode: mode });
      g.draw(this.csP, to, to.w, to.h);
    };
    step(0, Y, { S: src.tex });
      yield;
    step(1, L, { S: src.tex });
      yield;
    if (cap.threshold === undefined) cap.threshold = this.measureContrast(L);
      yield;
    // The blend mask, then its 2 px blur: across into estA, down into blend.
    const gk = gaussian1d(2);
    step(2, blend, { L: L.tex, Clip: cap.clip }, { uThreshold: cap.threshold });
      yield;
    step(3, estA, { R: blend.tex }, { uG: gk, uGHalf: (gk.length - 1) / 2, uDir: [1, 0] });
      yield;
    step(3, blend, { R: estA.tex }, { uG: gk, uGHalf: (gk.length - 1) / 2, uDir: [0, 1] });
      yield;
    step(4, flags[0], { Bl: blend.tex });
      yield;
    // Richardson-Lucy: the estimate starts as Y; L's target holds the ratio.
    let est = Y;
    let next = estA;
    let f = 0;
    for (let n = 0; n < iterations; n++) {
      step(5, L, { Y: Y.tex, Est: est.tex });
      yield;
      step(6, next, { Est: est.tex, R: L.tex, F: flags[f].tex });
      yield;
      if (n < iterations - 1) {
        // The early stop, in two steps so no pixel scans a whole tile: rows, then tiles.
        step(7, rows, { Y: Y.tex, Est: next.tex, Bl: blend.tex });
      yield;
        step(10, flags[1 - f], { R: rows.tex, F: flags[f].tex });
      yield;
        f = 1 - f;
      }
      est = next;
      next = next === estA ? estB : estA;
    }
    step(8, out, { S: src.tex, Y: Y.tex, Est: est.tex, Bl: blend.tex });
      yield;

    // Mipmaps, as the source has them, for views smaller than the texture.
    g.scratch();
    gl.bindTexture(gl.TEXTURE_2D, out.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    g.params(true);
    lane.csMade = { tex: src.tex, capture: cap, iterations };
    complete = true;
    return out.tex;
    } finally {
      scratch.forEach(t => g.free(t));
      if (!complete) { g.free(out); if (lane.csOut === out) lane.csOut = null; lane.csMade = null; }
    }
  }

  private captureSharpened(src: Source, iterations: number): WebGLTexture {
    const steps = this.captureSteps(src, iterations, this.L);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
  }

  /** Release the active photo's retained result and any region copied from it. */
  clearCaptureCache() {
    const c = this.fullCapture;
    if (c.csOut) {
      if (this.regionMade?.input === c.csOut.tex) this.freeRegion();
      if (this.viewMade?.input === c.csOut.tex) this.freeViewSource();
      this.gpu.free(c.csOut);
    }
    if (c.noiseMade) this.gpu.free(c.noiseMade.out);
    if (c.profMade) this.gpu.free(c.profMade.out);
    c.csOut = c.csMade = c.noiseMade = c.profMade = null;
    this.captureOwner = null;
    this.captureInputs = null;
    this.captureBuildMs = 0;
    this.capturePasses = 0;
  }

  private captureIterations(src: Source, recipe: Recipe | null) {
    return this.cacheCapture && !src.roi && src.w === src.fullW && src.h === src.fullH &&
      src.w * src.h * 8 <= 256 * 2 ** 20 && src.capture && this.gpu.hdr && this.gpu.float32
      ? iterationsFor(recipe?.captureSharpening ?? 0) : 0;
  }

  /** Inputs shared by unfinished preparation and its completed result; viewport/creative edits are irrelevant. */
  captureKey(src: Source, recipe: Recipe | null) {
    const iterations = this.captureIterations(src, recipe);
    if (!iterations) return null;
    const amount = noiseEnabled(recipe) && src.denoised ? recipe!.noiseReduction!.amount / 100 : 0;
    return [src.tex, src.capture, src.denoised, amount, this.strandJob(src, recipe)?.key ?? '', iterations, src.w, src.h, this.profiledJob(src, recipe)?.key ?? null] as const;
  }

  private captureInputsMatch(src: Source, recipe: Recipe | null) {
    const key = this.captureKey(src, recipe);
    return !!key && !!this.captureInputs && key.every((v, i) => v === this.captureInputs![i]);
  }

  /** Only a completed matching result can supply foreground pixels. */
  captureReady(src: Source, recipe: Recipe | null) {
    return this.captureInputsMatch(src, recipe) && !!this.fullCapture.csMade;
  }

  /** Settings can change while the fitted preview is showing; invalidate immediately. */
  validateCaptureCache(recipe: Recipe) {
    if (this.captureOwner && !this.captureInputsMatch(this.captureOwner, recipe)) this.clearCaptureCache();
  }

  private *cachedCaptureSteps(src: Source, recipe: Recipe | null): Generator<void, Source> {
    // A foreground whole-source render uses its own lane while idle preparation is paused.
    // It must neither restart that generator nor publish its partly built output.
    if (this.captureBuilding) return src;
    const iterations = this.captureIterations(src, recipe);
    if (!iterations) {
      if (this.captureOwner?.tex === src.tex) this.clearCaptureCache();
      return src;
    }
    const building = !this.captureReady(src, recipe);
    if (building) {
      this.clearCaptureCache();
      this.captureOwner = src;
      this.captureInputs = this.captureKey(src, recipe);
      this.captureGeneration++;
    }
    const started = performance.now();
    let complete = false;
    this.captureBuilding = true;
    try {
      const c = this.fullCapture;
      // A finished result is all a render needs. Its inputs (the AI noise reduction blend and
      // denoise (profiled), full-size) are freed once it is built, so they are not remade here.
      if (!building && c.csOut) {
        this.captureWork.hits++;
        complete = true;
        return { ...src, tex: c.csOut.tex, denoised: undefined, captureApplied: true };
      }
      const input = yield* this.profiledSteps(this.aiBlended(src, recipe, c), recipe, c, false);
      // Once denoise (profiled) has made its own result, the blend it read is done with.
      if (c.noiseMade && input.tex !== c.noiseMade.out.tex) { this.gpu.free(c.noiseMade.out); c.noiseMade = null; }
      const tex = yield* this.captureSteps(input, iterations, c);
      if (building) this.captureBuildMs = performance.now() - started;
      // Every input change (the blend's Amount, denoise, Capture) clears this cache and rebuilds
      // from the start, so the inputs are never reused: free them (~310 MiB on a 20 MP photo,
      // memory macOS counts against the page and kills it for above 8 GB, issue #3).
      if (c.noiseMade) { this.gpu.free(c.noiseMade.out); c.noiseMade = null; }
      if (c.profMade) { this.gpu.free(c.profMade.out); c.profMade = null; }
      complete = true;
      return { ...src, tex, denoised: undefined, captureApplied: true };
    } finally {
      this.captureBuilding = false;
      if (!complete) this.clearCaptureCache();
    }
  }

  /** Idle preparation uses the same cancellable passes and exact pixels as a foreground render. */
  *prepareCapture(src: Source, recipe: Recipe): Generator<void> {
    const steps = this.cachedCaptureSteps(src, recipe);
    try {
      while (!steps.next().done) { this.fenceWork(); yield; }
    } finally { steps.return(src); }
  }
  /**
   * The region of a full-size source to develop for this view (docs/plans/roi.md), or null to
   * develop the whole source: when a stage this recipe uses cannot work on a region yet, or the
   * region would hold most of the source anyway.
   */
  private regionPlan(src: Source, recipe: Recipe | null, opts: { target: Target | 'screen'; width?: number; height?: number; shown?: [number, number]; view?: View; frame?: Rect & { angle: number; orient?: Orientation }; split?: number; pick?: number; compare?: boolean; live?: boolean; whole?: Source }): RegionPlan | null {
    const g = this.gpu;
    if (!recipe || !g.hdr || (opts.split !== undefined && opts.split >= 0) || opts.pick !== undefined) return null;
    // Wavelet retouch and its scale viewer still require the whole source.
    if ((recipe.retouchScales?.scales ?? 0) > 0 && (this.retouchShow || recipe.retouch.some(s => s.opacity > 0))) return null;
    const view = opts.view ?? FULL_VIEW;
    const frame = { ...FULL, ...(opts.frame ?? resolveFrame(recipe, src.frame)) };
    const visible = visibleSource(view, frame, recipe.transform, src.w, src.h, src.fullW, src.fullH);
    const scale = pxScale(src);
    const compare = !!opts.compare;
    const captured = !compare && this.captureReady(src, recipe);
    const iterations = !compare && !captured && src.capture && g.float32 ? iterationsFor(recipe.captureSharpening) : 0;
    const lens = src.mode === InputMode.SceneLinear && src.lens?.correction ? lensSpline(src.lens.correction, src.w, src.h, recipe.lens ?? null, src.camera?.rawCa === true) : null;
    const usm = usmParams(recipe.sharpen ?? 0, recipe.sharpenRadius ?? 0.5, recipe.sharpenMasking ?? 0, recipe.sharpenVersion);
    const dehazeCount = Number(recipe.dehaze !== 0) + recipe.masks.filter(m => maskActive(m) && m.dehaze !== 0).length;
    const profiled = compare ? null : this.profiledJob(src, recipe);
    const setup = {
      denoise: captured ? 0 : profiled?.setup.scales ?? 0,
      capture: iterations > 0 ? { sigma: src.capture!.radius * scale, iterations } : undefined,
      lens: lens ? { spline: lens, W: src.w, H: src.h } : null,
      dehaze: !compare && dehazeCount > 0 ? scale : null,
      dehazeCount,
      // Live colour samples a whole-photo change, so turning HSL on need not widen the region
      // and throw away all the other maps on the first click. The settle restores its reach.
      color: !compare && !(opts.live && opts.whole && g.float32) && (!!recipe.color || !!lookColorFor(recipe)),
      colorCount: Number(!!recipe.color) + Number(!!lookColorFor(recipe)),
      usmSigma: !compare && usm.amount > 0 ? usm.radius * scale : null,
      scannerSharpen: true,
      clarity: !compare && (recipe.clarity !== 0 || recipe.masks.some(m => maskActive(m) && m.clarity !== 0)),
      clarityCount: Number(recipe.clarity !== 0) + recipe.masks.filter(m => maskActive(m) && m.clarity !== 0).length,
      texture: !compare && (recipe.texture !== 0 || recipe.masks.some(m => maskActive(m) && m.texture !== 0)),
      textureCount: Number(recipe.texture !== 0) + recipe.masks.filter(m => maskActive(m) && m.texture !== 0).length,
    };
    // Settled filters retain their source-pixel support at every display scale. Interaction
    // maps may be smaller, but their padding must never choose a different settled region.
    const reach = regionReach(setup);
    const stages = stageReach(setup);
    // A margin so a little panning reuses the region's maps.
    const margin = Math.round(0.15 * Math.max(visible.w, visible.h));
    // The region is copied from the cached whole-photo capture result once it is ready (as
    // regionHolds compares); comparing the raw source then found no previous region, chose a new
    // rectangle each frame and rebuilt the region every frame.
    const input = this.captureReady(src, recipe) ? this.fullCapture.csOut?.tex : src.tex;
    const prev = this.regionMade && this.regionMade.input === input ? this.regionMade.rect : null;
    const share = REGION_SHARE;
    let rect = chooseRegionWithin(visible, reach, margin, src.w, src.h, prev, share);
    if (!compare && recipe.retouch.length) {
      const required = retouchInputs(recipe.retouch, rect, src.fullW, src.fullH, scale, src.w, src.h).region;
      // Keep a previous region that already holds the spots' dependencies: zooming must not
      // rebuild the lane just because a source spot sits outside the freshly chosen rectangle.
      rect = chooseRegionWithin(required, 0, 0, src.w, src.h, prev, share);
    }
    // Map work is bounded at display density; the sharp source can cover most of the photo.
    const admitted = regionWorthIt(rect, src.w, src.h);
    const area = src.w * src.h, r2 = (n: number) => Math.round(n * 100) / 100;
    this.regionStat = { admitted, reach, margin, visibleShare: r2(visible.w * visible.h / area), share: r2(rect.w * rect.h / area), kept: rect === prev, stages: { ...stages } as unknown as Record<string, number> };
    return admitted ? { rect, visible, reach, stages } : null;
  }

  private viewSource(src: Source, scale: number): Source {
    const made = this.viewMade;
    if (made?.input === src.tex && made.scale === scale) return made.source;
    this.freeViewSource();
    this.regionBuilt.clear();
    const g = this.gpu, gl = g.gl;
    const w = Math.max(1, Math.ceil(src.w * scale)), h = Math.max(1, Math.ceil(src.h * scale));
    const target = g.target(w, h, true);
    g.bind(0, src.tex);
    this.viewSourceP.set({ uTex: 0 });
    g.draw(this.viewSourceP, target, w, h);
    g.scratch(); gl.bindTexture(gl.TEXTURE_2D, target.tex);
    gl.generateMipmap(gl.TEXTURE_2D); g.params(true);
    const source: Source = { ...src, w, h, tex: target.tex, denoised: undefined, capture: undefined };
    this.viewMade = { input: src.tex, scale, source, target };
    return source;
  }

  private freeViewSource() {
    const made = this.viewMade;
    if (!made) return;
    this.viewMade = null;
    this.displayBuilt.clear();
    const was = this.L;
    this.L = this.display;
    try { this.freeLaneTargets(); } finally { this.L = was; }
    this.regionBuilt.clear();
    this.release(made.source);
    // release owns the texture; this target also owns a framebuffer.
    this.gpu.gl.deleteFramebuffer(made.target.fbo);
  }

  /**
   * `src` shrunk to `fit.w × fit.h` with darktable's Lanczos3 at `fit.scale` (two passes, a 32-bit
   * float between them), kept while the input texture and fit stay the same so every map made
   * from it holds.
   */
  private fitSource(src: Source, origin: WebGLTexture, fit: Fit): Source {
    const made = this.fitMade;
    if (made?.input === src.tex && made.fit.scale === fit.scale && made.fit.w === fit.w && made.fit.h === fit.h) { made.origin = origin; return made.source; }
    this.freeFitSource();
    const g = this.gpu, gl = g.gl;
    const { w, h, scale } = fit;
    const clip = g.clip;
    g.clip = null;
    // texelFetch needs a complete texture whatever the input's own filtering.
    if (!this.nearestSampler) {
      this.nearestSampler = gl.createSampler()!;
      gl.samplerParameteri(this.nearestSampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.samplerParameteri(this.nearestSampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    }
    const mid = g.target(w, src.h, true, g.float32);
    const target = g.target(w, h, true);
    try {
      gl.bindSampler(0, this.nearestSampler);
      g.bind(0, src.tex);
      this.resampleP.set({ uTex: 0, uScale: scale, uAxis: 0 });
      g.draw(this.resampleP, mid, w, src.h);
      g.bind(0, mid.tex);
      this.resampleP.set({ uTex: 0, uScale: scale, uAxis: 1 });
      g.draw(this.resampleP, target, w, h);
    } finally {
      gl.bindSampler(0, null);
      g.free(mid);
      g.clip = clip;
    }
    g.scratch(); gl.bindTexture(gl.TEXTURE_2D, target.tex);
    gl.generateMipmap(gl.TEXTURE_2D); g.params(true);
    const source: Source = { ...src, w, h, tex: target.tex, denoised: undefined, capture: undefined };
    this.fitMade = { origin, input: src.tex, fit, source, target };
    return source;
  }

  private freeFitSource() {
    const made = this.fitMade;
    if (!made) return;
    this.fitMade = null;
    this.gpu.free(made.target);
  }

  /**
   * The scale to shrink a whole source to before developing it: the size the whole photo is shown
   * at over the source's, when that is smaller, as darktable's darkroom processes at the scale it
   * displays; null to develop the source as it is.
   */
  private fitScale(src: Source, origin: WebGLTexture, recipe: Recipe | null, opts: Parameters<Engine['renderSteps']>[2]): Fit | null {
    if (opts.fit !== undefined) return opts.fit;
    const mode = Engine.fitResample;
    if (mode === 'off' || src.roi || this.L !== this.whole || !this.gpu.hdr) return null;
    // Another render of the photo the screen shows at Fit develops what the screen does, so it
    // reuses the screen's maps: the histogram and read backs (and counts what is shown), and a
    // zoomed region's whole-photo products (so zooming in from Fit keeps them).
    const reuse = this.fitMade?.origin === origin && this.fitMade.input === src.tex ? this.fitMade.fit : null;
    if (opts.products || (mode === 'screen' && opts.target !== 'screen')) return reuse;
    const view = opts.view ?? FULL_VIEW, frame = opts.frame ?? resolveFrame(recipe, src.frame);
    // Only with the whole frame in view (Fit, or smaller). Zoomed in, the preview is developed as
    // it is: shrinking it for every zoom would remake every map at each zoom's settle.
    if (view.w < 0.999 || view.h < 0.999) return null;
    const [sw, sh] = opts.shown ?? [opts.width, opts.height];
    const wholeW = sw / view.w / frame.w, wholeH = sh / view.h / frame.h;
    const scale = Math.max(wholeW, wholeH) / Math.max(src.w, src.h);
    if (!(scale < 0.995 && scale >= RESAMPLE_MIN_SCALE)) return null;
    // As darktable's roi_out: the size shown (so Fit samples it pixel for pixel; one scale for
    // both axes would round a side a pixel off and bring back a bilinear stretch), a quarter turn
    // matched to the source's sides, and one scale for the taps.
    const [rw, rh] = resampledSize(src.w, src.h, scale);
    const a = [Math.round(wholeW), Math.round(wholeH)], b = [a[1], a[0]];
    const [w, h] = Math.abs(a[0] - rw) + Math.abs(a[1] - rh) <= Math.abs(b[0] - rw) + Math.abs(b[1] - rh) ? a : b;
    return { scale, w: Math.max(1, w), h: Math.max(1, h) };
  }

  /**
   * Develop the region `rect` of the full-size `src` onto the screen: the whole photo's products
   * from `opts.whole` on the whole lane, then the region on the region lane.
   */
  private *regionRenderSteps(src: Source, plan: RegionPlan, recipe: Recipe | null, opts: Parameters<Engine['render']>[2]) {
    const { rect, visible } = plan;
    const products: Products = {};
    // A stage's prepare would stop the products early, so it is not passed on; a frame's prepare
    // is, so the preview's profiled denoise is built here too instead of deferred (an interactive
    // screen render's choice), which left the settle inexact and Develop re-rendering forever.
    yield* this.renderSteps(opts.whole!, recipe, { ...opts, whole: undefined, products, prepare: opts.prepare === 'frame' ? 'frame' : undefined });
    // RawTherapee measures capture sharpening's contrast threshold on the whole photo.
    const iterations = recipe && !opts.compare && src.capture && this.gpu.float32 ? iterationsFor(recipe.captureSharpening) : 0;
    // An early zoom must not wait for a cold whole-photo build. Use the regional path
    // until idle preparation has completed; a ready result supplies exact source pixels.
    if (!opts.compare && this.captureReady(src, recipe) && this.fullCapture.csOut) src = yield* this.cachedCaptureSteps(src, recipe);
    if (iterations > 0 && src.capture!.threshold === undefined) this.measureCaptureThreshold(src);
    const region = (yield* this.regionSteps(src, rect));
    if (this.regionProductsSource !== opts.whole!.tex) {
      this.invalidateRegionMaps();
      this.regionProductsSource = opts.whole!.tex;
    }
    if (region.capture && src.capture) region.capture.threshold = src.capture.threshold;
    // The maps an edit remakes (haze removal, Texture, Colour, Clarity, Sharpening's) are made
    // only around the view: its rectangle in the region grown by the reach of that stage and the
    // stages after it, plus a little margin so a small pan keeps them; capture sharpening, lens
    // and profile stay made over the whole region.
    if (!clipsCover(this.regionClip, plan)) {
      this.regionClip = regionClips(plan, Math.round(0.05 * Math.max(visible.w, visible.h)));
      this.invalidateRegionMaps();
    }
    // Live: remake maps over the view only. Exact after live: remake them all with their reach.
    if (!opts.live && this.regionLive) this.invalidateRegionMaps();
    if (!opts.live && this.regionClarityScaled) {
      this.region.llMade = this.region.usmMade = this.region.printMade = null;
      this.regionClarityScaled = false;
    }
    if (!opts.live && this.regionFromPreview) {
      const L = this.region;
      L.eqMade = L.llMade = L.usmMade = L.printMade = L.ceMade = L.ceScene = L.ceLookMade = null;
      this.regionFromPreview = false;
    }
    this.liveClip = opts.live ? clipNeed(plan, 0) : null;
    this.L = this.region;
    this.inject = products;
    try {
      yield* this.renderSteps(region, recipe, { ...opts, whole: undefined });
    } finally {
      this.L = this.whole;
      this.inject = null;
      this.gpu.clip = null;
      this.liveClip = null;
    }
  }

  /**
   * Whether the region lane already holds what `plan` needs: the same region copied from `src`,
   * products from the same preview, and per-edit maps made over the view. Then rendering it costs
   * only the edits since, not a rebuild.
   */
  private regionHolds(src: Source, whole: Source, plan: RegionPlan, recipe: Recipe | null): boolean {
    const made = this.regionMade;
    const input = this.captureReady(src, recipe) ? this.fullCapture.csOut?.tex : src.tex;
    return !!made && made.input === input && made.rect === plan.rect && this.regionProductsSource === whole.tex && clipsCover(this.regionClip, plan);
  }

  /** The region lane's per-edit maps no longer cover what they must (the clip moved): remake them. */
  private invalidateRegionMaps() {
    const L = this.region;
    this.regionBuilt.clear();
    this.regionLive = false;
    this.regionClarityScaled = false;
    this.regionFromPreview = false;
    for (const d of [L.dh, ...L.dhMasked]) if (d) d.input = null;
    L.ceScene = L.ceMade = L.ceLookMade = L.usmMade = L.eqMade = L.eqPhoto = L.llMade = L.refineMade = L.printMade = null;
  }

  /** The region `rect` of `src` (and of its denoised pixels and clip mask), copied out once per region. */
  private *regionSteps(src: Source, rect: PixelRect): Generator<void, Source> {
    const made = this.regionMade;
    if (made?.input === src.tex && made.rect === rect) return made.source;
    this.freeRegion();
    const g = this.gpu, gl = g.gl, targets: Target[] = [];
    let complete = false;
    const copy = function* (this: Engine, tex: WebGLTexture, single: boolean, mips: boolean): Generator<void, Target> {
      const t = g.target(rect.w, rect.h, true, false, single); targets.push(t); yield;
      g.bind(0, tex);
      this.regionP.set({ uTex: 0, uOffset: [rect.x, rect.y] });
      g.draw(this.regionP, t, rect.w, rect.h); yield;
      if (mips) {
        g.scratch(); gl.bindTexture(gl.TEXTURE_2D, t.tex);
        gl.generateMipmap(gl.TEXTURE_2D); g.params(true); yield;
      }
      return t;
    }.bind(this);
    try {
      const main = yield* copy(src.tex, false, true);
      const denoised = src.denoised ? yield* copy(src.denoised, false, true) : null;
      const clip = src.capture ? yield* copy(src.capture.clip, true, false) : null;
      const source: Source = {
        ...src, tex: main.tex, denoised: denoised?.tex, w: rect.w, h: rect.h,
        roi: { x: rect.x / src.w, y: rect.y / src.h, w: rect.w / src.w, h: rect.h / src.h },
        capture: src.capture ? { ...src.capture, clip: clip!.tex } : undefined,
      };
      this.regionMade = { input: src.tex, rect, source, targets };
      complete = true;
      return source;
    } finally { if (!complete) targets.forEach(t => g.free(t)); }
  }



  /** Drop the region copy and everything the region lane made from it. */
  private freeRegion() {
    if (!this.regionMade) return;
    this.freeViewSource();
    const was = this.L;
    this.L = this.region;
    try {
      this.freeLaneTargets();
    } finally {
      this.L = was;
    }
    this.regionMade.targets.forEach((t) => this.gpu.free(t));
    this.regionMade = null;
    this.regionClip = null;
    this.regionBuilt.clear();
    this.regionLive = false;
    this.regionProductsSource = null;
  }

  /** RawTherapee's contrast threshold for capture sharpening, measured on the whole full-size source. */
  private measureCaptureThreshold(src: Source) {
    const g = this.gpu;
    const L = g.target(src.w, src.h, true, true, true);
    try {
      for (const unit of [1, 2, 3, 4, 5, 6, 8]) g.bind(unit, g.blackTexture);
      g.bind(0, src.tex);
      const cap = src.capture!;
      this.csP.set({ uMode: 1, uS: 0, uY: 1, uL: 2, uClip: 3, uEst: 4, uR: 5, uBl: 6, uF: 8, uToCam: columnMajor([cap.toCam.slice(0, 3), cap.toCam.slice(3, 6), cap.toCam.slice(6, 9)] as Mat3) });
      g.draw(this.csP, L, src.w, src.h);
      src.capture!.threshold = this.measureContrast(L);
    } finally {
      g.free(L);
    }
  }

  /** RawTherapee's auto contrast threshold from the lightness image, read back four values per texel. */
  private measureContrast(L: Target): number {
    const started = performance.now();
    const g = this.gpu;
    const gl = g.gl;
    const pw = Math.ceil(L.w / 4);
    const packed = g.target(pw, L.h, true, true);
    for (const unit of [0, 1, 3, 4, 5, 6, 8]) g.bind(unit, g.blackTexture);
    g.bind(2, L.tex);
    this.csP.set({ uMode: 9, uS: 0, uY: 1, uL: 2, uClip: 3, uEst: 4, uR: 5, uBl: 6, uF: 8 });
    g.draw(this.csP, packed, pw, L.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, packed.fbo);
    const read = (pixels: Float32Array) => gl.readPixels(0, 0, pw, L.h, gl.RGBA, gl.FLOAT, pixels);
    let threshold: number;
    try {
      const compiled = compiledAutoContrast(L.w, L.h, pw * 4, read);
      if (compiled !== null) threshold = compiled;
      else {
        const px = new Float32Array(pw * L.h * 4);
        read(px);
        const data = new Float64Array(L.w * L.h);
        for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) data[y * L.w + x] = px[y * pw * 4 + x];
        threshold = autoContrast({ w: L.w, h: L.h, data });
      }
    } finally { g.free(packed); }
    this.captureWork.thresholdMs += performance.now() - started;
    return threshold;
  }

  /** Free the intermediate buffers for one source size (after a large export). */
  dropBuffers(w: number, h: number) {
    if (this.captureOwner?.w === w && this.captureOwner.h === h) this.clearCaptureCache();
    if (this.fitMade && this.fitMade.target.w === w && this.fitMade.target.h === h) this.freeFitSource();
    this.eachLane(() => this.dropLaneBuffers(w, h));
    this.chains.delete(`${w}x${h}`);
    this.outs.delete(`${w}x${h}`);
  }

  private dropLaneBuffers(w: number, h: number) {
    // Tiled outputs belong to the source render, rather than the scratch tile's dimensions.
    if (this.L.ceTiles?.releaseSize(w, h)) this.L.ceMade = null;
    if (this.L.usmTiles?.releaseSize(w, h)) this.L.usmMade = null;
    if (this.L.textureTiles?.releaseSize(w, h)) this.L.eqMade = null;
    if (this.L.dehazeTiled?.out.w === w && this.L.dehazeTiled.out.h === h) {
      this.L.dehazeTiles.forEach(t => t.release()); this.L.dehazeTiled = null;
    }
    for (const [slot, b] of this.L.textureBoundaries) if (b.source.w === w && b.source.h === h) {
      this.gpu.free(b.target); this.L.textureBoundaries.delete(slot);
    }
    for (const [slot, b] of this.L.clarityBoundaries) if (b.source.w === w && b.source.h === h) {
      b.levels.forEach(t => this.gpu.free(t)); if (b.base) this.gpu.free(b.base);
      this.L.clarityBoundaries.delete(slot);
    }
    if (this.L.dh?.w === w && this.L.dh.h === h) this.freeDehaze();
    if (this.L.lensMade?.out.w === w && this.L.lensMade.out.h === h) { this.gpu.free(this.L.lensMade.out); this.L.lensMade = null; }
    if (this.L.filmDevMade?.out.w === w && this.L.filmDevMade.out.h === h) { this.gpu.free(this.L.filmDevMade.out); this.L.filmDevMade = null; }
    if (this.L.filmStructMade?.out.w === w && this.L.filmStructMade.out.h === h) { this.gpu.free(this.L.filmStructMade.out); this.L.filmStructMade = null; }
    if (this.L.scanUsmMade?.out.w === w && this.L.scanUsmMade.out.h === h) { this.gpu.free(this.L.scanUsmMade.out); this.L.scanUsmMade = null; }
    if (this.L.retouchMade?.out.w === w && this.L.retouchMade.out.h === h) { this.gpu.free(this.L.retouchMade.out); this.L.retouchMade = null; }
    if (this.L.csOut && this.L.csOut.w === w && this.L.csOut.h === h) {
      this.gpu.free(this.L.csOut);
      this.L.csOut = null;
      this.L.csMade = null;
    }
    this.L.lls.delete(`${w}x${h}`);
    this.L.lls.delete(`${w}x${h}|log`);
    if (this.L.eq && this.L.eq.w === w && this.L.eq.h === h) {
      this.freeEq();
      this.L.eqMade = null; this.L.eqPhoto = null;
    }
    // Sharpening's and the colour equalizer's 32-bit targets: 112 bytes per source pixel together.
    if (this.L.usm && this.L.usm.w === w && this.L.usm.h === h) {
      this.gpu.free(this.L.usm.a);
      this.gpu.free(this.L.usm.b);
      this.L.usm = null;
      this.L.usmMade = null;
      this.L.printMade = null;
    }
    if (this.L.ce && this.L.ce.w === w && this.L.ce.h === h) {
      this.gpu.freePair(this.L.ce.pair);
      this.L.ce.t.forEach((t) => this.gpu.free(t));
      this.L.ce = null;
      this.L.ceScene = null; this.L.ceLookMade = null;
      this.L.ceMade = null;
    }
    if (this.L.noiseMade?.out.w === w && this.L.noiseMade.out.h === h) { this.gpu.free(this.L.noiseMade.out); this.L.noiseMade = null; }
    if (this.L.profMade?.out.w === w && this.L.profMade.out.h === h) { this.gpu.free(this.L.profMade.out); this.L.profMade = null; }
  }

  private chain(w: number, h: number): Chain {
    return this.chains.get(`${w}x${h}`, () => {
      const hdr = this.gpu.hdr;
      const pyramid = pyramidFor(w, h);
      const levels = pyramid.sizes.map(([lw, lh]) => this.gpu.target(lw, lh, hdr));
      const like = (t: Target) => this.gpu.target(t.w, t.h, hdr);
      const half: [number, number] = [Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2))];
      return {
        levels,
        pyramid,
        halTmp: like(levels[pyramid.halation]),
        glowTmp: like(levels[pyramid.glow]),
        hA: this.gpu.target(half[0], half[1], hdr),
        hB: this.gpu.target(half[0], half[1], hdr),
      };
    });
  }

  private downsample(from: Target, to: Target) {
    this.gpu.bind(0, from.tex);
    this.down.set({ uTex: 0, uTexel: [0.5 / from.w, 0.5 / from.h] });
    this.gpu.draw(this.down, to, to.w, to.h);
  }

  /**
   * The tone equalizer's blurred brightness maps: brightness and its square at
   * quarter resolution, halved to the halation level (at most 256 wide) and
   * blurred there, so they are the same relative size in preview and export.
   * 32-bit floats where possible, as the variance is a small difference of two
   * large numbers. One map per instance, side by side in an atlas: the photo's
   * (tile 0) from the scene after exposure, then each masked instance's from its
   * own input, after the instances before it, as darktable's second instance
   * computes its own guided filter.
   */
  private toneEqualizerMap(src: Source, u: Uniforms, maskTex: WebGLTexture, dehaze: WebGLTexture): WebGLTexture {
    const g = this.gpu;
    const gl = g.gl;
    const ch = this.chain(src.w, src.h);
    const tiles = (u.uTeqTiles as number | undefined) ?? 1;
    const top = ch.pyramid.halation;
    const [lw, lh] = ch.pyramid.sizes[top];
    // The local tone base's guide (Shadows, Highlights and Whites processing 3) sits below the tiles (shadowmap.ts).
    const shadows = ((u.uShadowLift as number | undefined) ?? 0) > 0 || ((u.uHighlightPull as number | undefined) ?? 0) > 0 || ((u.uLocalWhites as number | undefined) ?? 0) !== 0;
    const [mw, mh] = shadows ? shadowMapSize(src.w, src.h) : [0, 0];
    const aw = Math.max(lw * tiles, mw), ah = lh + mh;
    u.uTeqAtlas = [lw * tiles / aw, lh / ah, mw / aw, mh / ah];
    // Tile 0 precedes the photo's HDR controls, so every amount can reuse it. Masked
    // instances follow that adjustment and therefore also depend on its current curve.
    const key = `${pick(u, BEFORE_MASKS)}|${tiles}|${u.uTeqOn}|${shadows}|${tiles > 1 ? pick(u, ['uToneCurve', 'uToneBlack', 'uToneOn', 'uTeqLegacy', 'uTeqF0', 'uTeqF1', 'uShadowLift', 'uHighlightPull', 'uLocalWhites', 'uLocalToneF0', 'uLocalToneF1']) : ''}`;
    if (ch.teqAtlas && ch.teqMade?.input === src.tex && ch.teqMade.key === key) return ch.teqAtlas.tex;
    if (!ch.teq || !ch.teqTmp) {
      ch.teq = ch.pyramid.sizes.slice(0, top + 1).map(([w, h]) => g.target(w, h, true, g.float32));
      ch.teqTmp = g.target(ch.teq[top].w, ch.teq[top].h, true, g.float32);
    }
    const level = ch.teq[top];
    if (ch.teqAtlas && (ch.teqAtlas.w !== aw || ch.teqAtlas.h !== ah)) {
      g.free(ch.teqAtlas);
      ch.teqAtlas = undefined;
    }
    const atlas = (ch.teqAtlas ??= g.target(aw, ah, true, g.float32));
    const local = (u.uMaskLocal as number[] | undefined) ?? [];
    const plan = blurPlan(level.w, (MASK_SIGMA * Math.max(level.w, level.h)) / level.w);
    // The instance's input: the photo's instance (except for its own map) and the masked ones
    // in earlier tiles applied, the rest turned off.
    const input = (tile: number, to: Target, texel: [number, number]) => {
      const before = local.map((v, k) => (k % 4 === 0 && local[k + 1] >= tile ? 0 : v));
      g.bind(0, src.tex);
      g.bind(4, tile ? atlas.tex : g.blackTexture);
      g.bind(DEHAZE_UNIT, dehaze);
      this.teqMask.set({ ...u, uSrc: 0, uDehazeTex: DEHAZE_UNIT, uTexel: texel, uTeqTex: 4, uTeqLocal: 1, uTeqOn: tile ? u.uTeqOn : 0, ...(local.length ? { uMaskLocal: before } : {}) });
      g.bindArray(MASK_UNIT, maskTex);
      g.draw(this.teqMask, to, to.w, to.h);
    };
    if (shadows) {
      // The map's levels: each map pixel the mean log brightness over its footprint (four taps a
      // quarter of it from the centre; a photo more than twice the map's size goes through twice
      // the map's size and a 2 x 2 mean, so every source pixel is near a tap).
      const twice = Math.max(src.w, src.h) > 2.5 * Math.max(mw, mh);
      const sized = (t: Target | undefined, w: number, h: number) => {
        if (t?.w === w && t.h === h) return t;
        if (t) g.free(t);
        return g.target(w, h, true, true);
      };
      const levels = (ch.shadowLevels = sized(ch.shadowLevels, mw, mh));
      if (twice) {
        const big = (ch.shadowLevels2 = sized(ch.shadowLevels2, 2 * mw, 2 * mh));
        input(0, big, [0.125 / mw, 0.125 / mh]);
        this.downsample(big, levels);
      } else input(0, levels, [0.25 / mw, 0.25 / mh]);
      // The base's guide (shadowmap.ts): darktable's local Laplacian, then the guided filter.
      const gain = (this.shadowMap ??= new ShadowMap(g)).build(levels);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, gain.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, atlas.fbo);
      gl.blitFramebuffer(0, 0, mw, mh, 0, lh, mw, lh + mh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    // Without the photo's own instance, tile 0 is left unused.
    for (let tile = u.uTeqOn === 1 ? 0 : 1; tile < tiles; tile++) {
      input(tile, ch.teq[0], [1 / src.w, 1 / src.h]);
      for (let i = 1; i <= top; i++) this.downsample(ch.teq[i - 1], ch.teq[i]);
      this.blur(level, ch.teqTmp, plan.spread, plan.iterations);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, level.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, atlas.fbo);
      gl.blitFramebuffer(0, 0, level.w, level.h, tile * level.w, 0, (tile + 1) * level.w, level.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    ch.teqMade = { input: src.tex, key };
    return atlas.tex;
  }

  /** The clarity filter's pyramids for a w × h source, made on first use. */
  private llPyramids(w: number, h: number, last?: number, log = false): Ll {
    return this.L.lls.get(`${w}x${h}${last === undefined ? '' : `:${last}`}${log ? '|log' : ''}`, () => {
      this.L.llMade = null;
      const levels = Array.from({ length: Math.min(numLevels(w, h), last === undefined ? Infinity : last + 1) }, (_, l) => [levelSize(w, l), levelSize(h, l)]);
      const make = () => levels.map(([lw, lh]) => this.gpu.target(lw, lh, true));
      const one = () => this.gpu.target(w, h, true, false, true);
      return { A: make(), B: make(), C: log ? make() : undefined, O: make(), D: [one(), one()] };
    });
  }

  /**
   * darktable's local laplacian filter over the whole photo, on the print's
   * lightness: returns a texture of the change in lightness for each source
   * pixel. `drawInput` renders the lightness into a target.
   */
  private clarityMap(ll: Ll, uLl: number[], drawInput: (t: Target) => void, source?: Source, slot = -1, amount = 0): WebGLTexture {
    return this.drain(this.clarityMapSteps(ll, uLl, drawInput, source, slot, amount));
  }

  private *clarityMapSteps(ll: Ll, uLl: number[], drawInput: (t: Target) => void, source?: Source, slot = -1, amount = 0): Generator<void, WebGLTexture> {
    const g = this.gpu;
    const last = ll.A.length - 1;
    const clip = source?.roi ? g.clip : null;
    const draw = (program: Program, to: Target, level: number) => {
      const previous = g.clip;
      if (clip) {
        const k = 2 ** level, x = Math.floor(clip.x / k), y = Math.floor(clip.y / k);
        g.clip = { x, y, w: Math.ceil((clip.x + clip.w) / k) - x, h: Math.ceil((clip.y + clip.h) / k) - y, tw: to.w, th: to.h };
      }
      try { g.draw(program, to, to.w, to.h); }
      finally { g.clip = previous; }
    };
    drawInput(ll.O[0]);
    yield;
    g.bind(0, ll.O[0].tex);
    // Four levels per image; the last image carries the lightness (.b) and a mask (.a).
    const gammas = ll.C ? LOG_GAMMAS : GAMMAS;
    const packs = ll.C ? [ll.A, ll.B, ll.C] : [ll.A, ll.B];
    for (const [k, p] of packs.entries()) {
      const carry = k === packs.length - 1;
      const gs = gammas.slice(4 * k, 4 * k + (carry ? 2 : 4));
      this.llCurve.set({ uL: 0, uGamma: [...gs, 0, 0, 0, 0].slice(0, 4), uCarry: carry ? 1 : 0, uLl });
      draw(this.llCurve, p[0], 0);
    yield;
    }
    for (let l = 1; l <= last; l++) {
      for (const p of packs) {
        g.bind(0, p[l - 1].tex);
        this.llReduce.set({ uFine: 0 });
        draw(this.llReduce, p[l], l);
    yield;
      }
    }
    const boundary = source?.roi ? this.inject?.clarity?.get(slot) : null;
    if (boundary && source) {
      const { source: preview, top, first } = boundary;
      // Dividing a region's normalized width back out can put an exact level infinitesimally
      // below its integer (e.g. 3.9999999999999996 at odd-sized image edges).
      const pl = Math.max(first, Math.min(top, Math.log2(2 ** last * pxScale(preview) / pxScale(source))));
      const lo = Math.floor(pl), hi = Math.min(top, lo + 1);
      const target = (l: number) => boundary.levels[l - first];
      g.bind(0, target(lo).tex); g.bind(1, target(hi).tex); g.bind(2, boundary.base?.tex ?? g.blackTexture);
      this.llBoundary.set({ uScale: boundary.amount === amount ? 1 : clarityScale(amount, boundary.amount) ?? 1, uLow: 0, uHigh: 1, uBase: 2, uBoundary: [source.roi!.x * preview.w, source.roi!.y * preview.h, 2 ** last * pxScale(preview) / pxScale(source), 2 ** last * pxScale(preview) / pxScale(source)], uLevels: [lo, hi, pl - lo], uModes: [lo === top ? 1 : lo === 0 ? 2 : 0, hi === top ? 1 : hi === 0 ? 2 : 0] });
      draw(this.llBoundary, ll.O[last], last);
    yield;
    }
    for (let l = last - 1; l >= 0; l--) {
      g.bind(0, l === last - 1 && !boundary ? g.blackTexture : ll.O[l + 1].tex);
      g.bind(1, ll.A[l].tex);
      g.bind(2, ll.A[l + 1].tex);
      g.bind(3, ll.B[l].tex);
      g.bind(4, ll.B[l + 1].tex);
      if (ll.C) { g.bind(5, ll.C[l].tex); g.bind(6, ll.C[l + 1].tex); }
      const collapse = ll.C ? this.llCollapseLog : this.llCollapse;
      collapse.set({ uCoarse: 0, uA0: 1, uA1: 2, uB0: 3, uB1: 4, uC0: 5, uC1: 6, uTop: l === last - 1 && !boundary ? 1 : 0, uDelta: l === 0 ? 1 : 0 });
      draw(collapse, ll.O[l], l);
    yield;
    }
    return ll.O[0].tex;
  }

  /** Keep only the coarse reconstructed output levels a full-resolution region can need.
   * Copies are per Clarity instance: the next masked instance reuses and overwrites ll.O. */
  private keepClarityBoundary(ll: Ll, source: Source, slot: number, amount: number) {
    const g = this.gpu, gl = g.gl;
    const top = ll.O.length - 1;
    const first = Math.max(0, Math.min(top, Math.floor(Math.log2(16 * pxScale(source)))));
    let b = this.L.clarityBoundaries.get(slot);
    if (b && (b.first !== first || b.top !== top || b.source.w !== source.w || b.source.h !== source.h)) {
      b.levels.forEach(t => g.free(t)); if (b.base) g.free(b.base); b = undefined;
    }
    if (!b) b = { source, amount, first, top, levels: ll.O.slice(first).map(t => g.target(t.w, t.h, true)), base: first === 0 ? g.target(source.w, source.h, true) : null };
    const copy = (from: Target, to: Target) => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.fbo);
      gl.blitFramebuffer(0, 0, to.w, to.h, 0, 0, to.w, to.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    };
    const carry = ll.C ?? ll.B;
    for (let l = first; l <= top; l++) {
      // Between the finest (already a change) and the top (the input's Gaussian): the change from
      // the input, beside it, so the region can scale it to another amount (llboundary's uScale).
      if (l === 0 || l === top) { copy(l === top ? carry[l] : ll.O[l], b.levels[l - first]); continue; }
      g.bind(0, ll.O[l].tex); g.bind(1, carry[l].tex);
      this.llKeep.set({ uOut: 0, uCarry: 1 });
      const previous = g.clip; g.clip = null;
      try { g.draw(this.llKeep, b.levels[l - first], b.levels[l - first].w, b.levels[l - first].h); }
      finally { g.clip = previous; }
    }
    if (b.base) copy(carry[0], b.base);
    b.source = source;
    b.amount = amount;
    this.L.clarityBoundaries.set(slot, b);
  }

  /** The texture map's two targets for a w × h source, made on first use (one size at a time). */
  private eqTargets(w: number, h: number) {
    if (!this.L.eq || this.L.eq.w !== w || this.L.eq.h !== h) {
      this.freeEq();
      // 32-bit where possible: L* runs to 100 and more, where half floats step by 0.06.
      const g = this.gpu, precise = g.float32;
      const one = () => g.target(w, h, true, precise, true);
      const a = g.target(w, h, true, precise), b = g.target(w, h, true, precise), ia = one(), ib = one();
      this.L.eq = { w, h, a, b, ia, ib, ga: g.group([a, ia]), gb: g.group([b, ib]), d: [one(), one()] };
      this.L.eqMade = null; this.L.eqPhoto = null;
    }
    return this.L.eq;
  }

  /** Free this lane's Texture targets. */
  private freeEq() {
    const g = this.gpu, e = this.L.eq;
    if (!e) return;
    if (e.coarse) { g.freePair(e.coarse.pa); g.freePair(e.coarse.pb); g.free(e.coarse.a); g.free(e.coarse.b); }
    g.freePair(e.ga); g.freePair(e.gb);
    [e.a, e.b, e.ia, e.ib, ...e.d].forEach((t) => g.free(t));
    this.L.eq = null;
  }

  /** Sharpening's input resumed from Clarity's tap (develop.frag tap 11); off only for the probe's comparison. */
  resumeSharpen = true;

  /**
   * Where Texture measures its detail: 'darktable', on L* after Exposure (darktable's order);
   * 'log', on log lightness before Exposure (detaillog.ts, Oli's option B, under trial), so
   * Exposure and the stages after it no longer remake Texture's map. App-wide (ui/detailorder.ts
   * sets it); an engine's own value, when set, overrides it (the probe compares the two).
   */
  static detailOrder: 'darktable' | 'log' = 'darktable';
  /**
   * Which renders shrink the whole source to the size it is shown at before developing it
   * (fitSource): 'screen' (Develop's canvas), 'all' (any target, for tests), 'off' (the old
   * trilinear sampling of the larger preview, for comparison).
   */
  static fitResample: 'screen' | 'all' | 'off' = 'screen';
  detailOrder?: 'darktable' | 'log';

  /** A target drawing into `t` (Clarity's tap) and usm.b at once, kept while both are. */
  private printTarget(t: Target): Target {
    const b = this.L.usm!.b, p = this.L.printGroup;
    if (p?.o === t.tex && p.b === b.tex) return p.t;
    if (p) this.gpu.freePair(p.t);
    const group = this.gpu.group([t, b]);
    this.L.printGroup = { o: t.tex, b: b.tex, t: group };
    return group;
  }

  /** Sharpening's two 32-bit targets for a w × h source, made on first use (one size at a time). */
  private freeUsmTargets(usm: Lane['usm']) {
    if (usm) [usm.a, usm.b].forEach(t => this.gpu.free(t));
  }

  private freeColorTargets(ce: Lane['ce']) {
    if (ce) { this.gpu.freePair(ce.pair); ce.t.forEach(t => this.gpu.free(t)); }
  }

  private usmTargets(w: number, h: number) {
    if (!this.L.usm || this.L.usm.w !== w || this.L.usm.h !== h) {
      this.freeUsmTargets(this.L.usm);
      this.L.usm = null;
      this.L.usmMade = null;
      this.L.printMade = null;
      const a = this.gpu.target(w, h, true, true);
      try { this.L.usm = { w, h, a, b: this.gpu.target(w, h, true, true) }; }
      catch (error) { this.gpu.free(a); throw error; }
    }
    return this.L.usm;
  }

  /**
   * RawTherapee's unsharp mask over the whole photo, on the print's lightness:
   * returns the target holding the change in lightness (.r) and the mask (.g).
   * `kernel` is the lightness blur for this source size.
   */
  private usmMap(w: number, h: number, p: UsmParams, kernel: number[], drawInput: (t: Target) => void): Target {
    return this.drain(this.usmSteps(w, h, p, kernel, drawInput));
  }

  private *usmSteps(w: number, h: number, p: UsmParams, kernel: number[], drawInput: (t: Target) => void, scratch = false): Generator<void, Target> {
    if (!scratch && w * h > this.spatialTilePixels) {
      const L = this.L, saved = L.usm, clip = this.gpu.clip;
      L.usmMade = null;
      L.usm = null;
      const tiles = L.usmTiles ??= new SpatialTiles(this.gpu, this.tileCopyP);
      const reach = (kernel.length - 1) / 2 + (gaussian1d(2).length - 1) / 2 + 2;
      try {
        this.gpu.clip = null;
        return yield* tiles.render(w, h, reach, Math.min(SPATIAL_TILE_CORE, Math.floor(Math.sqrt(this.spatialTilePixels))), 'rg',
          function* (this: Engine, tile: Tile) {
            return yield* this.usmSteps(tile.pw, tile.ph, p, kernel, t => {
              t.area = { x: tile.px, y: tile.py, w: tile.pw, h: tile.ph, fullW: w, fullH: h };
              drawInput(t);
            }, true);
          }.bind(this));
      } finally {
        this.freeUsmTargets(L.usm);
        L.usm = saved; this.gpu.clip = clip;
      }
    }
    const g = this.gpu;
    const { a, b } = this.usmTargets(w, h);
    const m = p.edge ? usmKernel(p.edge.blur) : gaussian1d(2);
    const pad = (k: number[], n: number) => [...k, ...new Array(n - k.length).fill(0)];
    const common = {
      uIn: 0, uThreshold: p.contrast / 100, uNear: p.threshold ?? 0, uEdge: p.edge ? 1 / p.edge.k : 0, uAmount: p.amount / 100,
      uG: pad(kernel, 25), uGHalf: (kernel.length - 1) / 2, uM: pad(m, 13), uMHalf: (m.length - 1) / 2,
    };
    // With a threshold the map ends in a, so the map made before is gone from here on.
    const modes = p.edge ? [5, 6, 7, 8, 9] : p.threshold ? [0, 1, 3, 4] : [0, 1, 2];
    if (!scratch) this.L.usmMade = null;
    drawInput(a);
    yield;
    // The passes below overwrite b, where Clarity's tap left its print.
    this.L.printMade = null;
    let from = a, to = b;
    for (const mode of modes) {
      g.bind(0, from.tex);
      this.usmP.set({ ...common, uMode: mode });
      g.draw(this.usmP, to, to.w, to.h);
      [from, to] = [to, from];
      yield;
    }
    return from;
  }

  /** The colour equalizer's targets for a w × h source, made on first use (one size at a time). */
  private ceTargets(w: number, h: number) {
    if (!this.L.ce || this.L.ce.w !== w || this.L.ce.h !== h) {
      this.freeColorTargets(this.L.ce);
      this.L.ce = null;
      this.L.ceScene = null; this.L.ceLookMade = null;
      this.L.ceMade = null;
      const t: Target[] = [];
      try {
        for (let i = 0; i < 5; i++) t.push(this.gpu.target(w, h, true, true));
        // Steps 0 and 4 write targets 1 and 2 together.
        this.L.ce = { w, h, t, pair: this.gpu.pair(t[1], t[2]) };
      } catch (error) { t.forEach(target => this.gpu.free(target)); throw error; }
    }
    return this.L.ce.t;
  }

  /** The target holding a look's colour equalizer output, the photo's instance's input (made on first use). */
  private ceLookTarget(w: number, h: number): Target {
    const t = this.ceTargets(w, h);
    if (!t[5]) t[5] = this.gpu.target(w, h, true, true);
    return t[5];
  }

  /** darktable's second colour equalizer instance reads the first's output: analyse `from` (scene colour) into `to`. */
  private ceAnalyseFrom(from: Target, to: Target) {
    const g = this.gpu;
    for (let i = 0; i < 4; i++) g.bind(i, i === 0 ? from.tex : g.blackTexture);
    this.ceP.set({ ...colorBalanceUniforms(), uA: 0, uB: 1, uC: 2, uD: 3, uMode: 7 });
    g.draw(this.ceP, to, to.w, to.h);
  }

  /**
   * darktable's color equalizer over the whole photo: returns the target
   * holding the finished scene colour of every source pixel. `drawInput`
   * renders ceAnalyse() of the scene into a target. `roi` is the source's
   * width over the full-resolution width. With `scene`, reuse mode 2's input
   * analysis until its source, upstream stages or scale change. Modes 3/4/6
   * never overwrite t3: this saves three draws without changing the port's maths
   * or allocating any additional textures. Without a key (the probe), rebuild it.
   */
  private colorEqMap(w: number, h: number, roi: number, color: ColorAdjust, u: Uniforms, drawInput: (t: Target) => void, scene?: { tex: WebGLTexture; key: string } | null, into?: Target): Target {
    return this.drain(this.colorEqSteps(w, h, roi, color, u, drawInput, scene, into));
  }

  /** Consecutive colour instances on padded tiles, with the existing 32-bit port unchanged. */
  private *colorEqTiles(w: number, h: number, roi: number, colors: ColorAdjust[], u: Uniforms, drawInput: (t: Target) => void): Generator<void, Target> {
    const L = this.L, g = this.gpu, clip = g.clip;
    L.ceMade = null;
    const saved: ColorCache = { ce: L.ce, ceScene: L.ceScene, ceMade: L.ceMade, ceLookMade: L.ceLookMade };
    L.ce = null; L.ceScene = L.ceMade = L.ceLookMade = null;
    const tiles = L.ceTiles ??= new SpatialTiles(g, this.tileCopyP);
    try {
      g.clip = null;
      // darktable colorequal's overlap (also used by regionReach), per sequential instance.
      return yield* tiles.render(w, h, 20 * colors.length, Math.min(SPATIAL_TILE_CORE, Math.floor(Math.sqrt(this.spatialTilePixels))), 'rgb',
        function* (this: Engine, tile: Tile) {
          let out: Target | null = null;
          for (const color of colors) {
            const previous: Target | null = out;
            const into: Target | undefined = colors.length > 1 && !previous ? this.ceLookTarget(tile.pw, tile.ph) : undefined;
            out = yield* this.colorEqSteps(tile.pw, tile.ph, roi, color, u, t => {
              if (previous) this.ceAnalyseFrom(previous, t);
              else {
                t.area = { x: tile.px, y: tile.py, w: tile.pw, h: tile.ph, fullW: w, fullH: h };
                drawInput(t);
              }
            }, null, into);
          }
          return out!;
        }.bind(this));
    } finally {
      this.freeColorTargets(L.ce);
      Object.assign(L, saved); g.clip = clip;
    }
  }

  private *colorEqSteps(w: number, h: number, roi: number, color: ColorAdjust, u: Uniforms, drawInput: (t: Target) => void, scene?: { tex: WebGLTexture; key: string } | null, into?: Target): Generator<void, Target> {
    const g = this.gpu;
    // darktable's roi scale never exceeds 1 (full resolution). A zoomed-in region's source can
    // come out a hair denser than the photo through rounding, which would widen the kernels past
    // the shader's 7 taps.
    roi = Math.min(roi, 1);
    if (!this.L.ce || this.L.ce.w !== w || this.L.ce.h !== h)
      yield* this.reserveSteps(Array.from({ length: 5 }, (): SpareSpec => [w, h, true, true, false]));
    const [t0, t1, t2, t3, t4] = this.ceTargets(w, h);
    const key = JSON.stringify(color);
    let luts = this.ceLuts.get(key);
    if (!luts) {
      luts = colorEqLuts(colorEqParams(color));
      this.ceLuts.set(key, luts);
      while (this.ceLuts.size > 4) this.ceLuts.delete(this.ceLuts.keys().next().value!);
    }
    const k = (sigma: number) => {
      const kern = sigma < 0.05 ? [1] : gaussian1d(sigma);
      return { v: [...kern, ...new Array(7 - kern.length).fill(0)], half: (kern.length - 1) / 2 };
    };
    const kh = k(Math.max(0.2, 0.5 * CE.chromaSize * roi));
    const parSigma = Math.max(0.2, 0.5 * CE.paramSize * roi);
    const kp = k(parSigma);
    const ks = k(Math.max(0.5, roi));
    const kb = k(0.1 * parSigma);
    const brightShift = SAT_SHIFT + 0.01 * luts.maxBrightness * Math.min(5, Math.sqrt(CE.paramSize));
    const common = {
      ...u, ...colorBalanceUniforms(), uA: 0, uB: 1, uC: 2, uD: 3,
      uKh: kh.v, uKhHalf: kh.half, uKp: kp.v, uKpHalf: kp.half, uKs: ks.v, uKsHalf: ks.half, uKb: kb.v, uKbHalf: kb.half,
      uCeHue: Array.from(luts.hue), uCeSat: Array.from(luts.sat), uCeBright: Array.from(luts.bright),
      uCeShift: [SAT_SHIFT, brightShift, 4 * Math.sqrt(luts.maxBrightness) * roi * roi, WHITE],
      uCeCalibrated: luts.calibrated ? 1 : 0,
    };
    const step = (mode: number, to: Target, ...from: Target[]) => {
      // Every input unit is rebound: a target still bound from an earlier step would make a feedback loop.
      for (let i = 0; i < 4; i++) g.bind(i, from[i]?.tex ?? g.blackTexture);
      this.ceP.set({ ...common, uMode: mode });
      g.draw(this.ceP, to, to.w, to.h);
    };
    const both = this.L.ce!.pair;
    if (!scene || this.L.ceScene?.tex !== scene.tex || this.L.ceScene.key !== scene.key) {
      drawInput(t0);
    yield;
      step(0, both, t0);
    yield;
      step(2, t3, t0, t1, t2);
    yield;
      this.L.ceScene = scene ?? null;
    }
    step(3, t4, t3);
    yield;
    step(4, both, t3, t4);
    yield;
    const out = into ?? t0;
    step(6, out, t3, t4, t1, t2);
    yield;
    return out;
  }

  /** The colour equalizer alone on scene-linear Rec.2020 pixels, for the probe: the finished colour per pixel. */
  probeColorEq(rgb: Float32Array, w: number, h: number, color: ColorAdjust, roi = 1): Float32Array {
    const gl = this.gpu.gl;
    this.L.ceMade = null;
    const u = developUniforms(null, { width: w, height: h, seed: 0, inputMode: InputMode.SceneLinear, store: 1 });
    this.L.ceLookMade = null;
    const out = this.colorEqMap(w, h, roi, color, u, (t) => {
      // ceAnalyse on the CPU reference's terms: upload U, V, L*, saturation.
      const data = new Float32Array(w * h * 4);
      for (let k = 0; k < w * h; k++) {
        const q = pixelUvl([rgb[3 * k], rgb[3 * k + 1], rgb[3 * k + 2]]);
        data.set([q.u, q.v, q.L, q.sat], 4 * k);
      }
      this.gpu.scratch();
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, data);
    });
    const px = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
    return Float32Array.from({ length: w * h * 3 }, (_, k) => px[4 * Math.floor(k / 3) + (k % 3)]);
  }

  /**
   * Two colour equalizer instances in a row, for the probe: `first` (a look's) on scene-linear
   * Rec.2020 pixels, then `second` (the photo's) on its output, through the render's own path.
   */
  probeColorEqPair(rgb: Float32Array, w: number, h: number, first: ColorAdjust, second: ColorAdjust, roi = 1): Float32Array {
    const gl = this.gpu.gl;
    this.L.ceMade = null;
    this.L.ceScene = null;
    this.L.ceLookMade = null;
    const u = developUniforms(null, { width: w, height: h, seed: 0, inputMode: InputMode.SceneLinear, store: 1 });
    const lookOut = this.ceLookTarget(w, h);
    this.colorEqMap(w, h, roi, first, u, (t) => {
      const data = new Float32Array(w * h * 4);
      for (let k = 0; k < w * h; k++) {
        const q = pixelUvl([rgb[3 * k], rgb[3 * k + 1], rgb[3 * k + 2]]);
        data.set([q.u, q.v, q.L, q.sat], 4 * k);
      }
      this.gpu.scratch();
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, data);
    }, null, lookOut);
    const out = this.colorEqMap(w, h, roi, second, u, (t) => this.ceAnalyseFrom(lookOut, t));
    const px = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
    this.L.ceScene = null;
    return Float32Array.from({ length: w * h * 3 }, (_, k) => px[4 * Math.floor(k / 3) + (k % 3)]);
  }

  /** Probe: an RGBA float image shrunk by fitSource (darktable's Lanczos3), read back as floats. */
  probeResample(data: Float32Array, w: number, h: number, scale: number): { data: Float32Array; w: number; h: number } {
    const g = this.gpu, gl = g.gl;
    const tex = gl.createTexture()!;
    g.scratch(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data);
    g.params(false);
    const src: Source = { tex, w, h, mode: InputMode.SceneLinear, white: null, fullW: w, fullH: h };
    try {
      const [ow, oh] = resampledSize(w, h, scale);
      const out = this.fitSource(src, tex, { scale, w: ow, h: oh });
      const px = new Float32Array(out.w * out.h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fitMade!.target.fbo);
      gl.readPixels(0, 0, out.w, out.h, gl.RGBA, gl.FLOAT, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { data: px, w: out.w, h: out.h };
    } finally { this.freeFitSource(); gl.deleteTexture(tex); }
  }

  /** Sharpening alone on a lightness plane (0 to 1), for the probe: change in lightness and mask per pixel. */
  probeUsm(L: Float32Array, w: number, h: number, p: UsmParams, scale = 1): { delta: Float32Array; mask: Float32Array } {
    const gl = this.gpu.gl;
    this.L.usmMade = null;
    const out = this.usmMap(w, h, usmAtScale(p, scale), usmKernel(p.radius * scale), (t) => {
      const rgba = new Float32Array(w * h * 4);
      L.forEach((v, k) => (rgba[4 * k] = v));
      this.gpu.scratch();
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, rgba);
    });
    const px = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
    return { delta: px.filter((_, k) => k % 4 === 0), mask: px.filter((_, k) => k % 4 === 1) };
  }

  /**
   * Probe: strand detail on the GPU for a luminance plane (uploaded as grey camera RGB, luminance
   * row (1, 0, 0)): both deltas, and the output of the final blend at Amount 1 and strength 1.
   */
  probeStrands(y: Float32Array, w: number, h: number, iso: number, scale = 1): { faithful: Float32Array; matched: Float32Array; applied: Float32Array } {
    const g = this.gpu, gl = g.gl;
    const src = g.target(w, h, true, true);
    const rgba = new Float32Array(w * h * 4);
    y.forEach((v, k) => { rgba[4 * k] = rgba[4 * k + 1] = rgba[4 * k + 2] = v; rgba[4 * k + 3] = 1; });
    g.scratch();
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, rgba);
    this.strander ??= new StrandDetailGpu(g);
    this.strander.dispose();
    const acc = this.strander.detail(src.tex, w, h, iso, scale, [1, 0, 0], CONTRAST_FLOOR);
    const read = (t: Target) => {
      const px = new Float32Array(w * h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return px;
    };
    const d = read(acc);
    const out = g.target(w, h, true, true);
    this.strander.apply(out, src.tex, src.tex, acc, 1, { faithful: 1, matched: 0 }, [1, 0, 0], CONTRAST_FLOOR);
    const o = read(out);
    g.free(out); g.free(src);
    this.strander.dispose();
    return { faithful: d.filter((_, k) => k % 4 === 0), matched: d.filter((_, k) => k % 4 === 1), applied: o.filter((_, k) => k % 4 === 0) };
  }

  /**
   * darktable's contrast equalizer over the whole photo, on the scene's L*: returns the target
   * holding the residue and the detail split by power of the amount (.g by mix, .b by mix²,
   * equalizer.ts equalizeParts), the same for every amount; the fold takes the instance's.
   * `drawInput` renders the lightness into a target.
   */
  private textureMap(src: Source, drawInput: (t: Target) => void, captureCoarse = false, slot = -1): Target {
    return this.drain(this.textureMapSteps(src, drawInput, captureCoarse, slot));
  }

  private *textureMapSteps(src: Source, drawInput: (t: Target) => void, captureCoarse = false, slot = -1): Generator<void, Target> {
    const g = this.gpu;
    const { a, b, ia, ib, ga, gb } = this.eqTargets(src.w, src.h);
    const all = amountScales(...wholeSize(src), src.fullW, src.fullH);
    const sc = src.roi && this.inject?.texture?.has(slot) ? regionFineScales(all) : all;
    if (captureCoarse && !this.L.eq!.coarse) {
      const ca = g.target(src.w, src.h, true, true, 'rg'), cb = g.target(src.w, src.h, true, true, 'rg');
      this.L.eq!.coarse = { a: ca, b: cb, pa: g.group([a, ia, ca]), pb: g.group([b, ib, cb]) };
    }
    drawInput(a);
    yield;
    let from = a;
    let to = b;
    let coarseFrom: Target | null = null;
    for (const [i, s] of sc.entries()) {
      g.bind(0, from.tex);
      g.bind(1, coarseFrom?.tex ?? g.blackTexture);
      g.bind(2, i === 0 ? g.blackTexture : from === a ? ia.tex : ib.tex);
      this.eqP.set({ uIn: 0, uCoarse: 1, uImg: 2, uMult: s.mult, uA: s.a, uC: s.c, uSharpen: s.sharpen, uFirst: i === 0 ? 1 : 0, uCoarseCapture: captureCoarse ? 1 : 0, uCoarseOn: isRegionCoarse(s, pxScale(src)) ? 1 : 0 });
      const c = this.L.eq!.coarse;
      const target = captureCoarse ? (to === a ? c!.pa : c!.pb) : to === a ? ga : gb;
      g.draw(this.eqP, target, to.w, to.h);
    yield;
      if (captureCoarse) coarseFrom = to === a ? c!.a : c!.b;
      [from, to] = [to, from];
    }
    if (captureCoarse && coarseFrom) {
      let boundary = this.L.textureBoundaries.get(slot);
      if (boundary && (boundary.target.w !== src.w || boundary.target.h !== src.h)) { g.free(boundary.target); boundary = undefined; }
      if (!boundary) boundary = { target: g.target(src.w, src.h, true, true, 'rg'), source: src };
      const gl = g.gl;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, (coarseFrom as Target).fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, boundary.target.fbo);
      gl.blitFramebuffer(0, 0, src.w, src.h, 0, 0, src.w, src.h, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      boundary.source = src;
      this.L.textureBoundaries.set(slot, boundary);
    }
    return from;
  }

  /**
   * One instance of Texture (kind 0) or Clarity (kind 1) folded into a map of the change in
   * lightness: `acc` (the sum so far, or none) plus the instance's change in `nw`, times its
   * mask when `weighted` (Texture's in nw.a, Clarity's in mask.a). Draws into `to`.
   */
  /**
   * A live drag's stand-in for a region map: the preview's finished map `map` (Texture's or
   * Clarity's change, every instance folded) read at the region's place, times `scale`, into `to`.
   * Coarser than the region's own (the preview has fewer pixels, so none of the finest detail),
   * which the settle render makes exactly (`regionFromPreview`).
   */
  private mapFromPreview(to: Target, map: WebGLTexture, roi: NonNullable<Source['roi']>, scale = 1) {
    const g = this.gpu;
    g.bind(0, g.blackTexture);
    g.bind(1, map);
    g.bind(2, g.blackTexture);
    g.bind(3, g.blackTexture);
    this.foldP.set({ uPrev: 0, uNew: 1, uMask: 2, uPrevOn: 0, uWeighted: 0, uKind: 2, uCoarse: 3, uCoarseOn: 0, uCoarseRoi: [roi.x, roi.y, roi.w, roi.h], uMix: scale });
    g.draw(this.foldP, to, to.w, to.h);
    this.regionFromPreview = true;
  }

  /** Haze removal's stand-in on the region lane: the preview's map `map` read at the region's place. */
  private dehazeStandIn(src: Source, map: WebGLTexture): WebGLTexture {
    const g = this.gpu;
    let to = this.L.dhStandIn;
    if (to && (to.w !== src.w || to.h !== src.h)) { g.free(to); to = null; }
    if (!to) to = this.L.dhStandIn = g.target(src.w, src.h, true, true);
    const roi = src.roi!;
    g.bind(0, g.blackTexture);
    g.bind(1, map);
    g.bind(2, g.blackTexture);
    g.bind(3, g.blackTexture);
    this.foldP.set({ uPrev: 0, uNew: 1, uMask: 2, uPrevOn: 0, uWeighted: 0, uKind: 3, uCoarse: 3, uCoarseOn: 0, uCoarseRoi: [roi.x, roi.y, roi.w, roi.h], uMix: 1 });
    g.draw(this.foldP, to, to.w, to.h);
    this.regionFromPreview = true;
    return to.tex;
  }

  private fold(to: Target, acc: Target | null, nw: Target, kind: 0 | 1, weighted: boolean, mask: Target | null = null, source?: Source, slot = -1, mix = 1) {
    const g = this.gpu;
    g.bind(0, acc?.tex ?? g.blackTexture);
    g.bind(1, nw.tex);
    g.bind(2, mask?.tex ?? g.blackTexture);
    const coarse = kind === 0 && source?.roi ? this.inject?.texture?.get(slot) : null;
    g.bind(3, coarse?.target.tex ?? g.blackTexture);
    const roi = source?.roi;
    this.foldP.set({ uPrev: 0, uNew: 1, uMask: 2, uPrevOn: acc ? 1 : 0, uWeighted: weighted ? 1 : 0, uKind: kind, uCoarse: 3, uCoarseOn: coarse ? 1 : 0, uCoarseRoi: roi ? [roi.x, roi.y, roi.w, roi.h] : [0, 0, 1, 1], uMix: mix });
    g.draw(this.foldP, to, to.w, to.h);
  }

  /**
   * Texture's change in L* over the whole photo: the photo's contrast equalizer instance (at
   * `photoMix`, or none), then each mask's masked instance on its own input (the scene after the
   * instances before it), blended normally by the mask, as darktable runs a second instance.
   * `drawInput(t, slot, acc)` taps the develop pass into t: the photo's input (slot -1), or mask
   * `slot`'s input and value, with the sum so far (`acc`) applied.
   */


  private *textureDeltaSteps(src: Source, photoMix: number | null, masked: Masked[], drawInput: (t: Target, slot: number, acc: Target | null) => void, collectCoarse = true, photoKey = ''): Generator<void, Target> {
    if (!src.roi && !collectCoarse && src.w * src.h > this.spatialTilePixels) {
      const L = this.L, saved = { eq: L.eq, eqPhoto: L.eqPhoto }, g = this.gpu, clip = g.clip;
      L.eq = null; L.eqPhoto = null; L.eqMade = null;
      const tiles = L.textureTiles ??= new SpatialTiles(g, this.tileCopyP);
      const reach = 2 * scales(src.w, src.h, src.fullW, src.fullH, 1).reduce((sum, s) => sum + s.mult, 0)
        * (Number(photoMix !== null) + masked.length);
      try {
        g.clip = null;
        return yield* tiles.render(src.w, src.h, reach, Math.min(SPATIAL_TILE_CORE, Math.floor(Math.sqrt(this.spatialTilePixels))), 'r',
          function* (this: Engine, tile: Tile) {
            L.eqPhoto = null;
            const local = { ...src, w: tile.pw, h: tile.ph,
              roi: { x: tile.px / src.w, y: tile.py / src.h, w: tile.pw / src.w, h: tile.ph / src.h } };
            const result = yield* this.textureDeltaSteps(local, photoMix, masked, (t, slot, acc) => {
              t.area = { x: tile.px, y: tile.py, w: tile.pw, h: tile.ph, fullW: src.w, fullH: src.h };
              drawInput(t, slot, acc);
            }, false);
            return result;
          }.bind(this));
      } finally { this.freeEq(); Object.assign(L, saved); g.clip = clip; }
    }
    if (!src.roi) {
      const active = new Set([...(photoMix !== null ? [-1] : []), ...masked.map(m => m.slot)]);
      for (const [slot, b] of this.L.textureBoundaries) if (!active.has(slot)) { this.gpu.free(b.target); this.L.textureBoundaries.delete(slot); }
    }
    const { d } = this.eqTargets(src.w, src.h);
    let acc: Target | null = null;
    const add = (out: Target, weighted: boolean, mix: number, slot = -1) => {
      const to = acc === d[0] ? d[1] : d[0];
      this.fold(to, acc, out, 0, weighted, null, src, slot, mix);
      acc = to;
    };
    const coarse = !src.roi && collectCoarse;
    if (photoMix !== null) {
      // The photo's decomposition doesn't depend on its amount (equalizer.ts amountScales), so a
      // Texture drag reuses it and only folds again.
      const made = this.L.eqPhoto;
      let out: Target;
      if (made && made.tex === src.tex && made.key === photoKey && (!coarse || made.coarse)) out = made.out;
      else {
        out = yield* this.textureMapSteps(src, (t) => drawInput(t, -1, null), coarse);
        this.L.eqPhoto = { tex: src.tex, key: photoKey, out, coarse };
      }
      add(out, false, photoMix);
    }
    // A masked instance's input carries the sum so far, so it is made again; it reuses the
    // targets the photo's decomposition is kept in.
    if (masked.length) this.L.eqPhoto = null;
    for (const m of masked) {
      add(yield* this.textureMapSteps(src, (t) => drawInput(t, m.slot, acc), coarse, m.slot), true, m.value / 100, m.slot); yield;
    }
    return acc!;
  }

  /** Clarity's change in lightness over the whole photo, as textureDelta: the photo's local laplacian instance, then the masks'. */


  private *clarityDeltaSteps(ll: Ll, photo: number | null, masked: Masked[], drawInput: (t: Target, slot: number, acc: Target | null) => void, source?: Source, collectCoarse = true): Generator<void, Target> {
    const photoLl = photo === null ? null : llParams(photo);
    if (source && !source.roi) {
      const active = new Set([...(photoLl ? [-1] : []), ...masked.map(m => m.slot)]);
      for (const [slot, b] of this.L.clarityBoundaries) if (!active.has(slot)) {
        b.levels.forEach(t => this.gpu.free(t)); if (b.base) this.gpu.free(b.base);
        this.L.clarityBoundaries.delete(slot);
      }
    }
    let acc: Target | null = null;
    const add = (weighted: boolean) => {
      const to = acc === ll.D[0] ? ll.D[1] : ll.D[0];
      // The filter's change is in O[0]; the mask came down through the last image's .a (llcurve's carry).
      this.fold(to, acc, ll.O[0], 1, weighted, (ll.C ?? ll.B)[0]);
      acc = to;
    };
    if (photoLl) {
      yield* this.clarityMapSteps(ll, photoLl, (t) => drawInput(t, -1, null), source, -1, photo!);
      if (source && !source.roi && collectCoarse) this.keepClarityBoundary(ll, source, -1, photo!);
      add(false);
    }
    for (const m of masked) {
      yield* this.clarityMapSteps(ll, llParams(m.value), (t) => drawInput(t, m.slot, acc), source, m.slot, m.value);
      if (source && !source.roi && collectCoarse) this.keepClarityBoundary(ll, source, m.slot, m.value);
      add(true);
    }
    return acc!;
  }

  /** Capture sharpening alone, for the probe: the sharpened source's red channel, and the threshold it used. */
  probeCapture(src: Source, iterations: number, read = true): { red: Float32Array; threshold: number } {
    const gl = this.gpu.gl;
    this.L.csMade = null;
    this.captureSharpened(src, iterations);
    if (!read) {
      // Wait for the GPU, for timing, with a one-pixel read.
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.L.csOut!.fbo);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array(4));
      return { red: new Float32Array(0), threshold: src.capture!.threshold! };
    }
    const px = new Float32Array(src.w * src.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.L.csOut!.fbo);
    gl.readPixels(0, 0, src.w, src.h, gl.RGBA, gl.FLOAT, px);
    return { red: px.filter((_, k) => k % 4 === 0), threshold: src.capture!.threshold! };
  }

  /** The texture equalizer alone on an L* plane, for the probe: the change in L* per pixel. */
  probeEqualizer(L: Float32Array, w: number, h: number, fullW: number, fullH: number, mix: number): Float32Array {
    const gl = this.gpu.gl;
    const src = { w, h, fullW, fullH } as Source;
    this.L.eqMade = null; this.L.eqPhoto = null;
    const out = this.textureMap(src, (t) => {
      const rgba = new Float32Array(w * h * 4);
      L.forEach((v, k) => (rgba[4 * k] = v));
      this.gpu.scratch();
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, rgba);
    });
    const px = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
    return Float32Array.from({ length: w * h }, (_, k) => mix * px[4 * k + 1] + mix * mix * px[4 * k + 2]);
  }

  /** The clarity filter alone on a lightness plane, for the probe: the change in lightness per pixel. */
  probeLocalLaplacian(L: Float32Array, w: number, h: number, uLl: number[], log = false): Float32Array {
    const gl = this.gpu.gl;
    const ll = this.llPyramids(w, h, undefined, log);
    this.L.llMade = null;
    this.clarityMap(ll, uLl, (t) => {
      const rgba = new Float32Array(w * h * 4);
      L.forEach((v, k) => (rgba[4 * k] = v));
      this.gpu.scratch();
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, rgba);
    });
    const px = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, ll.O[0].fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
    return px.filter((_, k) => k % 4 === 0);
  }

  /**
   * The point curve's table (master, red, green, blue at 256 steps; stages/curve.glsl reads it as
   * uniforms): the photo's own, after a saved creative profile's at its Amount.
   */
  private curveTable(recipe: Recipe): number[] {
    const profile = profileSettingsFor(recipe)?.curve ?? null;
    const amount = recipe.lookAmount / 100;
    const key = JSON.stringify([recipe.curve, profile, amount]);
    if (this.curveData && key === this.curveKey) return this.curveData;
    const composed = composedCurveTable(recipe.curve, profile, amount);
    const table = composed ? Array.from(composed) : IDENTITY_CURVE;
    this.curveData = table;
    this.curveKey = key;
    return table;
  }

  /** A look LUT as a 3D texture (Gpu.lutTexture makes it on the scratch unit), kept by id. */
  private lutTexture(lut: LoadedLut, precise = false): WebGLTexture {
    return this.lutTex.get(`${lut.id}:${precise}`, () => {
      if (!lut.film) return this.gpu.lutTexture(textureData(lut), lut.level, lut.eightBit);
      const t = filmTextureData(lut.film);
      return this.gpu.lutTexture(t.data, t.size, false, t.depth, precise);
    });
  }

  /** Keep the previous frame until the optional creative LUT is ready. */
  waiting(recipe: Recipe | null, compare = false): boolean {
    const file = compare ? null : recipeLookFile(recipe);
    const reference = !compare && filmReferenceNeeded(recipe);
    return !!file && lutPending(file) || reference && lutPending(FILM_REFERENCE);
  }

  /** Wait for the optional creative LUT before export or thumbnails. */
  async prepare(recipe: Recipe | null) {
    const file = recipeLookFile(recipe);
    if (file) await loadLut(file);
    if (filmReferenceNeeded(recipe)) await loadLut(FILM_REFERENCE);
  }

  private filmDevGpu: FilmDevGpu | null = null;

  private dropFilmDev() {
    if (this.L.filmDevMade) { this.gpu.free(this.L.filmDevMade.out); this.L.filmDevMade = null; }
  }

  /**
   * Film softness and Film edges (engine/filmdevgpu.ts): darktable spektrafilm's scatter and the
   * spatial part of its DIR couplers, on the photo's light after retouch, for a RAW. Kept until the
   * input or the settings change; while Exposure or white balance is dragged, the result made
   * before stands in (the coupler map follows the light's level) and the settle remakes it.
   */
  private filmDeveloped(src: Source, recipe: Recipe | null, live: boolean): Source {
    if (!recipe || src.mode !== InputMode.SceneLinear || !this.gpu.hdr) return src;
    // Softness to 100 is darktable's scatter amount; past it, its scatter size (1× to 2×).
    const structure = filmStructureOf(recipe);
    const softness = Math.min(structure.softness, 100) / 100, softnessScale = Math.max(1, structure.softness / 100), edges = structure.edges / 100;
    // Film version 2 makes Film structure on the light the film sees (prepareStructure in renderSteps).
    if (softness <= 0 && edges <= 0 || recipe.filmVersion === 2) { this.dropFilmDev(); return src; }
    const look = lookLut(recipe);
    const filmLut = look?.film ? look : lutFor(FILM_REFERENCE);
    if (!filmLut?.film) return src;
    const stock = !!look?.film;
    const u = developUniforms(recipe, { width: 1, height: 1, seed: 0, inputMode: src.mode, store: 1, white: src.white, cameraToWorking: src.camera?.cameraToWorking ?? null, camera: src.camera, look });
    const wb = u.uWbMat as number[], gain = 2 ** (u.uExposure as number);
    const liveKey = JSON.stringify([softness, softnessScale, edges, filmLut.id, stock]);
    const key = JSON.stringify([liveKey, edges > 0 ? [wb, gain] : null]);
    const made = this.L.filmDevMade;
    if (made?.input === src.tex && (made.key === key || live && made.live === liveKey)) {
      if (made.key !== key) this.mapsHeld = true;
      return { ...src, tex: made.out.tex };
    }
    const fd = this.filmDevGpu ??= new FilmDevGpu(this.gpu);
    const out = made?.out.w === src.w && made.out.h === src.h ? made.out : this.gpu.target(src.w, src.h, true);
    if (made && made.out !== out) this.gpu.free(made.out);
    this.L.filmDevMade = null;
    // Made before binding: creating a texture can disturb one (see Gpu.scratch).
    const filmTex = this.lutTexture(filmLut);
    fd.run(src.tex, src.w, src.h, { pixelUm: pixelUmFor(Math.max(...wholeSize(src))), softness, softnessScale, edges, film: { data: filmLut.film, tex: filmTex, stock }, wb, gain }, out);
    fd.release();
    this.gpu.scratch();
    this.gpu.gl.bindTexture(this.gpu.gl.TEXTURE_2D, out.tex);
    this.gpu.gl.generateMipmap(this.gpu.gl.TEXTURE_2D);
    this.gpu.params(true);
    this.L.filmDevMade = { input: src.tex, key, live: liveKey, out };
    this.L.eqMade = null; this.L.eqPhoto = null; this.L.llMade = null; this.L.usmMade = null; this.L.ceMade = null; this.L.ceScene = null; this.L.ceLookMade = null;
    return { ...src, tex: out.tex };
  }

  private blur(a: Target, b: Target, spread: number, iterations: number) {
    const g = this.gpu;
    for (let i = 0; i < iterations; i++) {
      g.bind(0, a.tex);
      this.blurP.set({ uTex: 0, uDir: [spread / a.w, 0] });
      g.draw(this.blurP, b, b.w, b.h);
      g.bind(0, b.tex);
      this.blurP.set({ uTex: 0, uDir: [0, spread / b.h] });
      g.draw(this.blurP, a, a.w, a.h);
    }
  }

  /** Correct the RAW once, before all analysis maps, crop and creative adjustments. Camera
   * JPEG previews already have manufacturer corrections and never enter this pass. */
  /** Noise reduction, before capture sharpening and lens correction: the AI blend, then denoise (profiled). */
  private noiseReduced(src: Source, recipe: Recipe | null, cache: Pick<Lane, 'noiseMade' | 'profMade'> = this.L): Source {
    if (src.captureApplied) return src;
    return this.profiledDenoised(this.aiBlended(src, recipe, cache), recipe, cache);
  }

  /**
   * Strand detail (engine/strands.ts) for this source, or null when it is off or cannot run: the
   * slider's weights, the source's ISO, scale and luminance row, and a key for the caches.
   */
  strandJob(src: Source, recipe: Recipe | null) {
    const strength = noiseStrands(recipe);
    const camera = src.camera;
    if (!(strength > 0) || !src.denoised || !camera || src.mode !== InputMode.SceneLinear || !this.gpu.hdr || !this.gpu.float32) return null;
    const iso = camera.noise && !camera.noise.generic ? camera.noise.iso : 0;
    const luma = strandLuma(camera.cameraToWorking);
    const floor = CONTRAST_FLOOR * (camera.baselineGain || 1);
    const scale = pxScale(src);
    const mix = strandMix(strength);
    return { iso, luma, floor, scale, mix, key: JSON.stringify([strength, iso, luma, floor, scale]) };
  }

  /** Cached RAW strength blend of the AI result, with strand detail added when it is on. */
  private aiBlended(src: Source, recipe: Recipe | null, cache: Pick<Lane, 'noiseMade'>): Source {
    if (!noiseEnabled(recipe) || !src.denoised) return src;
    const amount = recipe!.noiseReduction!.amount / 100;
    if (amount === 0) return src;
    const strands = this.strandJob(src, recipe);
    if (amount === 1 && !strands) return { ...src, tex: src.denoised };
    const key = strands?.key ?? '';
    if (cache.noiseMade?.input !== src.tex || cache.noiseMade.amount !== amount || cache.noiseMade.strands !== key) {
      if (cache.noiseMade) this.gpu.free(cache.noiseMade.out);
      // Fresh texture identity invalidates all downstream analysis caches.
      const out = this.gpu.target(src.w, src.h, true);
      if (strands) {
        this.strander ??= new StrandDetailGpu(this.gpu);
        const acc = this.strander.detail(src.denoised, src.w, src.h, strands.iso, strands.scale, strands.luma, strands.floor);
        this.strander.apply(out, src.tex, src.denoised, acc, amount, strands.mix, strands.luma, strands.floor);
      } else {
        this.gpu.bind(0, src.tex); this.gpu.bind(1, src.denoised);
        this.noiseP.set({ uOriginal: 0, uDenoised: 1, uAmount: amount, uSplit: -1 });
        this.gpu.draw(this.noiseP, out, src.w, src.h);
      }
      cache.noiseMade = { input: src.tex, amount, strands: key, out };
    }
    return { ...src, tex: cache.noiseMade.out.tex };
  }

  /**
   * What denoise (profiled) would run on this source, or null when it is off or cannot run. A RAW
   * runs in darktable's camera domain with the camera's profile; another image, as darktable
   * opens it, on its encoded sRGB values with the generic profile and no white balance.
   */
  profiledJob(src: Source, recipe: Recipe | null): { setup: DenoiseSetup; toDt: Mat3; fromDt: Mat3; encode: boolean; key: string } | null {
    const raw = src.mode === InputMode.SceneLinear;
    const d = effectiveProfiled(recipe, raw);
    if (!profiledEnabled(d) || !this.gpu.float32) return null;
    if (raw && !src.camera) return null;
    const profile = raw ? src.camera!.noise ?? GENERIC_NOISE : GENERIC_NOISE;
    const id: Mat3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const { toDt, fromDt } = raw ? domainMatrices(src.camera!.cameraToWorking, src.camera!.neutral, src.camera!.baselineGain) : { toDt: id, fromDt: id };
    const wb = raw ? wbFromNeutral(src.camera!.neutral) : [1, 1, 1] as Vec3;
    // darktable's roi_in->scale / iscale: this texture's pixels per full-resolution pixel.
    const inScale = Math.min(1, pxScale(src));
    const setup = denoiseSetup(profile, wb, { strength: d.strength, luma: d.luma / 100, chroma: d.chroma / 100, shadows: d.shadows, bias: d.bias }, inScale, src.fullW, src.fullH);
    const encode = src.mode === InputMode.DisplayLinear;
    const key = JSON.stringify([setup, toDt, encode, src.w, src.h]);
    return { setup, toDt, fromDt, encode, key };
  }

  private profiledDenoised(src: Source, recipe: Recipe | null, cache: Pick<Lane, 'profMade'>): Source {
    return this.drain(this.profiledSteps(src, recipe, cache, false));
  }

  /**
   * denoise (profiled), cached per lane. With `defer`, a source it has no result for at all is
   * returned as it is and the render marked inexact; a settings change (a slider drag) rebuilds
   * at once, so the photo follows the slider.
   */
  private *profiledSteps(src: Source, recipe: Recipe | null, cache: Pick<Lane, 'profMade'>, defer: boolean, reduce = 1, live = false): Generator<void, Source> {
    const job = this.profiledJob(src, recipe);
    if (!job) return src;
    const made = cache.profMade;
    // A result made smaller during a drag stands in only while the pointer is still held.
    if (made?.input === src.tex && made.key === job.key && (!made.approx || reduce > 1)) {
      if (made.approx) this.profiledOwed = true;
      // Once the pointer is up the exact result stands, and capture sharpening runs on it again.
      if (!live) made.live = false;
      return { ...src, tex: made.out.tex };
    }
    if (defer && made?.input !== src.tex) { this.profiledOwed = true; return src; }
    if (made) this.gpu.free(made.out);
    cache.profMade = null;
    this.denoiser ??= new ProfiledDenoiser(this.gpu);
    const started = performance.now();
    this.profiledWork.builds++;
    this.profiledWork.sizes.push(`${src.w}x${src.h}${reduce > 1 ? `/${reduce}` : ''}${src.roi ? ' region' : ''}`);
    if (reduce > 1 && src.w / reduce >= 64 && src.h / reduce >= 64) {
      // darktable's darkroom denoises at the zoom's scale (in_scale); so does this, with the
      // copy's own scale, then scales it back up to the source. The settle makes it exact.
      const d = this.denoiser;
      const small = d.reduce(src.tex, src.w, src.h, reduce);
      const smallSrc: Source = { ...src, tex: small.tex, w: small.w, h: small.h };
      const sj = this.profiledJob(smallSrc, recipe)!;
      let denoised: Target | null = null;
      try {
        denoised = d.run(small.tex, small.w, small.h, sj.setup, sj.toDt, sj.fromDt, false, sj.encode);
        const out = d.enlarge(denoised.tex, src.w, src.h);
        cache.profMade = { input: src.tex, key: job.key, out, approx: true, live };
      } finally {
        this.gpu.free(small);
        if (denoised) this.gpu.free(denoised);
      }
      this.profiledOwed = true;
      this.profiledWork.cpuMs += performance.now() - started;
      return { ...src, tex: cache.profMade!.out.tex };
    }
    const out = yield* this.denoiser.steps(src.tex, src.w, src.h, job.setup, job.toDt, job.fromDt, false, job.encode);
    cache.profMade = { input: src.tex, key: job.key, out, live };
    this.profiledWork.cpuMs += performance.now() - started;
    return { ...src, tex: out.tex };
  }

  private lensCorrected(src: Source, recipe: Recipe | null): Source {
    if (src.lensApplied) return src;
    if (src.mode !== InputMode.SceneLinear || !src.lens?.correction || !this.gpu.hdr) return src;
    const [W, H] = wholeSize(src);
    const model = lensSpline(src.lens.correction, W, H, recipe?.lens ?? null, src.camera?.rawCa === true);
    if (!model) return src;
    const key = JSON.stringify([model, src.lens.orientation]);
    if (this.L.lensMade?.input === src.tex && this.L.lensMade.key === key) return { ...src, tex: this.L.lensMade.out.tex };
    if (this.L.lensMade) this.gpu.free(this.L.lensMade.out);
    const out = this.gpu.target(src.w, src.h, true);
    this.gpu.bind(0, src.tex);
    const origin = src.roi ? [Math.round(src.roi.x * W), Math.round(src.roi.y * H)] : [0, 0];
    this.lensP.set({ uTex: 0, uLensCenter: lensCenter(src.lens.orientation ?? 1, src.fullW, src.fullH), uLensOrigin: origin, uLensWhole: [W, H], ...lensUniforms(model), ...lensColourUniforms(src.lens) });
    this.gpu.draw(this.lensP, out, src.w, src.h);
    this.gpu.scratch();
    this.gpu.gl.bindTexture(this.gpu.gl.TEXTURE_2D, out.tex);
    this.gpu.gl.generateMipmap(this.gpu.gl.TEXTURE_2D);
    this.gpu.params(true);
    this.L.lensMade = { input: src.tex, key, out };
    // The target's content changed; downstream maps must not reuse its old pixels.
    this.L.eqMade = null; this.L.eqPhoto = null; this.L.llMade = null; this.L.usmMade = null; this.L.ceMade = null; this.L.ceScene = null; this.L.ceLookMade = null; this.dropFilmDev();
    return { ...src, tex: out.tex };
  }

  /**
   * Run retouch for this engine's interactive view in a worker: while a spot is dragged, the view
   * shows the last finished result and `onDone` asks for a redraw when the next one arrives.
   * Without it (export, thumbnails, the probe) retouch runs in place, so no stale frame is drawn.
   */
  /**
   * The wavelet scale shown in place of the photo while retouching (darktable's "display wavelet
   * scale"), 0 for the photo. Only the interactive view sets it.
   */
  retouchShow = 0;
  /** Active photo only; the queue replaces this context before a changed recipe renders. */
  removeContext: RemoveContext | null = null;

  private removalSetup(src: Source, recipe: Recipe, context = this.removeContext) {
    if (!context) return undefined;
    return { ...removeSetup(context, recipe), encoding: src.mode === InputMode.SceneLinear ? 'scene' as const
      : src.mode === InputMode.DisplayEncoded ? 'srgb' as const : 'linear-srgb' as const };
  }

  /** Prepare all early stages, then read the complete crop with preceding spots at source scale.
   * No view reduction, region source, asynchronous retouch stand-in or later edits are used. */
  *prepareRemove(src: Source, recipe: Recipe, request: PatchRequest, context: RemoveContext): Generator<void, PatchRequest['input']> {
    const job = { request, context, result: undefined as PatchRequest['input'] };
    const steps = this.renderSteps(src, recipe, { target: 'screen', width: src.w, height: src.h, seed: 0, prepare: 'frame', removeInput: job });
    // A suspended foreground region owns this.L and its clip until its next step. Restore
    // them after every submission; removal has a separate lane and never takes over capture's
    // retained full-source job. The denoiser's scratch belongs to each generator invocation.
    const advance = (close = false) => {
      const lane = this.L, clip = this.gpu.clip, inject = this.inject, cacheCapture = this.cacheCapture;
      this.L = this.removalLane; this.gpu.clip = null; this.inject = null; this.cacheCapture = false;
      try { return close ? steps.return(undefined) : steps.next(); }
      finally { this.L = lane; this.gpu.clip = clip; this.inject = inject; this.cacheCapture = cacheCapture; }
    };
    try {
      let next = advance();
      while (!next.done) { this.fenceWork(); yield; next = advance(); }
      return job.result;
    } finally {
      advance(true);
      const lane = this.L;
      this.L = this.removalLane;
      try { this.freeLaneTargets(); } finally { this.L = lane; }
    }
  }

  private collectRemoveInput(src: Source, recipe: Recipe, request: PatchRequest, context: RemoveContext): PatchRequest['input'] {
    const scale = pxScale(src);
    const at = recipe.retouch.findIndex(s => s.id === request.spot);
    const crop = request.crop;
    const x = Math.max(0, Math.floor(crop.x * scale)), y = Math.max(0, Math.floor(crop.y * scale));
    const output = { x, y, w: Math.min(src.w, Math.ceil((crop.x + crop.w) * scale)) - x,
      h: Math.min(src.h, Math.ceil((crop.y + crop.h) * scale)) - y };
    const setup: RetouchSetup = { ...(recipe.retouchScales ?? { scales: 0, mergeFrom: 0 }), show: 0,
      remove: this.removalSetup(src, recipe, context) };
    const prefix = recipe.retouch.slice(0, at + 1);
    const { region, spots } = retouchInputs(prefix, output, src.fullW, src.fullH, scale, src.w, src.h, setup);
    const px = this.retouchRead(src, region);
    retouchReduced(px, region, src.fullW, src.fullH, scale, spots, 1, this.retouchCache, setup);
    return setup.remove?.requests.find(r => r.key === request.key)?.input;
  }

  useRetouchWorker(worker: Worker, onDone: () => void) {
    this.retouchAsync = { worker, onDone, job: null };
    // A failed worker used to leave its job occupied forever, so every later source edit
    // kept showing the old patch. The next redraw can calculate it in place instead.
    const failed = () => {
      if (this.retouchAsync?.worker !== worker) return;
      this.retouchAsync = null;
      worker.terminate();
      onDone();
    };
    worker.onerror = (event) => { event.preventDefault(); failed(); };
    worker.onmessageerror = failed;
    worker.onmessage = (e: MessageEvent<{ id: number; px: Float32Array } | { id: number; error: string }>) => {
      const a = this.retouchAsync;
      const job = a?.job;
      if (!a || !job || job.id !== e.data.id) return;
      if ('error' in e.data) { failed(); return; }
      a.job = null;
      if (!job.released) {
        const lane = this.L;
        try { this.L = job.lane; this.retouchStore(job.src, job.spots, job.list, job.k, job.region, e.data.px, job.removeKey); }
        finally { this.L = lane; }
      }
      onDone();
    };
  }

  /** The source's pixels in `region`, read back as floats. */
  private retouchRead(src: Source, region: Roi): Float32Array {
    const g = this.gpu;
    const gl = g.gl;
    const px = new Float32Array(region.w * region.h * 4);
    this.retouchFbo ??= gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.retouchFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src.tex, 0);
    // Floats can be read straight from a float texture; an 8-bit one goes through a float copy.
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
      && gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.FRAMEBUFFER_ATTACHMENT_COMPONENT_TYPE) === gl.FLOAT) {
      gl.readPixels(region.x, region.y, region.w, region.h, gl.RGBA, gl.FLOAT, px);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return px;
    }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // A source that can't be read directly: through a copy.
    const t = g.target(src.w, src.h, true);
    g.bind(0, src.tex); g.bind(1, src.tex);
    this.noiseP.set({ uOriginal: 0, uDenoised: 1, uAmount: 0, uSplit: -1 });
    g.draw(this.noiseP, t, src.w, src.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(region.x, region.y, region.w, region.h, gl.RGBA, gl.FLOAT, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    g.free(t);
    return px;
  }

  /** A copy of the source with `px` (the retouched region) written in, kept as the retouched source. */
  private retouchStore(src: Source, spots: string, list: RetouchSpot[], k: number, region: Roi, px: Float32Array, removeKey: string): Target {
    const g = this.gpu;
    const gl = g.gl;
    if (this.L.retouchMade) g.free(this.L.retouchMade.out);
    const out = g.target(src.w, src.h, true);
    // A plain copy (the blend at amount 0), then the retouched rectangle put in.
    g.bind(0, src.tex); g.bind(1, src.tex);
    this.noiseP.set({ uOriginal: 0, uDenoised: 1, uAmount: 0, uSplit: -1 });
    g.draw(this.noiseP, out, src.w, src.h);
    g.scratch();
    gl.bindTexture(gl.TEXTURE_2D, out.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, region.x, region.y, region.w, region.h, gl.RGBA, gl.FLOAT, px);
    gl.generateMipmap(gl.TEXTURE_2D);
    g.params(true);
    this.L.retouchMade = { input: src.tex, spots, list, removeKey, k, out, src };
    this.L.eqMade = null; this.L.eqPhoto = null; this.L.llMade = null; this.L.usmMade = null; this.L.ceMade = null; this.L.ceScene = null; this.L.ceLookMade = null; this.dropFilmDev();
    return out;
  }

  /**
   * A stand-in for a region's retouch made from the whole lane's (retouchstand.frag.glsl), kept
   * as the lane's result with k = ∞, so it is shown until the worker's own replaces it but never
   * counts as made.
   */
  private retouchStandIn(src: Source, whole: NonNullable<Lane['retouchMade']>, spots: string, removeKey: string): NonNullable<Lane['retouchMade']> {
    const g = this.gpu, gl = g.gl, roi = src.roi!;
    if (this.L.retouchMade) g.free(this.L.retouchMade.out);
    const out = g.target(src.w, src.h, true);
    // Bilinear from level 0, whatever mipmaps the preview's textures have.
    if (!this.linearSampler) {
      this.linearSampler = gl.createSampler()!;
      gl.samplerParameteri(this.linearSampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.linearSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.linearSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(this.linearSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    g.bind(0, src.tex); g.bind(1, whole.input); g.bind(2, whole.out.tex);
    gl.bindSampler(1, this.linearSampler); gl.bindSampler(2, this.linearSampler);
    try {
      this.retouchStandP.set({ uSharp: 0, uBefore: 1, uAfter: 2, uRoi: [roi.x, roi.y, roi.w, roi.h], uSize: [src.w, src.h] });
      g.draw(this.retouchStandP, out, src.w, src.h);
    } finally { gl.bindSampler(1, null); gl.bindSampler(2, null); }
    g.scratch();
    gl.bindTexture(gl.TEXTURE_2D, out.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    g.params(true);
    this.L.retouchMade = { input: src.tex, spots, list: [], removeKey, k: Infinity, out, src };
    this.L.eqMade = null; this.L.eqPhoto = null; this.L.llMade = null; this.L.usmMade = null; this.L.ceMade = null; this.L.ceScene = null; this.L.ceLookMade = null; this.dropFilmDev();
    return this.L.retouchMade;
  }

  /**
   * darktable's retouch (engine/retouch.ts): a copy of the source with the spots applied on the
   * CPU over the rectangle they touch, as darktable heals on the CPU even on its OpenCL path. It
   * replaces the source for everything after it. Kept until the spots or the source change; each
   * spot's result is kept too, so moving one spot heals only the spots whose input changed.
   */
  private retouched(src: Source, recipe: Recipe | null, k = 1): Source {
    let spots = recipe?.retouch ?? [];
    const scales = recipe?.retouchScales ?? { scales: 0, mergeFrom: 0 };
    const setup: RetouchSetup = { ...scales, show: scales.scales > 0 ? this.retouchShow : 0,
      remove: recipe ? this.removalSetup(src, recipe) : undefined };
    if ((!spots.length && !setup.show) || !this.gpu.hdr) return src;
    const scale = pxScale(src);
    const [wholeW, wholeH] = wholeSize(src);
    const ox = Math.round((src.roi?.x ?? 0) * wholeW), oy = Math.round((src.roi?.y ?? 0) * wholeH);
    if (src.roi) spots = retouchInputs(spots, { x: ox, y: oy, w: src.w, h: src.h }, src.fullW, src.fullH, scale, wholeW, wholeH, setup).spots;
    const global = reducedRegion(spots, src.fullW, src.fullH, scale, wholeW, wholeH, k, setup);
    if (!global) return src;
    const x = Math.max(0, global.x - ox), y = Math.max(0, global.y - oy);
    const region = { x, y, w: Math.min(src.w, global.x + global.w - ox) - x, h: Math.min(src.h, global.y + global.h - oy) - y };
    if (region.w <= 0 || region.h <= 0) return src;
    const inputRegion = { ...region, x: region.x + ox, y: region.y + oy };
    const key = JSON.stringify([spots, scales, setup.show, setup.remove && [setup.remove.base,
      setup.remove.encoding, spots.map(s => [s.id, setup.remove!.patches.get(s.id)?.key])]]);
    const removeKey = JSON.stringify(spots.filter(s => s.tool === 'remove').map(s => [s.id, setup.remove?.patches.get(s.id)?.key]));
    const made = this.L.retouchMade?.input === src.tex ? this.L.retouchMade : null;
    // A result made at a finer scale serves a coarser view (the histogram reuses the view's).
    if (made?.spots === key && made.k <= k) return { ...src, tex: made.out.tex };
    // A spot painted after the ones made: run only it, on their result (#31: on a GFX100 at
    // 100% every stroke re-healed every earlier spot, as the worker's cache can't hold them).
    // That result is kept in half floats, so where the added spot reads what the earlier ones
    // wrote it can differ from running them all by that rounding (at most 1/255 on screen).
    const added = made && made.k === 1 ? appendedSpots(made.list, spots, k, setup) : null;
    const base = added ? { ...src, tex: made!.out.tex } : src;
    const run = added ?? spots;
    const a = this.retouchAsync;
    // The interactive view hands the work to the worker and meanwhile shows what it has: this
    // source's last result, or the same photo's other source (the preview while the full size is
    // retouched after zooming in). A region with nothing of its own yet (just zoomed in past Fit)
    // stands in the whole photo's retouch, scaled into its spots on the GPU (#31: retouching a
    // GFX100 region in place froze the view for seconds). Only a photo with nothing to show yet
    // is retouched in place.
    let stand = made ?? (this.L.retouchMade && src.origin && this.L.retouchMade.src.origin === src.origin ? this.L.retouchMade : null);
    const whole = this.whole.retouchMade;
    if (a && !stand && src.roi && this.L !== this.whole && whole && src.origin && whole.src.origin === src.origin && !whole.src.roi && whole.removeKey === removeKey)
      stand = this.retouchStandIn(src, whole, key, removeKey);
    // A stand-in made before a completed Remove arrived would resurrect the object.
    // Apply changed patch pixels in this submission instead of publishing that stand-in.
    if (a && stand && stand.removeKey === removeKey) {
      this.retouchOwed = true;
      if (!a.job) {
        const id = ++this.retouchJobs;
        a.job = { id, src, spots: key, list: spots, removeKey, k, region, lane: this.L, released: false };
        const px = this.retouchRead(base, region);
        a.worker.postMessage({ id, px, region: inputRegion, W: src.fullW, H: src.fullH, scale, spots: run, k, setup }, [px.buffer]);
      }
      return { ...stand.src, tex: stand.out.tex };
    }
    if (a?.job?.lane === this.L) a.job.released = true;
    const px = this.retouchRead(base, region);
    retouchReduced(px, inputRegion, src.fullW, src.fullH, scale, run, k, this.retouchCache, setup);
    return { ...src, tex: this.retouchStore(src, key, spots, k, region, px, removeKey).tex };
  }

  private freeFilm() {
    const g = this.gpu;
    for (const t of [this.filmShown.live, this.filmShown.exact, this.filmShown.still, this.filmStill, ...this.filmDeltas]) if (t) g.free(t);
    this.filmShown = { live: null, exact: null, still: null };
    this.filmShownKey = null;
    this.filmDeltas = [];
    this.filmStill = null;
    this.filmMade = null;
    this.filmGpu?.free();
  }

  /** A film grain target of this size and kind, made again only when that changes. */
  private filmTarget(t: Target | null, w: number, h: number, hdr: boolean, precise = false, single: boolean | 'rg' = false): Target {
    const format = `${hdr}|${precise}|${single}`;
    if (t && t.w === w && t.h === h && this.filmFormats.get(t) === format) return t;
    if (t) this.gpu.free(t);
    const out = this.gpu.target(w, h, hdr, precise, single);
    this.filmFormats.set(out, format);
    return out;
  }

  /**
   * Develop `src` with `recipe` (null = original) into `target`, or onto the
   * canvas when `target` is 'screen'.
   */
  render(src: Source, recipe: Recipe | null, opts: Parameters<Engine['renderSteps']>[2]): void {
    this.profiledOwed = false;
    this.retouchOwed = false;
    this.profiledWork = { builds: 0, cpuMs: 0, sizes: [] };
    this.drain(this.renderSteps(src, recipe, opts));
  }

  private *reserveSteps(specs: SpareSpec[]): Generator<void> {
    for (const spec of this.gpu.keepSpares(specs, false)) { this.gpu.reserve(...spec); yield; }
  }

  private drain<T>(steps: Generator<void, T>): T {
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
  }

  private *renderSteps(
    src: Source,
    recipe: Recipe | null,
    opts: {
      target: Target | 'screen';
      width: number;
      height: number;
      seed: number;
      compare?: boolean;
      view?: View;
      clipping?: boolean;
      /** Show the original left of this screen x (0 to 1). */
      split?: number;
      /** Frame to show instead of the recipe's crop: a rectangle of the photo straightened by `angle`. */
      frame?: Rect & { angle: number; orient?: Orientation };
      /** Display colour for parts of the frame off the photo. */
      outside?: [number, number, number];
      /** Show Sharpening's contrast mask instead of the photo. */
      sharpenMask?: boolean;
      /** Show this mask (its index in the recipe) over the photo. */
      maskShow?: number | null;
      /** Dither amplitude, one step of the output's depth (1/255 unless set; 1/65535 for 16-bit). */
      dither?: number;
      /** Early-stage source shared by consecutive export readback strips. */
      preparedInput?: { source?: Source };
      /** Draw, instead of the photo, the scene this mask (its index) adjusts at its exposure instance. */
      pick?: number;
      /**
       * The same photo's whole source at preview size. With it, a full-size `src` shown zoomed in
       * is developed only where it is on screen (docs/plans/roi.md).
       */
      whole?: Source;
      /** Make only the whole-photo products a region render takes, into this object; draw nothing. */
      products?: Products;
      /**
       * The view is moving (a zoom or pan gesture): when the region lane does not already hold
       * this view, draw `whole` scaled up instead of building it, and set `stoodIn`, as
       * darktable's darkroom shows its preview pipe until the full pipe has caught up.
       */
      moving?: boolean;
      /**
       * Draw on the canvas at this fraction of its size (a draft while a slider or brush is
       * dragged, as Lightroom does), scaled up to fill it. Everything else is chosen as for the
       * full size, so the next full-size render reuses what the draft made.
       */
      draft?: number;
      /**
       * A slider or brush is being dragged: a region's per-edit maps that are already made at
       * this place are remade over the view only, without the reach around it, as darktable's
       * full pipe never pads its region of interest. Pixels near the view's edges may then differ
       * slightly (the filters see the previous values around the view); the next render without
       * `live` remakes every map exactly, and `inexact` says until then that one is owed.
       */
      live?: boolean;
      /** Internal: the canvas size a draft stands in for, which the choices above are made for. */
      shown?: [number, number];
      /** Internal: shrink the whole source to this first (fitSource), whatever the target. */
      fit?: Fit;
      /**
       * Build this stage's map and the maps before it, then stop: draw nothing and leave every
       * map after it as it was (see `warm`).
       */
      warm?: WarmStage;
      /** Internal: prepare exact maps through this stage without replacing the screen. */
      prepare?: WarmStage | 'frame';
      removeInput?: { request: PatchRequest; context: RemoveContext; result: PatchRequest['input'] };
    },
  ): Generator<void> {
    const g = this.gpu;
    if (opts.preparedInput?.source) src = opts.preparedInput.source;
    // Live colour uses a small, persistent set of float targets. Swapping just these fields
    // keeps all the other preview maps and the exact colour targets in their existing lane.
    if (opts.products && (opts.live || opts.warm === 'color') && !this.inColorDraft) {
      const L = this.L;
      const exact: ColorCache = { ce: L.ce, ceScene: L.ceScene, ceMade: L.ceMade, ceLookMade: L.ceLookMade };
      Object.assign(L, L.ceDraft ?? { ce: null, ceScene: null, ceMade: null, ceLookMade: null });
      this.inColorDraft = true;
      try {
        return yield* this.renderSteps(src, recipe, opts);
      } finally {
        L.ceDraft = { ce: L.ce, ceScene: L.ceScene, ceMade: L.ceMade, ceLookMade: L.ceLookMade };
        Object.assign(L, exact);
        this.inColorDraft = false;
      }
    }
    // An exact render remakes any map a live one held (its key no longer matches).
    if (!opts.live && !opts.warm) this.mapsHeld = false;
    // Live preview colour may have read held Texture maps. Its recipe key already matches the
    // released settings, so a key comparison alone cannot certify that analysis as exact.
    if (!opts.live && !opts.warm && this.L.ceDeltaMade) {
      this.L.ceScene = this.L.ceMade = this.L.ceLookMade = this.L.ceDeltaMade = null;
      const draft = this.L.ceDraft;
      if (draft) draft.ceScene = draft.ceMade = draft.ceLookMade = null;
    }
    if (opts.target === 'screen' && opts.draft !== undefined && opts.draft < 1 && !this.draftTarget) {
      const w = Math.max(1, Math.round(opts.width * opts.draft)), h = Math.max(1, Math.round(opts.height * opts.draft));
      const t = this.outs.get(`draft:${w}x${h}`, () => g.target(w, h, false));
      this.draftTarget = t;
      try {
        yield* this.renderSteps(src, recipe, { ...opts, width: w, height: h, draft: undefined, shown: [opts.width, opts.height] });
      } finally {
        this.draftTarget = null;
      }
      g.bind(0, t.tex); g.bind(1, t.tex);
      this.noiseP.set({ uOriginal: 0, uDenoised: 1, uAmount: 1, uSplit: -1 });
      this.toScreen(this.noiseP, opts.width, opts.height);
      return;
    }
    // Before/after must compare different RAW inputs when noise reduction is on.
    // Composite two finished frames; no extra texture units in the develop pass.
    if (opts.split !== undefined && opts.split >= 0 && !opts.compare && (noiseEnabled(recipe) && src.denoised || this.profiledJob(src, recipe))) {
      const size = `${opts.width}x${opts.height}`;
      const after = this.outs.get(`noise-after:${size}`, () => g.target(opts.width, opts.height, false));
      const before = this.outs.get(`noise-before:${size}`, () => g.target(opts.width, opts.height, false));
      yield* this.renderSteps(src, recipe, { ...opts, split: undefined, target: after });
      yield* this.renderSteps(src, recipe, { ...opts, split: undefined, compare: true, target: before });
      g.bind(0, before.tex); g.bind(1, after.tex);
      this.noiseP.set({ uOriginal: 0, uDenoised: 1, uAmount: 1, uSplit: opts.split });
      if (opts.target === 'screen') this.toScreen(this.noiseP, opts.width, opts.height);
      else g.draw(this.noiseP, opts.target, opts.width, opts.height, false);
      return;
    }
    if (opts.whole && !src.roi && !opts.products && this.L === this.whole) {
      this.stoodIn = false;
      // Reuse the preview while it already contains the display's detail. The region path
      // below keeps the sharp image and scales only effect analysis for the current view.
      if (opts.target === 'screen' && g.hdr && src !== this.viewMade?.source && !hasPerspective(recipe?.transform)) {
        const [sw, sh] = opts.shown ?? [opts.width, opts.height];
        const frame = { ...FULL, ...(opts.frame ?? resolveFrame(recipe, src.frame)) };
        const density = displayDensity(sw, sh, opts.view ?? FULL_VIEW, frame, src.fullW, src.fullH) / pxScale(src);
        if (density <= opts.whole.w / src.w * 1.05) {
          if (!opts.moving) this.freeRegion();
          return yield* this.renderSteps(opts.whole, recipe, { ...opts, whole: undefined });
        }
      }
      const plan = this.regionPlan(src, recipe, opts);
      if (opts.moving && (!plan || !this.regionHolds(src, opts.whole, plan, recipe))) {
        // Keep the lane as it is: the view may come back to it once the gesture ends.
        this.stoodIn = true;
        return yield* this.renderSteps(opts.whole, recipe, { ...opts, whole: undefined, moving: undefined });
      }
      if (plan) return yield* this.regionRenderSteps(src, plan, recipe, opts);
      this.freeRegion();
      // Shown no larger than the whole source holds (zoomed back out): develop that instead.
      // Allow a little more than that while a zoom is between the preview's own resolution and
      // the zoom where a region becomes worth developing: the preview upscaled by up to 1.5× is
      // much cheaper than developing the full-resolution photo for a view that is still broad.
      // Wavelet retouch and its scale viewer need the whole source, so they keep the old limit.
      const view = opts.view ?? FULL_VIEW;
      const frame = opts.frame ?? resolveFrame(recipe, src.frame);
      const [sw, sh] = opts.shown ?? [opts.width, opts.height];
      const shown = Math.max(sw / view.w / frame.w, sh / view.h / frame.h);
      const wholeOnly = (recipe?.retouchScales?.scales ?? 0) > 0 && (this.retouchShow || !!recipe?.retouch.some(s => s.opacity > 0));
      if (shown <= Math.max(opts.whole.w, opts.whole.h) * (wholeOnly ? 1.05 : 1.5)) return yield* this.renderSteps(opts.whole, recipe, { ...opts, whole: undefined });
    }
    const origin = src.tex;
    const picking = opts.pick !== undefined && !!recipe;
    // The picked mask's input: the masks before it have had their say, it and those after none.
    if (picking) recipe = { ...recipe!, masks: recipe!.masks.slice(0, opts.pick) };
    if (!opts.compare && !src.captureApplied) src = yield* this.cachedCaptureSteps(src, recipe);
    if (!opts.compare && !src.captureApplied) {
      src = this.aiBlended(src, recipe, this.L);
      // Only an interactive screen render may show a source before its denoise is made, or (while
      // a pointer is held) a denoise made at the display's density.
      const screen = opts.target === 'screen' && opts.prepare !== 'frame';
      let reduce = 1;
      if (screen && opts.live) {
        const [sw, sh] = opts.shown ?? [opts.width, opts.height];
        const density = displayDensity(sw, sh, opts.view ?? FULL_VIEW, { ...FULL, ...(opts.frame ?? resolveFrame(recipe, src.frame)) }, src.fullW, src.fullH) / pxScale(src);
        if (density > 0 && density < 0.75) reduce = Math.min(4, 2 ** Math.floor(Math.log2(1 / density) + 0.5));
      }
      src = yield* this.profiledSteps(src, recipe, this.L, screen, reduce, screen && !!opts.live);
    }
    // While a noise slider is dragged its result changes every frame, and capture sharpening's 20
    // deconvolution steps after it would hold each frame several hundred ms: the drag shows the
    // photo unsharpened and the settle sharpens it (as the engine's other held maps).
    const denoiseDragged = !!opts.live && !!this.L.profMade?.live && this.L.profMade.out.tex === src.tex;
    if (denoiseDragged) this.profiledOwed = true;
    // Capture sharpening replaces the source for everything after it.
    const iterations = recipe && !opts.compare && !src.captureApplied && !denoiseDragged && src.capture && g.hdr && g.float32 ? iterationsFor(recipe.captureSharpening) : 0;
    if (iterations > 0) src = { ...src, tex: (yield* this.captureSteps(src, iterations, this.L)) };
    src = this.lensCorrected(src, recipe);
    if (opts.preparedInput && !opts.preparedInput.source)
      opts.preparedInput.source = { ...src, captureApplied: true, lensApplied: true };
    const largeStill = src.w * src.h > this.spatialTilePixels && opts.target !== 'screen' && !opts.products && !opts.whole && !src.roi;
    if (largeStill) {
      // Still renders keep only the final early-stage source. Earlier noise/capture copies
      // are no longer read by downstream filters; another render can rebuild them if needed.
      for (const key of ['noiseMade', 'profMade'] as const) {
        const out = this.L[key]?.out;
        if (out && out.tex !== src.tex) { g.free(out); this.L[key] = null; }
      }
      if (this.L.csOut && this.L.csOut.tex !== src.tex) {
        g.free(this.L.csOut); this.L.csOut = null; this.L.csMade = null;
      }
      this.denoiser?.dispose();
    }
    // The masks' raster layers: brushes, and refined masks (drawn below, once the uniforms are
    // known). One texture array, bound to MASK_UNIT just before each draw that reads it.
    const packed = recipe && !opts.compare ? packShapes(recipe.masks, opts.maskShow ?? -1).index : [];
    const brushList = recipe ? brushShapes(recipe.masks, packed) : [];
    // Refinement needs 32-bit targets that filter.
    const jobs: RefineJob[] = recipe && g.hdr && g.float32 ? packed.flatMap((mi, slot) => {
      const m = recipe!.masks[mi];
      const opacity = Math.min(1, Math.max(0, m.opacity / 100));
      return postOperations(m.refine, opacity).length ? [{ slot, refine: m.refine, opacity }] : [];
    }) : [];
    // The masks' haze removal instances (after the photo's own, in mask order). A refined mask is
    // refined again at its instance's input, into stack layers 3 and 4, as darktable refines each
    // instance's mask at its own input.
    const dehazeMasked = recipe && !opts.compare && !picking && g.hdr && g.float32 ? packed.flatMap((mi, slot) => {
      const m = recipe!.masks[mi];
      return maskActive(m) && m.dehaze !== 0 ? [{ slot, strength: m.dehaze / 100, job: jobs.find((j) => j.slot === slot) ?? null }] : [];
    }) : [];
    const dehazeJobs = dehazeMasked.flatMap((m) => (m.job ? [m.job] : []));
    const fixedLayers = dehazeJobs.length ? 4 + Math.floor(dehazeJobs[dehazeJobs.length - 1].slot / 4)
      : jobs.length ? 1 + refinedLayer(jobs[jobs.length - 1].slot) : brushList.length ? 1 : 0;
    // AI objects take the layers after those (from layer 0 when nothing else needs the stack).
    const objectList = recipe ? objectShapes(recipe.masks, packed) : [];
    const objectLayer = fixedLayers;
    const layerCount = fixedLayers + objectLayers(objectList);
    let layers: ReturnType<MaskStack['ensure']> = [];
    if (layerCount && !this.inject?.mask) {
      const [bw, bh] = brushSize(...wholeSize(src));
      layers = this.L.stack.ensure(bw, bh, layerCount);
      if (fixedLayers) this.L.brushes.draw(brushList, layers[0], this.L.stack.generation);
      else this.L.brushes.reset();
      this.L.objects.draw(objectList, layers, objectLayer, this.L.stack.generation);
    } else this.L.stack.release();
    if (!jobs.length) {
      this.L.refiner.release();
      this.L.refineMade = null;
    }
    if (opts.removeInput && recipe) {
      const job = opts.removeInput;
      job.result = this.collectRemoveInput(src, recipe, job.request, job.context);
      return;
    }
    const view = opts.view ?? FULL_VIEW;
    const frame = opts.frame ?? resolveFrame(recipe, src.frame);
    // Retouch replaces the source before haze removal. A view
    // showing the photo at half its working size or less retouches at that scale (1/k), as
    // darktable's darkroom runs at the zoom's scale; an export or a 1:1 view at full size.
    if (!opts.compare) {
      const [sw, sh] = opts.shown ?? [opts.width, opts.height];
      const shown = Math.max(sw / view.w / frame.w, sh / view.h / frame.h) / Math.max(src.w, src.h);
      src = this.retouched(src, recipe, shown < 0.5 ? Math.min(8, Math.floor(1 / shown)) : 1);
      // Film softness and Film edges act on the light that exposes the film, after retouch.
      src = this.filmDeveloped(src, recipe, !!opts.live);
    }
    // Shown smaller than the source holds (Fit): shrink it to that size with darktable's Lanczos3
    // and develop that, instead of sampling the larger source through trilinear mipmaps, which
    // averaged away about half of the finest detail (tools/browser-tests/fit-sharpness.ts).
    const fit = this.fitScale(src, origin, recipe, opts);
    if (fit !== null) src = this.fitSource(src, origin, fit);
    const previousLane = this.L;
    const drawEffects = function* (this: Engine): Generator<void> {
    const directPreview = !!(opts.live && src.roi && this.inject && opts.target === 'screen' &&
      displayDensity(...(opts.shown ?? [opts.width, opts.height]), view, { ...FULL, ...frame }, src.fullW, src.fullH) < pxScale(src));
    let sharpSource: Source | null = null;
    let mapX = 1, mapY = 1;
    if (!directPreview && src.roi && this.inject && opts.target === 'screen' && opts.live && !hasPerspective(recipe?.transform)) {
      const [sw, sh] = opts.shown ?? [opts.width, opts.height];
      const density = displayDensity(sw, sh, view, { ...FULL, ...frame }, src.fullW, src.fullH) / pxScale(src);
      const previous = this.viewMade?.input === src.tex ? this.viewMade.scale : undefined;
      const wanted = workingScale(density, previous);
      const scale = opts.moving && previous !== undefined ? previous : wanted;
      if (scale !== wanted) this.stoodIn = true;
      if (scale < 1) {
        sharpSource = src;
        this.L = this.display;
        this.mapsHeld = true;
        src = this.viewSource({ ...src, capture: undefined }, scale);
        mapX = src.w / sharpSource.w; mapY = src.h / sharpSource.h;
      }
    }
    // Retouch's source can be far from the view. Copy its complete input before scissoring
    // later per-edit maps; otherwise the remote source is left blank in the retouched target.
    // Each per-edit map below narrows it to its own stage's clip (clipTo).
    const scaleRect = (r: PixelRect): PixelRect => {
      const x = Math.max(0, Math.floor(r.x * mapX)), y = Math.max(0, Math.floor(r.y * mapY));
      return { x, y, w: Math.min(src.w, Math.ceil((r.x + r.w) * mapX)) - x, h: Math.min(src.h, Math.ceil((r.y + r.h) * mapY)) - y };
    };
    const rawClips = src.roi && this.inject ? this.regionClip : null;
    const clips = sharpSource && rawClips ? { all: scaleRect(rawClips.all), dehaze: scaleRect(rawClips.dehaze), texture: scaleRect(rawClips.texture),
      color: scaleRect(rawClips.color), clarity: scaleRect(rawClips.clarity), usm: scaleRect(rawClips.usm) } : rawClips;
    const liveClip = sharpSource && this.liveClip ? scaleRect(this.liveClip) : this.liveClip;
    const clipTo = (k: keyof RegionClips) => {
      if (!clips) return;
      // A live render narrows a map whose targets already hold this place (made since the
      // lane's last invalidation); a first build is exact, so nothing stale from elsewhere shows.
      const built = this.L === this.display ? this.displayBuilt : this.regionBuilt;
      const narrow = !!liveClip && k !== 'all' && built.has(k);
      this.gpu.clip = { ...(narrow ? liveClip! : clips[k]), tw: src.w, th: src.h };
      if (narrow) this.regionLive = true;
      if (k !== 'all') built.add(k);
    };
    clipTo('all');
    // Effects that belong to the film (grain, vignette) see the whole uncropped
    // frame at the size it is shown, so cropping enlarges them as it would a negative.
    const look = recipe && !opts.compare ? lookLut(recipe) : null;
    // Their size is the source's, so a quarter turn swaps the shown frame's sides back.
    const fullW = opts.width / view.w / frame.w, fullH = opts.height / view.h / frame.h;
    const turned = !!('orient' in frame && frame.orient && frame.orient.turns % 2);
    const u = developUniforms(recipe, {
      width: turned ? fullH : fullW, height: turned ? fullW : fullH, seed: opts.seed, inputMode: src.mode, store: this.store, compare: opts.compare, white: src.white, cameraToWorking: src.camera?.cameraToWorking ?? null, camera: src.camera, look, maskShow: opts.maskShow,
    });
    u.uTextureLog = (this.detailOrder ?? Engine.detailOrder) === 'log' ? 1 : 0;
    if (opts.dither !== undefined) u.uDither = opts.dither;
    const geo = geometryMatrix({ ...FULL, ...frame }, src.fullW, src.fullH, recipe?.transform);
    u.uGeoU = geo[0];
    u.uGeoV = geo[1];
    u.uGeoW = geo[2];
    // The vignette fits the crop: each source pixel's place in it. Only when it is on, so a crop
    // without one leaves the maps keyed on it (Clarity's) alone.
    if ((u.uVigScale as number) !== 1) [u.uVigGeoU, u.uVigGeoV, u.uVigGeoW] = invert3(geo);
    u.uOutside = opts.outside ?? [0, 0, 0];
    u.uGrainFull = [src.fullW, src.fullH];
    u.uView = [view.x, view.y, view.w, view.h];
    const roi = src.roi ?? { x: 0, y: 0, w: 1, h: 1 };
    u.uRoi = [roi.x, roi.y, roi.w, roi.h];
    Object.assign(u, { uPreviewMapRoi: [roi.x, roi.y, roi.w, roi.h],
      uTexturePreview: 0, uClarityPreview: 0, uDehazePreview: 0, uUsmPreview: 0 });
    // Passes over the source's own pixels (analysis taps): each pixel's place on the whole photo.
    const tapGeo = { uGeoU: [roi.w, 0, roi.x], uGeoV: [0, roi.h, roi.y], uGeoW: [0, 0, 1] };
    u.uMaskObjectLayer = objectLayer;
    u.uMaskRasters = hashKey(`${BrushGpu.key(brushList)}|${ObjectGpu.key(objectList)}|${JSON.stringify(jobs)}`);
    // Haze removal needs 32-bit targets that filter.
    const maskTex = this.inject?.mask ?? this.L.stack.texture;
    // Made before any binding: creating a texture can disturb one (see Gpu.scratch).
    // Film version 2's tables are read at float32 (Gpu.lutTexture precise); version 1 keeps half floats.
    const lutTex = look ? this.lutTexture(look, !!look.film && recipe?.filmVersion === 2) : null;
    // Haze removal needs 32-bit targets that filter.
    const photoDehaze = u.uDehazeOn === 1 && g.hdr && g.float32 && !picking;
    if (dehazeJobs.length) {
      const local = [...(u.uMaskLocal as number[])];
      for (const j of dehazeJobs) local[j.slot * 4 + 2] = 1;
      u.uMaskLocal = local;
    }
    let dehaze: WebGLTexture = g.blackTexture;
    let dehazeTail: WebGLTexture = g.blackTexture;
    u.uDehazeSplit = 0; u.uDehazeTail = 15;
    u.uDehazeOn = 0;
    // The products of a region render need the dehazed whole photo only for the tone equalizer's
    // map and the highlights (halation, glow); otherwise just haze removal's ambient light.
    const early = needsPasses(u);
    // A live region frame may also show the preview's map in place of its own (dehazeStandIn).
    const dehazeWanted = !opts.products || ((opts.live || early.toneEqualizer || early.highlights || early.clarity || early.texture || dehazeMasked.length || recipe?.masks.some(m => maskActive(m) && (m.texture !== 0 || m.clarity !== 0))) && !picking);
    if (opts.products && photoDehaze && !dehazeWanted) opts.products.ambient = this.dehazeAmbient(src, u);
    if (dehazeWanted && (photoDehaze || dehazeMasked.length)) {
      clipTo('dehaze');
      // What a mask's value depends on: the shapes, ranges and opacities of the masks, the brushes, and its refinement.
      const geometry = `${pick(u, ['uMaskCount', 'uMaskShapeCount', 'uMaskShapes', 'uMaskRange', 'uMaskRangeOn'])}|${((u.uMaskMeta as number[] | undefined) ?? []).filter((_, i) => i % 4 === 0)}|${this.L.stack.generation}|${BrushGpu.key(brushList)}|${ObjectGpu.key(objectList)}`;
      const [rw, rh] = refineSize(src.w, src.h);
      const dhInstances = dehazeMasked.map((m) => {
        const maskKey = `${m.slot}|${geometry}|${JSON.stringify(m.job)}`;
        return { slot: m.slot, strength: m.strength, key: `${m.strength}|${maskKey}`, maskKey };
      });
      // A live drag at full resolution that would remake the region's transmission (the first
      // Dehaze frame, its strength crossing zero, an edit before it, a masked instance) shows the
      // preview's map instead, as Texture and Clarity do; a Dehaze drag on one side of zero only folds.
      const dhPreview = src.roi && this.inject && this.liveClip ? this.inject.dehazeMap : undefined;
      if (directPreview && dhPreview) {
        dehaze = dhPreview.tex;
        u.uDehazeOn = 1; u.uDehazeKey = hashKey(`preview|${dhPreview.key}`); u.uDehazePreview = 1;
        this.mapsHeld = true;
      } else if (dhPreview && !this.dehazeFoldsOnly(src, u, photoDehaze, dhInstances)) {
        dehaze = this.dehazeStandIn(src, dhPreview.tex);
        u.uDehazeOn = 1;
        u.uDehazeKey = hashKey(`preview|${dhPreview.key}`);
      } else if (opts.products && (opts.live || opts.warm === 'dehaze') && !dhInstances.length && Math.max(src.w, src.h) > LIVE_ANALYSIS_EDGE) {
        // Bound the transmission analysis while retaining the original sharp image and
        // whole-photo ambient measurement. The settled cache and port maths stay intact.
        const L = this.L, exact = L.dh, inject = this.inject;
        const ambient = this.dehazeAmbient(src, u), ratio = LIVE_ANALYSIS_EDGE / Math.max(src.w, src.h);
        L.dh = L.dhLive;
        this.inject = { ...inject, ambient };
        try {
          dehaze = yield* this.dehazeMapSteps({ ...src, w: Math.round(src.w * ratio), h: Math.round(src.h * ratio) }, u, photoDehaze, [], () => {});
          u.uDehazeKey = hashKey(`live:${u.uDehazeKey}`);
        } finally { L.dhLive = L.dh; L.dh = exact; this.inject = inject; }
      } else dehaze = yield* this.dehazeMapSteps(src, u, photoDehaze, dhInstances, (slot, prev, to) => {
        const job = dehazeMasked.find((m) => m.slot === slot)!.job;
        const draw = (t: Target, uTap: number) => {
          g.bind(0, src.tex);
          for (const unit of [1, 2, 3, 4, 5, 6, 8, 9, 10]) g.bind(unit, g.blackTexture);
          g.bind(DEHAZE_UNIT, prev?.tex ?? g.blackTexture);
          g.bind(15, prev?.blue?.tex ?? g.blackTexture);
          g.bind3d(LUT_UNIT, lutTex);
          this.develop.set({
            ...u, uSrc: 0, uBlurTex: 1, uHalTex: 2, uGlowTex: 3, uTeqTex: 4, uTeqLocal: 0, uFilmStructureTex: 5, uClarityTex: 6, uTextureTex: 8, uUsmTex: 9, uCeTex: 10, uDehazeTex: DEHAZE_UNIT, uDehazeOn: prev ? 1 : 0, uDehazeSplit: prev?.blue ? 1 : 0,
            uView: t.area ? [t.area.x / t.area.fullW, t.area.y / t.area.fullH, t.area.w / t.area.fullW, t.area.h / t.area.fullH] : [0, 0, 1, 1], ...tapGeo, uSplit: -1, uClipShow: 0, uUsmOn: 0, uUsmShowMask: 0, uCeOn: 0, uTextureOn: 0, uClarityOn: 0, uTap, uTapMask: slot, uMaskTap: -1,
          });
          g.bindArray(MASK_UNIT, maskTex);
          g.draw(this.develop, t, t.w, t.h);
        };
        if (job && !this.inject?.mask) this.L.refiner.run([job], rw, rh, rw / src.fullW, layers.slice(2), (_, t) => draw(t, 9));
        draw(to, 10);
      });
    }
    if (this.L.dehazeTiled?.out.tex === dehaze) {
      dehazeTail = this.L.dehazeTiled.out.blue!.tex; u.uDehazeSplit = 1;
    }
    g.bind(15, dehazeTail);
    if (opts.products && u.uDehazeOn === 1) opts.products.dehazeMap = { tex: dehaze, key: u.uDehazeKey as number };
    if (opts.warm === 'dehaze' || opts.prepare === 'dehaze') {
      // A region measures nothing itself: it takes the whole photo's ambient light.
      if (opts.products && photoDehaze) opts.products.ambient = this.dehazeAmbient(src, u);
      return;
    }
    if (jobs.length) {
      const meta = [...(u.uMaskMeta as number[])];
      for (const j of jobs) meta[j.slot * 4 + 3] = 1;
      u.uMaskMeta = meta;
    }
    u.uClipShow = opts.clipping ? 1 : 0;
    u.uSplit = opts.split ?? -1;
    const passes = needsPasses(u);
    // The masks' Texture and Clarity: masked instances after the photo's own, by packed slot.
    const maskedOf = (key: 'texture' | 'clarity'): Masked[] => recipe && !opts.compare ? packed.flatMap((mi, slot) => {
      const m = recipe!.masks[mi];
      return maskActive(m) && m[key] !== 0 ? [{ slot, value: m[key] }] : [];
    }) : [];
    const maskTexture = maskedOf('texture');
    const maskClarity = maskedOf('clarity');
    let hal: WebGLTexture = g.blackTexture;
    let glow: WebGLTexture = g.blackTexture;
    let maskGlow: WebGLTexture = g.blackArray;
    let sharp: WebGLTexture = g.blackTexture;
    // Without float targets the map would be too coarse; the stage then corrects per pixel.
    const teqLocal = passes.toneEqualizer && g.hdr && !picking;
    // Make every texture this render needs before binding any: creating one can
    // disturb a binding (see Gpu.scratch).
    let teq: WebGLTexture = g.blackTexture;
    u.uCurve = u.uCurveOn === 1 && recipe ? this.curveTable(recipe) : IDENTITY_CURVE;
    // Clarity needs float targets and at least two pyramid levels.
    // With detail before Exposure, on log lightness over ten levels (LOG_GAMMAS).
    const detailLog = u.uTextureLog === 1;
    const needsLl = !directPreview && !picking && (passes.clarity || maskClarity.length > 0) && g.hdr && numLevels(src.w, src.h) >= 2;
    const llKeySize = `${src.w}x${src.h}${src.roi ? ':4' : ''}${detailLog ? '|log' : ''}`;
    if (needsLl && !this.L.lls.has(llKeySize)) {
      const specs: SpareSpec[] = [];
      for (let p = 0; p < (detailLog ? 4 : 3); p++) for (let l = 0; l < Math.min(numLevels(src.w, src.h), src.roi ? 5 : Infinity); l++)
        specs.push([levelSize(src.w, l), levelSize(src.h, l), true, false, false]);
      specs.push([src.w, src.h, true, false, true], [src.w, src.h, true, false, true]);
      yield* this.reserveSteps(specs);
    }
    const ll = needsLl ? this.llPyramids(src.w, src.h, src.roi ? 4 : undefined, detailLog) : null;
    // Texture needs float targets and at least one wavelet scale.
    const eqOn = !picking && (passes.texture || maskTexture.length > 0) && g.hdr && scales(...wholeSize(src), src.fullW, src.fullH, 1).length > 0;
    if (eqOn && !directPreview && !largeStill) {
      if (!this.L.eq || this.L.eq.w !== src.w || this.L.eq.h !== src.h)
        yield* this.reserveSteps([...Array.from({ length: 2 }, (): SpareSpec => [src.w, src.h, true, g.float32, false]),
          ...Array.from({ length: 4 }, (): SpareSpec => [src.w, src.h, true, g.float32, true])]);
      this.eqTargets(src.w, src.h);
    }
    // Sharpening needs 32-bit targets, and a radius RawTherapee would blur at this size.
    const usmFull = usmParams(recipe?.sharpen ?? 0, recipe?.sharpenRadius ?? 0.5, recipe?.sharpenMasking ?? 0, recipe?.sharpenVersion);
    // A live whole-photo stand-in must still show a sharpening change when its preview
    // texels are too coarse for the sensor-pixel kernel. The finished pipe keeps its radius.
    const usmScale = opts.products && opts.live
      ? Math.max(pxScale(src), Math.min(1, displayDensity(...(opts.shown ?? [opts.width, opts.height]), view, { ...FULL, ...frame }, src.fullW, src.fullH)))
      : pxScale(src);
    const usmP = usmAtScale(usmFull, usmScale);
    const usmKern = usmKernel(usmP.radius * usmScale);
    const usmOn = !picking && passes.usm && g.hdr && g.float32 && usmKern.length > 1;
    if (usmOn && !directPreview && src.w * src.h <= this.spatialTilePixels) {
      if (!this.L.usm || this.L.usm.w !== src.w || this.L.usm.h !== src.h)
        yield* this.reserveSteps(Array.from({ length: 2 }, (): SpareSpec => [src.w, src.h, true, true, false]));
      this.usmTargets(src.w, src.h);
    }
    // A look's HSL is darktable's colour equalizer instance before the photo's own.
    const lookColor = recipe ? lookColorFor(recipe) : null;
    const ceOn = !picking && passes.colorEq && g.hdr && g.float32 && (!!recipe?.color || !!lookColor);
    const previewColor = opts.live && src.roi ? this.inject?.colorDelta : null;
    // Bound the expensive live effect, not the sharp source or the other preview products.
    // Colour hover warming uses the same size, so the first click can reuse its analysis.
    const colorDraft = ceOn && !!opts.products && (!!opts.live || opts.warm === 'color');
    const colorRatio = colorDraft ? Math.min(1, LIVE_ANALYSIS_EDGE / Math.max(src.w, src.h)) : 1;
    const colorW = Math.max(1, Math.round(src.w * colorRatio)), colorH = Math.max(1, Math.round(src.h * colorRatio));
    const colorScale = colorDraft ? pxScale(src) * colorW / src.w : pxScale(src);
    const highlights = passes.highlights && !picking;
    // A region takes halation and glow from the whole photo.
    const ownHighlights = highlights && !this.inject;
    if (ownHighlights || passes.sharpen) this.chain(src.w, src.h);
    const teqU = { uTeqTex: 4, uTeqLocal: teqLocal ? 1 : 0, uFilmStructureTex: 5 };

    const ch = ownHighlights || passes.sharpen ? this.chain(src.w, src.h) : null;
    if (ch && passes.sharpen) {
      g.bind(0, src.tex);
      this.down.set({ uTex: 0, uTexel: [0.5 / src.w, 0.5 / src.h] });
      g.draw(this.down, ch.hA, ch.hA.w, ch.hA.h);
      this.blur(ch.hA, ch.hB, 1, 1);
      sharp = ch.hA.tex;
    }
    // Refined masks, before anything that reads the masks (they need the scanner sharpness).
    if (jobs.length && !this.inject?.mask) {
      const [rw, rh] = refineSize(src.w, src.h);
      const key = `${rw}x${rh}|${this.L.stack.generation}|${BrushGpu.key(brushList)}|${ObjectGpu.key(objectList)}|${pick(u, BEFORE_MASKS)}|${JSON.stringify(jobs)}`;
      if (this.L.refineMade?.tex !== src.tex || this.L.refineMade.key !== key) {
        this.L.refiner.run(jobs, rw, rh, rw / src.fullW, layers, (slot, t) => {
          g.bind(0, src.tex);
          g.bind(1, sharp);
          for (const unit of [2, 3, 4, 5, 6, 8, 9, 10]) g.bind(unit, g.blackTexture);
          g.bind(DEHAZE_UNIT, dehaze);
          g.bind3d(LUT_UNIT, lutTex);
          this.develop.set({
            ...u, uSrc: 0, uBlurTex: 1, uHalTex: 2, uGlowTex: 3, uTeqTex: 4, uTeqLocal: 0, uFilmStructureTex: 5, uClarityTex: 6, uTextureTex: 8, uUsmTex: 9, uCeTex: 10, uDehazeTex: DEHAZE_UNIT,
            uView: [0, 0, 1, 1], ...tapGeo, uSplit: -1, uClipShow: 0, uUsmOn: 0, uUsmShowMask: 0, uCeOn: 0, uTextureOn: 0, uClarityOn: 0, uTap: 6, uMaskTap: slot,
          });
          g.bindArray(MASK_UNIT, maskTex);
          g.draw(this.develop, t, t.w, t.h);
        });
        this.L.refineMade = { tex: src.tex, key };
      }
    }
    let toneAnalysis: ToneAnalysis | undefined;
    const pull = (u.uHighlightPull as number | undefined) ?? 0;
    if ((u.uToneOn === 1 || pull > 0) && !picking) {
      toneAnalysis = this.inject?.toneAnalysis ?? (this.L.adaptiveTone ??= new AdaptiveToneGpu(g, this.toneAnalysisP)).analyze(src.tex, u, dehaze);
      if (u.uToneOn === 1) {
        const [shadows, highlights, blacks, whites] = u.uToneControls as number[];
        const transform = adaptiveToneTransform(toneAnalysis, { shadows, highlights, blacks, whites });
        u.uToneCurve = transform.curve; u.uToneBlack = transform.black; u.uToneWhite = transform.white;
      }
      // Highlights processing 3 eases off towards the photo's own white (highlightllf.ts); Whites reads
      // the level after it (whitellf.ts), so the shared factors are refitted with both.
      if (pull > 0) {
        const f = localToneFactors(100 * ((u.uShadowLift as number | undefined) ?? 0), -100 * pull, toneAnalysis, 100 * ((u.uLocalWhites as number | undefined) ?? 0));
        u.uLocalToneF0 = f.slice(0, 4); u.uLocalToneF1 = f.slice(4, 8);
      }
    }
    if (teqLocal && this.inject?.teqAtlas) u.uTeqAtlas = this.inject.teqAtlas;
    if (teqLocal) teq = this.inject ? this.inject.teq ?? g.blackTexture : this.toneEqualizerMap(src, u, maskTex, dehaze);
    if (highlights && this.inject) {
      hal = this.inject.hal ?? g.blackTexture;
      glow = this.inject.glow ?? g.blackTexture;
      maskGlow = this.inject.maskGlow ?? g.blackArray;
    } else if (ch) {
      if (highlights && ((u.uHal as number) > 0 && u.uHalModel === 1 || (u.uGlow as number) > 0 && u.uGlowModel !== 2)) {
        const { levels, pyramid } = ch;
        g.bind(0, src.tex);
        g.bind(4, teq);
        g.bind(DEHAZE_UNIT, dehaze);
        this.extract.set({ ...u, ...teqU, uSrc: 0, uOpticsSource: 0, uDehazeTex: DEHAZE_UNIT, uTexel: [1 / src.w, 1 / src.h] });
        g.bindArray(MASK_UNIT, maskTex);
        g.draw(this.extract, levels[0], levels[0].w, levels[0].h);
        for (let i = 1; i < levels.length; i++) this.downsample(levels[i - 1], levels[i]);
        const halLevel = levels[pyramid.halation];
        const glowLevel = levels[pyramid.glow];
        const hp = blurPlan(halLevel.w, HALATION_SIGMA);
        const gp = blurPlan(glowLevel.w, GLOW_SIGMA);
        this.blur(halLevel, ch.halTmp, hp.spread, hp.iterations);
        this.blur(glowLevel, ch.glowTmp, gp.spread, gp.iterations);
        hal = halLevel.tex;
        glow = glowLevel.tex;
      }
    }
    const maskedGlow = maskGlowInstances(u);
    if (ch && ownHighlights && recipe && ((u.uHalModel as number) >= 2 && recipe.halation > 0 || u.uGlowModel === 2 && recipe.glow > 0 || maskedGlow.length)) {
      const [ow, oh] = opticsSize(src.w, src.h);
      const optics = ch.optics ??= new OpticsGpu(g, ow, oh);
      const key = `${this.L.stack.generation}|${pick(u, OPTICS_INPUT)}|${teqLocal}`;
      const maps = optics.render(src.tex, key, {
        halation: (u.uHalModel as number) >= 2 && recipe.halation > 0,
        glow: u.uGlowModel === 2 && recipe.glow > 0,
        halationSize: recipe.halationSize, glowSize: recipe.glowSize, glowAmount: recipe.glow, glowFilter: (recipe.glowFilter ?? 'black-pro-mist'),
      }, target => {
        g.bind(0, src.tex); g.bind(1, sharp); g.bind(4, teq); g.bind(DEHAZE_UNIT, dehaze);
        g.bindArray(MASK_UNIT, maskTex);
        this.extract.set({ ...u, ...teqU, uSrc: 0, uBlurTex: 1, uOpticsSource: 1, uDehazeTex: DEHAZE_UNIT, uTexel: [.25 / target.w, .25 / target.h] });
        g.draw(this.extract, target, target.w, target.h);
      });
      if (maps.halation) hal = maps.halation;
      if (maps.glow) glow = maps.glow;
      // Each mask's Glow blurs its own input: the photo's optics and the earlier masks' Glow applied.
      maskGlow = optics.renderMasked(src.tex, `${key}|${pick(u, PHOTO_OPTICS)}`, maskedGlow, (target, slot, fields) => {
        g.bind(0, src.tex); g.bind(1, sharp); g.bind(2, hal); g.bind(3, glow); g.bind(4, teq); g.bind(DEHAZE_UNIT, dehaze);
        g.bindArray(MASK_UNIT, maskTex);
        g.bindArray(MASK_GLOW_UNIT, fields);
        this.extract.set({ ...u, ...teqU, uSrc: 0, uBlurTex: 1, uHalTex: 2, uGlowTex: 3, uOpticsSource: 2, uMaskGlowUpTo: slot, uDehazeTex: DEHAZE_UNIT, uTexel: [.25 / target.w, .25 / target.h] });
        g.draw(this.extract, target, target.w, target.h);
      }) ?? g.blackArray;
    }
    g.bindArray(MASK_GLOW_UNIT, maskGlow);
    if (opts.products) {
      Object.assign(opts.products, { toneAnalysis, teq: teqLocal ? teq : undefined, teqAtlas: teqLocal ? u.uTeqAtlas as number[] : undefined, hal, glow, maskGlow, mask: maskTex, ambient: photoDehaze ? this.dehazeAmbient(src, u) : null });
      opts.products.maskedAmbient = new Map(dehazeMasked.flatMap((m, i) => this.L.dhMasked[i]?.ambient ? [[m.slot, this.L.dhMasked[i].ambient!] as const] : []));
      if (!passes.clarity && !passes.texture && !maskClarity.length && !maskTexture.length && !colorDraft && !(opts.live && passes.usm)) return;
    }

    let usm: WebGLTexture = g.blackTexture;
    // Film structure's change to the light the film sees (prepareStructure); unit 5.
    let structureTex: WebGLTexture = g.blackTexture;
    let ceTex: WebGLTexture = g.blackTexture;
    let ceBlue: WebGLTexture = g.blackTexture;
    let ceMode = ceOn ? 1 : 0;
    const bindDevelop = (clarity: WebGLTexture) => {
      g.bind(0, src.tex);
      g.bind(1, sharp);
      g.bind(2, hal);
      g.bind(3, glow);
      g.bindArray(MASK_GLOW_UNIT, maskGlow);
      g.bind(4, teq);
      g.bind(5, structureTex);
      g.bind(6, clarity);
      g.bind(8, texture);
      g.bind(9, usm);
      g.bind(10, ceTex);
      g.bind(14, ceBlue);
      g.bind(DEHAZE_UNIT, dehaze);
      g.bind(15, dehazeTail);
      g.bind3d(LUT_UNIT, lutTex);
    };
    // A pass over the whole source that stops at a filter's input (see uTap in develop.frag).
    const tap = (t: Target, uTap: number, extra: Uniforms) => {
      this.develop.set({
        ...u, ...teqU, uSrc: 0, uBlurTex: 1, uHalTex: 2, uGlowTex: 3, uClarityTex: 6, uTextureTex: 8, uUsmTex: 9,
        uDehazeTex: DEHAZE_UNIT, uView: t.area ? [t.area.x / t.area.fullW, t.area.y / t.area.fullH, t.area.w / t.area.fullW, t.area.h / t.area.fullH] : [0, 0, 1, 1], ...tapGeo,
        uSplit: -1, uClipShow: 0, uUsmOn: 0, uUsmShowMask: 0, uTextureTile: [0, 0, 1, 1], uCeTex: 10, uCeBlue: 14, uCeSplit: ceBlue !== g.blackTexture ? 1 : 0, uCeOn: ceMode, uTap, ...extra,
      });
      g.bindArray(MASK_UNIT, maskTex);
      g.draw(this.develop, t, t.w, t.h);
    };
    // Each map depends on the photo and everything before it, not on the view or crop.
    // Each map is kept until something upstream of it changes (BEFORE_TEXTURE and on).
    // Keep region handoff data for the screen/preview, without allocating export-sized copies.
    // A cached screen render also serves histogram reads; only a missing handoff needs a refresh.
    const collectCoarse = !src.roi && (!!opts.products || opts.target === 'screen');
    // Everything up to Texture's output: what the stages after it depend on.
    const sceneKey = `${src.w}x${src.h}|${pick(u, BEFORE_TEXTURE)}|${pick(u, TEXTURE_STAGE)}|${JSON.stringify(maskTexture)}`;
    // Texture's own map. With detail before Exposure, the photo's instance depends only on the
    // stages before Exposure; a masked instance's mask reads the exposed pixel, so it doesn't.
    const textureLog = u.uTextureLog === 1;
    const textureKey = textureLog && !maskTexture.length ? `${src.w}x${src.h}|${pick(u, BEFORE_TEXTURE_LOG)}|${pick(u, TEXTURE_STAGE)}` : sceneKey;
    // The photo's own decomposition: everything its input depends on, but not its amount.
    const photoTextureKey = `${src.w}x${src.h}|${pick(u, textureLog ? BEFORE_TEXTURE_LOG : BEFORE_TEXTURE)}|${pick(u, TEXTURE_INPUT)}`;
    // The prefilter's Gaussian kernels depend on the source/full-resolution ratio.
    const ceSceneKey = `${sceneKey}|${colorScale}|${colorW}x${colorH}`;
    const lookKey = lookColor ? JSON.stringify(lookColor) : '';
    const ceKey = `${ceSceneKey}|${pick(u, COLOR_STAGE)}|${JSON.stringify(recipe?.color ?? null)}|${lookKey}`;
    // With detail before Exposure, Clarity's input is the log lightness after Texture: Texture's
    // map and what it read. A masked instance's mask reads the exposed pixel, so then everything
    // up to Texture's output.
    // Without masked instances the photo's map is keyed on its amount's sign only: on one side of
    // zero the filter's change is proportional to the amount (clarityScale), so a drag scales it.
    // Film structure (film version 2) changes the light at the film stage, so every map made from the
    // print after it (Clarity before Exposure excepted, Sharpening) is keyed on it (prepareStructure).
    const structure = recipe?.filmVersion === 2 && src.mode === InputMode.SceneLinear && g.hdr && !opts.compare && !picking ? filmStructureOf(recipe) : null;
    // Spectral Film's scanner sharpening changes the scan, before Clarity and Sharpening, so they are
    // keyed on it too (prepareScan). Its blur is in full-resolution pixels: null when too small to act.
    const scanSigma = recipe?.scanSharpening && u.uFilmOn === 1 && g.hdr && !opts.compare && !picking ? scanUsmSigma(pxScale(src)) : null;
    const structureKey = (structure && (structure.edges > 0 || structure.softness > 0) ? `|structure:${structure.edges},${structure.softness}` : '')
      + (scanSigma ? `|scan:${scanSigma}` : '');
    const photoClarity = passes.clarity ? recipe!.clarity : 0;
    const scalable = !!ll && passes.clarity && !maskClarity.length;
    const clarityStage = scalable ? `sign:${Math.sign(photoClarity)}` : pick(u, CLARITY_STAGE);
    const llKey = detailLog
      ? `${maskClarity.length ? sceneKey : textureKey}|log|${clarityStage}|${JSON.stringify(maskClarity)}`
      : `${ceKey}|${pick(u, BEFORE_CLARITY)}|${clarityStage}|${JSON.stringify(maskClarity)}${structureKey}`;
    // Sharpening reads the print, after everything up to it, Clarity included (its amount too).
    const usmKey = `${detailLog ? `${ceKey}|${pick(u, BEFORE_CLARITY)}|${llKey}${structureKey}` : llKey}|${photoClarity}|${recipe?.sharpen},${recipe?.sharpenRadius},${recipe?.sharpenMasking},${recipe?.sharpenVersion}|${usmScale}`;
    // A live drag holds each of these maps as made before it while its own settings stay the
    // same, even though an edit before it moved (Capture One's trick: the stages after the
    // dragged one keep their change in lightness); the dragged stage's own map stays live, and
    // the settle remakes every held one exactly (`inexact`). Colour and the tone equalizer are
    // never held: their maps are the picture's brightness and colours, not a change.
    // Where the masks are, not what they do (uMaskMeta's opacity and refined flag, not its
    // exposure gain): a masked instance's map is held only while its mask stays put.
    const meta = (u.uMaskMeta as number[] | undefined) ?? [];
    const shapes = `${pick(u, ['uMaskCount', 'uMaskShapeCount', 'uMaskShapes', 'uMaskRange', 'uMaskRangeOn', 'uMaskRasters'])}|${meta.filter((_, i) => i % 4 === 0 || i % 4 === 3)}|${this.L.stack.generation}|${JSON.stringify(recipe?.masks.map(m => m.refine) ?? null)}`;
    const textureOwn = `${textureLog}|${pick(u, TEXTURE_STAGE)}|${JSON.stringify(maskTexture)}|${maskTexture.length ? shapes : ''}`;
    const clarityOwn = `${detailLog}|${clarityStage}|${JSON.stringify(maskClarity)}|${maskClarity.length ? shapes : ''}`;
    const usmOwn = `${recipe?.sharpen},${recipe?.sharpenRadius},${recipe?.sharpenMasking},${recipe?.sharpenVersion}`;
    const holds = (made: { tex: WebGLTexture; key: string; own: string } | null, key: string, own: string) => {
      if (!made || made.tex !== src.tex) return false;
      if (made.key === key) return true;
      if (!opts.live || made.own !== own) return false;
      this.mapsHeld = true;
      return true;
    };
    let texture: WebGLTexture = g.blackTexture;
    if (picking) {
      if (opts.target === 'screen') throw Error('A pick renders into a target');
      bindDevelop(g.blackTexture);
      tap(opts.target, 5, { uView: u.uView, uGeoU: u.uGeoU, uGeoV: u.uGeoV, uGeoW: u.uGeoW, uTextureOn: 0, uClarityOn: 0, uCeOn: 0 });
      return;
    }
    // A live drag at full resolution that would remake the region's decomposition (an edit before
    // Texture, or a masked instance) shows the preview's map instead; a Texture drag only folds.
    const preview = src.roi && this.inject && this.liveClip ? this.inject : null;
    const photoTexture = this.L.eqPhoto;
    const textureFolds = passes.texture && !maskTexture.length && photoTexture?.tex === src.tex && photoTexture.key === photoTextureKey;
    if (eqOn && directPreview && preview?.textureMap) {
      texture = preview.textureMap; u.uTexturePreview = 1; this.mapsHeld = true;
    } else if (eqOn && this.L.eqMade && (!collectCoarse || this.L.eqMade.coarse) && holds(this.L.eqMade, textureKey, textureOwn)) texture = this.L.eqMade.out.tex;
    else if (eqOn && preview?.textureMap && !textureFolds) {
      if (clips) this.gpu.clip = { ...clips.texture, tw: src.w, th: src.h };
      const to = this.eqTargets(src.w, src.h).d[0];
      this.mapFromPreview(to, preview.textureMap, src.roi!);
      // d[0] no longer holds the map eqMade names.
      this.L.eqMade = null;
      texture = to.tex;
    } else if (eqOn) {
      clipTo('texture');
      const out = yield* this.textureDeltaSteps(src, passes.texture ? (u.uTextureMix as number) : null, maskTexture, (t, slot, acc) => {
        bindDevelop(g.blackTexture);
        if (slot < 0) tap(t, 2, { uTextureOn: 0, uClarityOn: 0 });
        else {
          g.bind(8, acc?.tex ?? g.blackTexture);
          tap(t, 7, { uTextureOn: acc ? 1 : 0, uClarityOn: 0, uTapMask: slot,
            uTextureTile: t.area ? [t.area.x / t.area.fullW, t.area.y / t.area.fullH, t.area.w / t.area.fullW, t.area.h / t.area.fullH] : [0, 0, 1, 1] });
        }
      }, collectCoarse, photoTextureKey);
      this.L.eqMade = { tex: src.tex, key: textureKey, own: textureOwn, out, coarse: collectCoarse };
      texture = out.tex;
    }
    if (opts.products) {
      if (eqOn) {
        opts.products.texture = this.L.textureBoundaries;
        opts.products.textureMap = texture;
      }
      if (!passes.clarity && !maskClarity.length && !colorDraft && !(opts.live && passes.usm)) return;
    }
    if (opts.warm === 'texture' || opts.prepare === 'texture') return;
    // Whether Clarity's map is reused (held or scaled) rather than made: decided before the colour
    // map, which only its making reads when collecting products.
    const made = ll && this.L.llMade && (!collectCoarse || this.L.llMade.coarse) && holds(this.L.llMade, llKey, clarityOwn) ? this.L.llMade : null;
    // The map made at another amount, scaled (exact over the whole photo, which makes it at ±100 so
    // the half-float map's rounding only ever shrinks). A region's own map has its boundary's change
    // at any amount, so it is made at the amount, scales only while dragging and is made again after.
    const region = !!src.roi && !!this.inject;
    const buildAmount = scalable && !region ? 100 * Math.sign(photoClarity) : photoClarity;
    const scale = made && made.amount !== photoClarity ? clarityScale(photoClarity, made.amount) : 1;
    const clarityReused = !!made && scale !== null && (!region || scale === 1 || !!this.liveClip);
    // Live regional colour comes from the preview too, even when Clarity is held or absent.
    // Exact products still skip colour when nothing reads it.
    const ceNeeded = ceOn && !(opts.products && clarityReused && !colorDraft);
    if (ceNeeded && this.L.ceMade?.tex === src.tex && this.L.ceMade.key === ceKey) {
      ceTex = this.L.ceMade.out.tex; ceBlue = this.L.ceMade.out.blue?.tex ?? g.blackTexture;
    }
    else if (ceNeeded && previewColor) {
      ceTex = previewColor;
      ceMode = 2;
      u.uCeRoi = [roi.x, roi.y, roi.w, roi.h];
      this.regionFromPreview = true;
    } else if (ceNeeded) {
      clipTo('color');
      // The equalizer's input: the scene after texture, analysed, at every source pixel.
      const analyseScene = (t: Target) => {
        bindDevelop(g.blackTexture);
        tap(t, 4, { uTextureOn: eqOn ? 1 : 0, uClarityOn: 0, uCeOn: 0 });
      };
      let out: Target;
      if (colorW * colorH > this.spatialTilePixels) {
        const colors = [lookColor, recipe?.color].filter((c): c is ColorAdjust => !!c);
        out = yield* this.colorEqTiles(colorW, colorH, colorScale, colors, u, analyseScene);
      } else if (lookColor) {
        // The look's instance first, kept in its own target while the photo's own HSL changes.
        const lookOut = this.ceLookTarget(colorW, colorH);
        const made = `${ceSceneKey}|${pick(u, COLOR_STAGE)}|${lookKey}`;
        if (this.L.ceLookMade?.tex !== src.tex || this.L.ceLookMade.key !== made) {
          yield* this.colorEqSteps(colorW, colorH, colorScale, lookColor, u, analyseScene, null, lookOut);
          this.L.ceLookMade = { tex: src.tex, key: made };
        }
        out = recipe!.color
          ? yield* this.colorEqSteps(colorW, colorH, colorScale, recipe!.color, u, (t) => this.ceAnalyseFrom(lookOut, t), { tex: src.tex, key: `${ceSceneKey}|look:${made}` })
          : lookOut;
      } else out = yield* this.colorEqSteps(colorW, colorH, colorScale, recipe!.color!, u, analyseScene, { tex: src.tex, key: ceSceneKey });
      this.L.ceMade = { tex: src.tex, key: ceKey, out };
      ceTex = out.tex;
      ceBlue = out.blue?.tex ?? g.blackTexture;
    }
    if (opts.products && colorDraft) {
      const L = this.L;
      if (!L.ceDelta || L.ceDelta.w !== colorW || L.ceDelta.h !== colorH) {
        if (L.ceDelta) g.free(L.ceDelta);
        L.ceDelta = g.target(colorW, colorH, true, true);
        L.ceDeltaMade = null;
      }
      if (L.ceDeltaMade !== L.ceMade) {
        bindDevelop(g.blackTexture);
        tap(L.ceDelta, 14, { uTextureOn: eqOn ? 1 : 0, uClarityOn: 0 });
        L.ceDeltaMade = L.ceMade;
      }
      opts.products.colorDelta = L.ceDelta.tex;
    }
    if (opts.warm === 'color' || opts.prepare === 'color') return;
    let displayColor: WebGLTexture | null = null;
    if (sharpSource && ceOn && ceMode === 1 && this.L.ceMade) {
      const L = this.L;
      if (!L.ceDisplayDelta || L.ceDisplayDelta.w !== colorW || L.ceDisplayDelta.h !== colorH) {
        if (L.ceDisplayDelta) g.free(L.ceDisplayDelta);
        L.ceDisplayDelta = g.target(colorW, colorH, true, true);
        L.ceDisplayDeltaMade = null;
      }
      if (L.ceDisplayDeltaMade !== L.ceMade) {
        bindDevelop(g.blackTexture);
        tap(L.ceDisplayDelta, 14, { uTextureOn: eqOn ? 1 : 0, uClarityOn: 0 });
        L.ceDisplayDeltaMade = L.ceMade;
      }
      displayColor = L.ceDisplayDelta.tex;
    }
    let clarity: WebGLTexture = g.blackTexture;
    // Film structure (film version 2): Film softness and Film edges on the light the film sees, after
    // every scene adjustment, as darktable runs spektrafilm after them (filmdev.ts filmStructureLight).
    // Tap 15 writes that light, FilmDevGpu makes the change, and the develop pass adds it before the
    // film or profile (uFilmStructure, its scale). A live drag holds it; one of Film structure scales it.
    const prepareStructure = function* (this: Engine): Generator<void> {
      const L = this.L;
      const drop = () => { if (L.filmStructMade) { g.free(L.filmStructMade.out); L.filmStructMade = null; } };
      if (!recipe || !structure || structure.edges <= 0 && structure.softness <= 0) { drop(); return; }
      const look = lookLut(recipe);
      const filmLut = look?.film ? look : lutFor(FILM_REFERENCE);
      if (!filmLut?.film) return;
      const stock = !!look?.film;
      const softness = Math.min(structure.softness, 100) / 100, softnessScale = Math.max(1, structure.softness / 100), edges = structure.edges / 100;
      const amount = Math.max(softness, edges), pixelUm = pixelUmFor(Math.max(...wholeSize(src)));
      const shape = JSON.stringify([softness / amount, edges / amount, softnessScale, filmLut.id, stock, pixelUm, src.w, src.h]);
      const key = `${shape}|${amount}|${ceKey}|${pick(u, BEFORE_FILM)}|${detailLog ? `${llKey}|${photoClarity}` : ''}|${L.stack.generation}`;
      const made = L.filmStructMade;
      if (made?.input === src.tex && (made.key === key || opts.live && made.shape === shape)) {
        if (made.key !== key) this.mapsHeld = true;
        structureTex = made.out.tex; u.uFilmStructure = amount / made.amount;
        return;
      }
      // Made before binding: creating a texture can disturb one (see Gpu.scratch).
      const filmTex = this.lutTexture(filmLut);
      const scene = g.target(src.w, src.h, true);
      const out = made?.out.w === src.w && made.out.h === src.h ? made.out : g.target(src.w, src.h, true);
      if (made && out !== made.out) g.free(made.out);
      L.filmStructMade = null;
      const clip = g.clip;
      g.clip = null;
      try {
        bindDevelop(clarity);
        u.uFilmStructure = 0;
        tap(scene, 15, { uTextureOn: eqOn ? 1 : 0, uClarityOn: detailLog && (ll || previewClarity) ? 1 : 0 });
        yield;
        const fd = this.filmDevGpu ??= new FilmDevGpu(g);
        fd.run(scene.tex, src.w, src.h, { pixelUm, softness, softnessScale, edges, film: { data: filmLut.film, tex: filmTex, stock }, wb: [1, 0, 0, 0, 1, 0, 0, 0, 1], gain: 1, structure: true }, out);
        fd.release();
      } finally {
        g.clip = clip;
        g.free(scene);
      }
      L.filmStructMade = { input: src.tex, key, shape, amount, out };
      structureTex = out.tex; u.uFilmStructure = 1;
    }.bind(this);
    // Spectral Film's scanner sharpening (scanusm.ts): darktable spektrafilm's unsharp mask on the
    // scan. Tap 16 writes the scan (after Film structure), the scanusm passes make the change, and the
    // develop pass adds it to the scan (stages/film.glsl) from unit 1, the legacy scanner sharpness's,
    // which is off whenever this is on (params.ts). A live drag holds it, as it does Film structure.
    const prepareScan = function* (this: Engine): Generator<void> {
      const L = this.L;
      u.uScanUsmOn = 0;
      if (!scanSigma) { if (L.scanUsmMade) { g.free(L.scanUsmMade.out); L.scanUsmMade = null; } return; }
      const shape = `${scanSigma}|${src.w}x${src.h}`;
      const key = `${shape}|${ceKey}|${pick(u, BEFORE_FILM)}|${pick(u, ['uFilmKey'])}|${L.filmStructMade?.key ?? ''}|${u.uFilmStructure ?? 0}|${detailLog ? `${llKey}|${photoClarity}` : ''}|${L.stack.generation}`;
      const made = L.scanUsmMade;
      if (made?.input === src.tex && (made.key === key || opts.live && made.shape === shape)) {
        if (made.key !== key) this.mapsHeld = true;
        sharp = made.out.tex; u.uScanUsmOn = 1;
        return;
      }
      // Half floats, as Film structure's: the change is 0.7 × a difference of nearby values.
      const scan = g.target(src.w, src.h, true);
      const across = g.target(src.w, src.h, true);
      const out = made?.out.w === src.w && made.out.h === src.h ? made.out : g.target(src.w, src.h, true);
      if (made && out !== made.out) g.free(made.out);
      L.scanUsmMade = null;
      const clip = g.clip;
      g.clip = null;
      try {
        bindDevelop(clarity);
        u.uScanUsmOn = 0;
        tap(scan, 16, { uTextureOn: eqOn ? 1 : 0, uClarityOn: detailLog && (ll || previewClarity) ? 1 : 0 });
        yield;
        const k = scanUsmKernel(scanSigma);
        const common = { uIn: 0, uScan: 1, uAmount: SCAN_USM_AMOUNT, uG: Array.from({ length: 9 }, (_, i) => k[i] ?? 0), uGHalf: (k.length - 1) / 2 };
        g.bind(0, scan.tex); g.bind(1, g.blackTexture);
        this.scanUsmP.set({ ...common, uMode: 0 });
        g.draw(this.scanUsmP, across, across.w, across.h);
        g.bind(0, across.tex); g.bind(1, scan.tex);
        this.scanUsmP.set({ ...common, uMode: 1 });
        g.draw(this.scanUsmP, out, out.w, out.h);
      } finally {
        g.clip = clip;
        g.free(scan);
        g.free(across);
      }
      L.scanUsmMade = { input: src.tex, key, shape, out };
      sharp = out.tex; u.uScanUsmOn = 1;
    }.bind(this);
    if (!detailLog) { yield* prepareStructure(); yield* prepareScan(); }
    const previewClarity = directPreview ? preview?.clarityMap : null;
    if (previewClarity) {
      clarity = previewClarity.tex; u.uClarityScale = previewClarity.scale; u.uClarityPreview = 1; this.mapsHeld = true;
    } else if (clarityReused) {
      clarity = made.out.tex;
      u.uClarityScale = scale;
      if (region && scale !== 1) this.regionClarityScaled = true;
    } else if (ll && preview?.clarityMap) {
      if (clips) this.gpu.clip = { ...clips.clarity, tw: src.w, th: src.h };
      const to = ll.D[0];
      this.mapFromPreview(to, preview.clarityMap.tex, src.roi!, preview.clarityMap.scale);
      // D[0] no longer holds the map llMade names, and no tap kept the print for Sharpening (tap 11).
      this.L.llMade = this.L.printMade = null;
      clarity = to.tex;
      u.uClarityScale = 1;
    } else if (ll) {
      clipTo('clarity');
      // The filter's input: the print's lightness at every source pixel, uncropped (and for a
      // masked instance, after the instances before it, with the mask's value); with detail
      // before Exposure, the log lightness after Texture (taps 12 and 13).
      const out = yield* this.clarityDeltaSteps(ll, passes.clarity ? buildAmount : null, maskClarity, (t, slot, acc) => {
        bindDevelop(acc?.tex ?? g.blackTexture);
        if (detailLog) {
          tap(t, slot < 0 ? 12 : 13, { uTextureOn: eqOn ? 1 : 0, uClarityOn: acc ? 1 : 0, uTapMask: Math.max(slot, 0) });
          this.L.printMade = null;
        } else if (slot < 0) {
          // With Sharpening on, keep the print too, for Sharpening's input (tap 11).
          // Not while warming: that would take usm.b from Sharpening's map, which stays as it is.
          const keep = usmOn && this.resumeSharpen && !opts.warm && !!this.L.usm && this.L.usm.w === src.w && this.L.usm.h === src.h;
          tap(keep ? this.printTarget(t) : t, 1, { uTextureOn: eqOn ? 1 : 0, uClarityOn: 0 });
          this.L.printMade = keep ? { tex: src.tex, key: llKey } : null;
          // usm.b held Sharpening's map; it holds the print now.
          if (keep) this.L.usmMade = null;
        } else tap(t, 8, { uTextureOn: eqOn ? 1 : 0, uClarityOn: acc ? 1 : 0, uTapMask: slot });
      }, src, collectCoarse);
      this.L.llMade = { tex: src.tex, key: llKey, own: clarityOwn, out, coarse: collectCoarse, amount: buildAmount };
      clarity = out.tex;
      u.uClarityScale = buildAmount === photoClarity ? 1 : clarityScale(photoClarity, buildAmount)!;
    }
    if (detailLog) { yield* prepareStructure(); yield* prepareScan(); }
    if (opts.products) {
      if (ll) {
        opts.products.clarity = this.L.clarityBoundaries;
        opts.products.clarityMap = { tex: clarity, scale: u.uClarityScale as number };
      }
      if (!opts.live) return;
    }
    if (opts.warm === 'clarity' || opts.prepare === 'clarity') return;
    const previewUsm = directPreview ? this.inject?.usmMap : null;
    if (usmOn && previewUsm) {
      usm = previewUsm; u.uUsmPreview = 1; this.mapsHeld = true;
    } else if (usmOn && holds(this.L.usmMade, usmKey, usmOwn)) usm = this.L.usmMade!.out.tex;
    else if (usmOn) {
      clipTo('usm');
      // The mask's input: the finished print's lightness at every source pixel, uncropped.
      const out = yield* this.usmSteps(src.w, src.h, usmP, usmKern, (t) => {
        bindDevelop(clarity);
        const print = !t.area && this.L.printMade?.tex === src.tex && this.L.printMade.key === llKey;
        if (print) g.bind(0, this.L.usm!.b.tex);
        tap(t, print ? 11 : 3, { uTextureOn: eqOn ? 1 : 0, uClarityOn: ll ? 1 : 0 });
      });
      this.L.usmMade = { tex: src.tex, key: usmKey, own: usmOwn, out };
      usm = out.tex;
    }
    if (opts.products) { if (usmOn) opts.products.usmMap = usm; return; }
    // Film grain (filmgrain.ts) renders the finished frame: the develop pass draws it with a margin
    // around the output into a target, the grain's change is made from that (only by an exact
    // render; a live one shows the last change made for this view, or none), and a last pass adds it.
    const filmP = recipe && recipe.grainType === 'film' && !opts.compare && !opts.sharpenMask && g.hdr
      ? filmGrainParams(recipe, src.fullW, src.fullH, opts.seed) : null;
    if (opts.prepare === 'frame' && !filmP) return;
    const film = filmP ? (() => {
      const W = opts.width, H = opts.height;
      const color = filmGrainColor(recipe!);
      // Output pixels per frame pixel, along the source's own width.
      const scale = (turned ? fullH : fullW) / src.fullW;
      const m = filmMargin(filmP, scale);
      // The baked film (one per grain size), and this photo's place on it.
      const tile = FILM_TILE, bake = bakeParams(filmP), filmKey = FilmGrainGpu.filmKey(bake, tile);
      const screen = opts.target === 'screen';
      const exact = !screen || (!opts.live && !opts.moving);
      const hdr = opts.target !== 'screen' && opts.target.hdr;
      const [sw, sh] = opts.shown ?? [W, H];
      // A live frame may show the last change for the same view and film: Size and Softness (the
      // radius and the filter) only rescale it (filmGrainGain), so they are not part of `held`.
      const held = `${color}|${src.fullW}x${src.fullH}|${opts.seed}|${sw}x${sh}|${JSON.stringify(view)}|${JSON.stringify(frame)}|${JSON.stringify({ ...filmP, radius: 0, sigmaR: 0, sigmaFilter: 0 })}`;
      const key = `${held}|${W}x${H}|${textureId(src.tex)}|${JSON.stringify(src.roi ?? null)}|${this.L.stack.generation}|${JSON.stringify({ ...recipe, grain: 0, grainIso: 0, push: 0 })}|${opts.clipping}|${opts.maskShow}|${opts.split}|${opts.dither}|${this.detailOrder ?? Engine.detailOrder}|${this.retouchOwed}|${this.profiledOwed}`;
      // Amount, Size and push only scale the change as it is added (filmAmounts), so they are not
      // part of the key: their drags are exact.
      // A render into a target (an export, a thumbnail) makes its own change and leaves the
      // screen's alone; the screen keeps its last one for the live frames and the next settle.
      const lane = !screen ? 'still' : exact ? 'exact' : 'live';
      // Made before any binding (see Gpu.scratch).
      const before = this.filmShown[lane];
      const shown = this.filmShown[lane] = this.filmTarget(before, W + 2 * m, H + 2 * m, hdr, hdr && g.float32);
      // The settle's last render draws the frame its preparation just developed: keep it.
      const developed = lane === 'exact' && shown === before && this.filmShownKey === key;
      let into: Target | null = null;
      if (!screen) into = this.filmStill = this.filmTarget(this.filmStill, W, H, true, false, color ? false : 'rg');
      else if (exact && this.filmMade?.key !== key) {
        const i = this.filmDeltas.findIndex((t) => t !== this.filmMade?.out);
        into = this.filmDeltas[i < 0 ? this.filmDeltas.length : i] = this.filmTarget(this.filmDeltas[i] ?? null, W, H, true, false, color ? false : 'rg');
      }
      this.filmGpu ??= new FilmGrainGpu(g);
      const fv: FilmView = { size: [W, H], view: [view.x, view.y, view.w, view.h], geo, full: [src.fullW, src.fullH], scale };
      return { W, H, m, exact, held, key, shown, developed, into, fv, tile, bake, filmKey, color };
    })() : null;
    // The frame itself is never clipped, whatever its size.
    g.clip = null;
    bindDevelop(clarity);
    if (sharpSource) g.bind(0, sharpSource.tex);
    if (displayColor) g.bind(10, displayColor);
    if (displayColor) {
      // The exact colour RGB map is sampled without mipmaps. Keep that same sharp input
      // sampling when replacing it with a bounded colour change, rather than adding blur.
      const gl = g.gl;
      if (!this.sharpSampler) {
        this.sharpSampler = gl.createSampler();
        gl.samplerParameteri(this.sharpSampler!, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.samplerParameteri(this.sharpSampler!, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.samplerParameteri(this.sharpSampler!, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.samplerParameteri(this.sharpSampler!, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      gl.bindSampler(0, this.sharpSampler);
    }
    try {
      this.develop.set({
      ...u, ...teqU, uSrc: 0, uBlurTex: 1, uHalTex: 2, uGlowTex: 3, uClarityTex: 6, uTextureTex: 8, uUsmTex: 9, uTextureTile: [0, 0, 1, 1], uCeTex: 10, uCeBlue: 14, uCeSplit: !displayColor && ceBlue !== g.blackTexture ? 1 : 0, uDehazeTex: DEHAZE_UNIT, uCeOn: displayColor ? 2 : ceMode, uCeRoi: displayColor ? [0, 0, 1, 1] : u.uCeRoi ?? [0, 0, 1, 1], uTap: 0, uClarityOn: ll || previewClarity ? 1 : 0, uTextureOn: eqOn ? 1 : 0,
      uUsmOn: usmOn ? 1 : 0, uUsmShowMask: usmOn && opts.sharpenMask ? 1 : 0,
      });
      g.bindArray(MASK_UNIT, maskTex);
      if (film) {
        // The output's view grown by the margin; the split moves with it.
        const { W, H, m } = film, split = (u.uSplit as number) < 0 ? -1 : ((u.uSplit as number) * W + m) / (W + 2 * m);
        if (!film.developed) {
          this.develop.set({ uView: [view.x - (m / W) * view.w, view.y - (m / H) * view.h, view.w * (W + 2 * m) / W, view.h * (H + 2 * m) / H], uSplit: split });
          g.draw(this.develop, film.shown, W + 2 * m, H + 2 * m, false);
          if (film.shown === this.filmShown.exact) this.filmShownKey = film.key;
        }
      } else if (opts.target === 'screen') this.toScreen(this.develop, opts.width, opts.height);
      else g.draw(this.develop, opts.target, opts.width, opts.height, false);
    } finally { if (displayColor) g.gl.bindSampler(0, null); }
    if (!film) return;
    let delta: Target | null = null, gain = 1;
    if (film.into) {
      yield* this.filmGpu!.bakeSteps(film.bake, film.tile, film.filmKey);
      yield* this.filmGpu!.deltaSteps(film.shown, film.m, film.into, film.fv, filmP!, film.tile, TYPICAL_FILM.kind, film.color);
    }
    if (opts.target !== 'screen') delta = film.into;
    else {
      const energy = filmViewEnergy(filmP!, film.fv.scale);
      if (film.into) this.filmMade = { key: film.key, held: film.held, out: film.into, radius: filmP!.radius, energy };
      if (this.filmMade && (this.filmMade.key === film.key || !film.exact && this.filmMade.held === film.held)) {
        delta = this.filmMade.out;
        // Dragging Size or Softness: the grain held, rescaled to the new radius and filter (grains far
        // smaller than the filter: its texture is the filter's, its strength the radius times the
        // filter's energy's root). The settle then makes it exactly, with a new draw of grains.
        if (this.filmMade.key !== film.key) gain = filmGrainGain(this.filmMade, filmP!.radius, energy);
      }
      // A live frame shows the change made before the drag, or none: the settle makes it exactly.
      if (!film.exact && this.filmMade?.key !== film.key) this.mapsHeld = true;
    }
    if (opts.prepare === 'frame') return;
    const amounts = filmAmounts(recipe!);
    this.filmGpu!.compose(film.shown, film.m, delta, { ...amounts, grain: amounts.grain * gain }, (u.uSplit as number) ?? -1, film.W, film.H, film.color);
    if (opts.target === 'screen') this.toScreen(this.filmGpu!.composeP, film.W, film.H);
    else {
      g.draw(this.filmGpu!.composeP, opts.target, film.W, film.H, false);
      // An export's targets are large: free them (a thumbnail's are kept for the next).
      if (film.W * film.H > 4e6) {
        for (const t of [this.filmShown.still, this.filmStill]) if (t) g.free(t);
        this.filmShown.still = this.filmStill = null;
      }
    }
    }.bind(this);
    try { return yield* drawEffects(); } finally { this.L = previousLane; }

  }

  /**
   * Average scene light (linear Rec.2020, before white balance and the look)
   * over a small patch around (u, v), with v = 0 at the top of the photo.
   * The patch spans about 0.4% of the frame, whatever the source size.
   */
  sampleScene(src: Source, u: number, v: number, recipe: Recipe | null = null): [number, number, number] {
    const g = this.gpu;
    const gl = g.gl;
    src = this.noiseReduced(src, recipe);
    src = this.lensCorrected(src, recipe);
    const t = g.target(1, 1, g.hdr, g.float32);
    try {
      const step = 0.002 * Math.max(src.w, src.h);
      g.bind(0, src.tex);
      this.sampleP.set({
        ...developUniforms(null, { width: 1, height: 1, seed: 0, inputMode: src.mode, store: 1 }),
        uSrc: 0,
        uAt: [u, v],
        uTexel: [step / src.w, step / src.h],
      });
      g.draw(this.sampleP, t, 1, 1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      let rgb: [number, number, number];
      if (g.hdr) {
        const px = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, px);
        rgb = [px[0], px[1], px[2]];
      } else {
        const px = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        rgb = [px[0] / 255, px[1] / 255, px[2] / 255];
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return rgb;
    } finally {
      g.free(t);
    }
  }

  /**
   * The scene (linear Rec.2020) that mask `mask` (its index in the recipe) adjusts at its
   * exposure instance, over `box` (a part of the frame, as a View), at most `max` pixels on its
   * long side: what the range picker measures. RGBA floats, bottom row first.
   */
  sampleMaskInput(src: Source, recipe: Recipe, mask: number, box: View, max = 512): Float32Array {
    const g = this.gpu;
    const gl = g.gl;
    const crop = resolveFrame(recipe, src.frame);
    const [ow, oh] = orientedSize(crop, src.w, src.h);
    const pw = box.w * crop.w * ow;
    const ph = box.h * crop.h * oh;
    const scale = Math.min(1, max / Math.max(pw, ph));
    const w = Math.max(1, Math.round(pw * scale));
    const h = Math.max(1, Math.round(ph * scale));
    const t = g.target(w, h, g.hdr, g.float32);
    try {
      this.render(src, recipe, { target: t, width: w, height: h, seed: 0, view: box, pick: mask });
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      const out = new Float32Array(w * h * 4);
      if (g.hdr) gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
      else {
        const px = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        px.forEach((v, i) => (out[i] = v / 255));
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return out;
    } finally {
      g.free(t);
    }
  }

  /**
   * Build, ahead of the click that turns it on, the part of `stage`'s map that doesn't depend on
   * its value (warm.ts), for the render `opts` would make: the same source, view and products as
   * the screen render, so the whole lane at fit and the preview and region when zoomed. Colour
   * warms only the preview, whose change a live region borrows. Draws nothing and leaves every
   * other map as it was. False when there was nothing to warm.
   */
  warm(src: Source, recipe: Recipe | null, stage: WarmStage, opts: Omit<Parameters<Engine['render']>[2], 'target' | 'warm' | 'draft' | 'live' | 'moving' | 'products'>): boolean {
    // A split view composites two finished frames: nothing to stop early in.
    const warmed = opts.compare || (opts.split !== undefined && opts.split >= 0) ? null : warmRecipe(recipe, stage);
    if (!warmed) return false;
    const colorPreview = stage === 'color' && opts.whole;
    this.render(colorPreview || src, warmed, { ...opts, whole: colorPreview ? undefined : opts.whole, products: colorPreview ? {} : undefined, target: 'screen', warm: stage });
    return true;
  }

  /** Exact settling in dependency order, yielding after each GPU submission. The caller
   * paces bounded batches and can discard the remaining steps when a newer edit arrives. */
  *prepareFrame(src: Source, recipe: Recipe | null, opts: Parameters<Engine['render']>[2]): Generator<void> {
    this.captureWork = { builds: 0, hits: 0, steps: 0, cpuMs: 0, elapsedMs: 0, thresholdMs: 0 };
    this.profiledOwed = false;
    this.retouchOwed = false;
    const steps = this.renderSteps(src, recipe, { ...opts, live: false, moving: false, draft: undefined, prepare: 'frame' });
    let complete = false;
    try {
      let next = steps.next();
      while (!next.done) { this.fenceWork(); yield; next = steps.next(); }
      complete = true;
    } finally {
      steps.return(undefined);
      if (!complete) {
        this.eachLane(() => {
          const L = this.L;
          L.eqMade = L.eqPhoto = L.llMade = L.usmMade = L.printMade = L.ceMade = L.ceScene = L.ceLookMade = null;
          for (const d of [L.dh, ...L.dhMasked]) if (d) d.input = null;
        });
        this.invalidateRegionMaps();
        this.gpu.freeSpares();
      }
    }
  }

  /** Develop into RGBA8 pixels, top row first, at width × height; size it to the recipe's crop (`framePixels`). */
  readPixels(src: Source, recipe: Recipe | null, width: number, height: number, seed: number, compare = false, view?: View, split?: number, whole?: Source, frame?: Crop): Uint8Array<ArrayBuffer> {
    const g = this.gpu;
    const gl = g.gl;
    const out = this.outs.get(`${width}x${height}`, () => g.target(width, height, false));
    this.render(src, recipe, { target: out, width, height, seed, compare, view, split, whole, frame });
    const px = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return px;
  }

  /** The same output, with GPU readback queued into a buffer so UI work never waits on it. */
  async readPixelsAsync(src: Source, recipe: Recipe | null, width: number, height: number, seed: number, compare = false, frame?: Crop): Promise<Uint8Array<ArrayBuffer>> {
    const g = this.gpu, gl = g.gl;
    const out = this.outs.get(`${width}x${height}`, () => g.target(width, height, false));
    this.render(src, recipe, { target: out, width, height, seed, compare, frame });
    const px = new Uint8Array(width * height * 4), buffer = gl.createBuffer();
    if (!buffer) throw new GpuError('Could not allocate a pixel readback buffer');
    let fence: WebGLSync | null = null;
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, px.byteLength, gl.STREAM_READ);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const started = performance.now();
      while (fence && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) {
        if (gl.isContextLost() || performance.now() - started > 15000) throw new GpuError('Pixel readback did not complete');
        await new Promise(resolve => setTimeout(resolve, 4));
      }
      if (!fence) throw new GpuError('Could not fence a pixel readback');
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
      return px;
    } finally {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (fence) gl.deleteSync(fence);
      gl.deleteBuffer(buffer);
    }
  }

  /**
   * Develop into a 32-bit float target and read it back as 16-bit RGB (no alpha), top row first,
   * for 16-bit TIFF and PNG export. Render and read in strips: neither the float target nor the
   * readback buffer grows beyond ~48 MB. Analysis maps retain the original source's density.
   */
  async readPixels16Async(src: Source, recipe: Recipe | null, width: number, height: number, seed: number, frame?: Crop): Promise<Uint16Array<ArrayBuffer>> {
    const g = this.gpu, gl = g.gl;
    if (!g.hdr) throw new GpuError('16-bit export needs float render targets, which this GPU does not offer');
    const rows = Math.max(1, Math.min(height, Math.floor((48 << 20) / (width * 16))));
    const out = g.target(width, rows, true, true);
    const rgb = new Uint16Array(width * height * 3);
    const buffer = gl.createBuffer();
    try {
      if (!buffer) throw new GpuError('Could not allocate a pixel readback buffer');
      const strip = new Float32Array(width * rows * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, strip.byteLength, gl.STREAM_READ);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const preparedInput: { source?: Source } = {};
      for (let y0 = 0; y0 < height; y0 += rows) {
        const n = Math.min(rows, height - y0);
        this.render(src, recipe, { target: out, width, height: rows, seed, frame, dither: 1 / 65535, preparedInput,
          view: { x: 0, y: y0 / height, w: 1, h: rows / height } });
        const started = performance.now();
        gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.readPixels(0, 0, width, n, gl.RGBA, gl.FLOAT, 0);
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        try {
          if (!fence) throw new GpuError('Could not fence a pixel readback');
          while (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) {
            if (gl.isContextLost() || performance.now() - started > 60000) throw new GpuError('Pixel readback did not complete');
            await new Promise(resolve => setTimeout(resolve, 4));
          }
        } finally {
          if (fence) gl.deleteSync(fence);
        }
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        const part = n === rows ? strip : strip.subarray(0, width * n * 4);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, part);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        // A render target's row 0 is the image's top row, as readPixelsAsync returns it.
        for (let i = 0, o = y0 * width * 3, end = width * n * 4; i < end; i += 4, o += 3) {
          rgb[o] = to16(part[i]);
          rgb[o + 1] = to16(part[i + 1]);
          rgb[o + 2] = to16(part[i + 2]);
        }
      }
      return rgb;
    } finally {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (buffer) gl.deleteBuffer(buffer);
      g.free(out);
    }
  }

  /** Develop into a 2D canvas at the canvas's size. */
  renderToCanvas(src: Source, recipe: Recipe | null, canvas: HTMLCanvasElement, seed: number) {
    const px = this.readPixels(src, recipe, canvas.width, canvas.height, seed);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new GpuError('2D canvas unavailable');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), canvas.width, canvas.height), 0, 0);
  }

  async renderToCanvasAsync(src: Source, recipe: Recipe | null, canvas: HTMLCanvasElement, seed: number) {
    const px = await this.readPixelsAsync(src, recipe, canvas.width, canvas.height, seed);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new GpuError('2D canvas unavailable');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), canvas.width, canvas.height), 0, 0);
  }

  dispose() {
    this.freeFilm();
    this.clearCaptureCache();
    this.denoiser?.dispose();
    this.strander?.dispose();
    if (this.sharpSampler) this.gpu.gl.deleteSampler(this.sharpSampler);
    this.sharpSampler = null;
    if (this.nearestSampler) this.gpu.gl.deleteSampler(this.nearestSampler);
    this.nearestSampler = null;
    this.freeViewSource();
    this.freeFitSource();
    this.freeRegion();
    this.eachLane(() => {
      this.freeLaneTargets();
      this.L.brushes.dispose();
      this.L.objects.dispose();
      this.L.stack.dispose();
    });
    this.gpu.freeSpares();
    this.retouchCache.clear();
    if (this.retouchAsync) { this.retouchAsync.worker.terminate(); this.retouchAsync = null; }
    if (this.retouchFbo) this.gpu.gl.deleteFramebuffer(this.retouchFbo);
    this.retouchFbo = null;
    this.curveData = null;
    this.lutTex.clear();
    this.chains.clear();
    this.outs.clear();
  }
}

/** A recipe's colour adjustment (percent and degrees) as darktable's color equalizer parameters. */
export const colorEqParams = (c: ColorAdjust): ColorEqParams => ({
  hue: c.hue.map(v => colorSliderOffset('hue', v, c.version)),
  sat: c.sat.map(v => 1 + colorSliderOffset('sat', v, c.version)),
  bright: c.bright.map(v => 1 + colorSliderOffset('bright', v, c.version)),
  calibrated: c.version === CURRENT_COLOR_VERSION,
});

/** A recipe's look LUT: null when its pack has none for the stock, or until it has loaded. */
export function lookLut(recipe: Recipe): LoadedLut | null {
  const file = recipeLookFile(recipe);
  return file ? lutFor(file) : null;
}

/** FNV-1a of a key, as a number. */
const textureIds = new WeakMap<WebGLTexture, number>();
let nextTextureId = 1;
/** A number for a texture object, for keys of what was made from it. */
function textureId(t: WebGLTexture): number {
  let id = textureIds.get(t);
  if (id === undefined) textureIds.set(t, id = nextTextureId++);
  return id;
}

function hashKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A stable per-photo seed so grain is fixed for each frame. */
export function seedFor(path: string): number {
  let h = 2166136261;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 4000) / 100 + 0.5;
}

