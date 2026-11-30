// SPDX-License-Identifier: GPL-3.0-or-later
// Look packs: sets of LUTs that render the stocks, applied on top of the camera profile's
// rendering. New edits start with Emulsion Standard in the Emulsion collection.

import { filmStructureOf, type Push, type Recipe } from './recipe';
import type { ProfileSettings } from './creative';
import { fujiSliders, normalizeFujiRecipe, recipeLookSettings, type FujiRecipe } from './fujirecipe';
import { STOCK, registerStock, type StockId } from './stocks';
import catalogue from './lut-catalogue.json';
import { LOCAL_LOOKS } from './local-looks';
import emulsionLooks from './emulsion-looks.json';

export type PackId = 'custom' | 'files' | 'emulsion-looks' | 'emulsion-luts' | 't3mujinpack' | 'gmic-film' | 'fuji-test' | 'fuji-xtrans-iii' | 'spektrafilm' | 'film';

/** A stock's LUT in a pack: a file under public/looks/<pack>/, one per push step if it has them. */
export interface PackLook {
  /** The LUT file; for the user's LUT files, its content hash ('' for a custom look). */
  file: string;
  kind?: 'lut' | 'look';
  revision?: number;
  category?: string;
  name?: string;
  push?: Partial<Record<Push, string>>;
  /** A custom look a recipe names that is not installed (not offered in the picker). */
  missing?: boolean;
  /** A custom look's hidden settings and its LUT. */
  settings?: ProfileSettings;
  /** A custom look's folder in the Look browser; none is My looks. */
  folder?: string;
  /** Reference photo's display name for a LUT saved by the former photo match. */
  photoMatch?: string;
}

export interface LookPack {
  id: PackId;
  name: string;
  hint: string;
  looks: Partial<Record<StockId, PackLook>>;
  /** Files live in the ignored local-looks folder and are served only during development. */
  local?: boolean;
  /** Custom looks and the user's LUT files, kept in the app's data folder (see library/userlooks.ts). */
  user?: boolean;
  /** Not offered as a collection unless a photo already uses it. */
  hidden?: boolean;
}

const T3M: Partial<Record<StockId, string>> = {
  portra400: 'Color Negative - Kodak Portra 400',
  portra160: 'Color Negative - Kodak Portra 160',
  gold200: 'Color Negative - Kodak Gold 200',
  ektar100: 'Color Negative - Kodak Ektar 100',
  superia400: 'Color Negative - Fuji Superia 400',
  pro400h: 'Color Negative - Fuji Pro 400H',
  trix400: 'Black and White - Kodak Tri-X 400',
  hp5: 'Black and White - Ilford HP5 Plus 400',
};

/** Spectral Film: every film in darktable's spektrafilm data pack 0.3.3, rendered from scene light
 * (engine/film.ts), baked by tools/spektrabake into public/looks/film/. Grouped by kind; negatives
 * print on their own paper, slides are scanned directly. Portra 800's measured pushes are their own films. */
const SPECTRAL_FILM: [StockId, string, string, string?][] = [
  ['portra160', 'kodak_portra_160', 'Colour negative'],
  ['portra400', 'kodak_portra_400', 'Colour negative'],
  ['portra800', 'kodak_portra_800', 'Colour negative'],
  // Kodak's measured pushed development, as darktable lists them.
  ['portra800push1', 'kodak_portra_800_push1', 'Colour negative'],
  ['portra800push2', 'kodak_portra_800_push2', 'Colour negative'],
  ['gold200', 'kodak_gold_200', 'Colour negative'],
  ['ultramax400', 'kodak_ultramax_400', 'Colour negative'],
  ['ektar100', 'kodak_ektar_100', 'Colour negative'],
  ['c200', 'fujifilm_c200', 'Colour negative'],
  ['superia400', 'fujifilm_xtra_400', 'Colour negative', 'Superia X-TRA 400'],
  ['pro400h', 'fujifilm_pro_400h', 'Colour negative'],
  ['vision50d', 'kodak_vision3_50d', 'Cinema negative'],
  ['vision200t', 'kodak_vision3_200t', 'Cinema negative'],
  ['vision250d', 'kodak_vision3_250d', 'Cinema negative'],
  ['vision500t', 'kodak_vision3_500t', 'Cinema negative'],
  ['verita200d', 'kodak_verita_200d', 'Cinema negative'],
  ['ektachrome100', 'kodak_ektachrome_100', 'Slide'],
  ['kodachrome64', 'kodak_kodachrome_64', 'Slide'],
  ['provia100f', 'fujifilm_provia_100f', 'Slide'],
  ['velvia100', 'fujifilm_velvia_100', 'Slide'],
  ['doublex', 'kodak_doublex', 'Black and white'],
  ['trix7266', 'kodak_trix', 'Black and white'],
];

const bundledLooks = (pack: PackId): LookPack['looks'] => Object.fromEntries(
  [...catalogue, ...LOCAL_LOOKS].filter(s => s.pack === pack).map(s => [s.id, { file: s.file, category: s.category, name: s.name, kind: 'look' as const }]),
);

/** A pack served from the ignored local-looks folder, only in development. Hidden unless asked. */
const localPack = (id: PackId, name: string, hint: string, hidden = true): LookPack[] =>
  import.meta.env.DEV && LOCAL_LOOKS.some((l) => l.pack === id)
    ? [{ id, name, hint, looks: bundledLooks(id), local: true, hidden }]
    : [];

/** Emulsion's own looks: hidden settings with no LUT, edited in development (library/builtinlooks.ts). */
/** `category` puts a look in its own folder of the Look browser (default `Emulsion`). */
export interface BuiltinLook { id: string; name: string; bw: boolean; revision: number; category?: string; settings: ProfileSettings }
/**
 * A look as the file keeps it. A Fuji recipe look keeps only its simulation and camera settings
 * (`fuji`); its settings are the simulation's with the recipe on top, made here.
 */
type BuiltinLookFile = Omit<BuiltinLook, 'settings'> & { settings?: ProfileSettings; fuji?: { sim: string; recipe: unknown } };
export const BUILTIN_CATEGORY = 'Emulsion';
const lookFiles = emulsionLooks as BuiltinLookFile[];
export const BUILTIN_LOOKS: BuiltinLook[] = lookFiles.map(({ fuji, ...l }) => {
  if (!fuji) return l as BuiltinLook;
  const base = lookFiles.find((s) => s.id === fuji.sim)?.settings;
  const recipe = normalizeFujiRecipe(fuji.recipe);
  if (!base || !recipe) throw new Error(`Built-in recipe ${l.id}: unknown simulation ${fuji.sim}`);
  return { ...l, settings: recipeLookSettings(fuji.sim, base, recipe) };
});
for (const l of BUILTIN_LOOKS) registerBuiltinStock(l);

/** The stock entry a built-in look is chosen by (its name and whether it is black and white). */
export function registerBuiltinStock(l: Pick<BuiltinLook, 'id' | 'name' | 'bw'>) {
  registerStock({
    id: l.id as StockId, name: l.name, maker: 'Emulsion', edge: l.name.toUpperCase(), bw: l.bw,
    halation: 0, halationColor: [1, 0.36, 0.14], iso: 200, grainIso: 200, grain: 0,
  });
}

export const builtinEntry = (l: BuiltinLook): PackLook =>
  ({ file: '', name: l.name, category: l.category ?? BUILTIN_CATEGORY, kind: 'look', revision: l.revision, settings: l.settings });

export const PACKS: LookPack[] = [
  { id: 'custom', name: 'Custom looks', hint: 'Your own looks: a LUT and hidden colour and tone settings, with one Amount.', looks: {}, user: true },
  { id: 'files', name: 'Imported LUTs', hint: 'LUT files available as a look’s optional base.', looks: {}, user: true, hidden: true },
  {
    id: 'emulsion-looks', name: 'Emulsion', hint: 'Emulsion’s own looks: colour and tone settings, some with a LUT.',
    looks: Object.fromEntries(BUILTIN_LOOKS.map((l) => [l.id, builtinEntry(l)])),
  },
  {
    // The LUTs that some of Emulsion's own looks use, named in their settings. Not offered on their own.
    id: 'emulsion-luts', name: 'Emulsion look LUTs', hint: 'LUTs used by Emulsion’s own looks.',
    looks: bundledLooks('emulsion-luts'), hidden: true,
  },
  {
    id: 't3mujinpack',
    name: 't3mujinpack',
    hint: 'Film looks made by eye in darktable by João Almeida, applied as LUTs.',
    looks: Object.fromEntries(Object.entries(T3M).map(([s, name]) => [s, { file: `t3mujinpack - ${name}.png`, kind: 'look' as const }])),
  },
  {
    // The licence asks that "spektrafilm" not be used as a brand; a factual credit is welcome.
    id: 'film', name: 'Spectral Film',
    hint: 'Films and their prints simulated from the manufacturers’ data, developed from the photo’s light. Uses spektrafilm by Andrea Volpato, through darktable.',
    looks: Object.fromEntries(SPECTRAL_FILM.map(([stock, file, category, name]) => [stock, {
      file: `${file}.film`, kind: 'look' as const, category, ...(name ? { name } : {}),
    }])),
  },
  {
    id: 'gmic-film', name: 'Pat David', hint: 'Pat David’s film emulations, distributed as Cube LUTs by G’MIC and YahiaAngelo.',
    looks: bundledLooks('gmic-film'),
  },
  ...localPack('fuji-test', 'Fujifilm (local test)',
    'Ten official Fujifilm simulations adapted for Emulsion’s sRGB LUT stage. Local test versions.'),
  ...localPack('fuji-xtrans-iii', 'Fuji X-Trans III (local test)',
    'Fifteen Fujifilm X-Trans III camera simulations from the G’MIC Film LUTs collection. Local test versions.', false),
  ...localPack('spektrafilm', 'Spektrafilm (local test)',
    'Negs/spektrafilm renders: negatives on Kodak Portra Endura or Fujifilm Crystal Archive Type II, slides as direct scans. Local test versions.'),
];

export const PACK: Record<PackId, LookPack> = Object.fromEntries(PACKS.map((p) => [p.id, p])) as Record<PackId, LookPack>;
/** The legacy film pack and sidecar fallback; new-photo defaults are chosen in defaultRecipe. */
export const DEFAULT_PACK: PackId = 't3mujinpack';
export const isPackId = (v: unknown): v is PackId => typeof v === 'string' && Object.prototype.hasOwnProperty.call(PACK, v);

/** The LUT file (relative to public/looks/) a stock uses in a pack, or null when the pack has none. */
export function lookFile(pack: PackId, stock: StockId, push: Push): string | null {
  const l = PACK[pack].looks[stock];
  if (!l) return null;
  if (l.settings) {
    // A custom or built-in look uses its LUT file, or the system look it refers to.
    const lut = l.settings.lut;
    if (!lut) return null;
    if (lut.kind === 'file') return `${USER_LOOKS_DIR}${lut.hash}`;
    if (lut.kind === 'fuji') return fujiLutFile(l.settings, push);
    return isPackId(lut.pack) && !PACK[lut.pack].user && lut.pack !== pack ? lookFile(lut.pack, lut.stock as StockId, push) : null;
  }
  if (PACK[pack].user) return l.file ? `${USER_LOOKS_DIR}${l.file}` : null;
  const file = `${pack}/${l.push?.[push] ?? l.file}`;
  return PACK[pack].local ? `/local-looks/${file}` : file;
}

/** The looks the chosen pack supplies. */
export function stocksForPack(pack: PackId) {
  return Object.entries(PACK[pack].looks).filter(([, l]) => !l?.missing).map(([id]) => STOCK[id as StockId]);
}

export const lookName = (pack: PackId, stock: StockId) => PACK[pack].looks[stock]?.name ?? STOCK[stock].name;

/** Retain the same film across packs where available, otherwise choose an actual bundled look. */
export function stockForPack(pack: PackId, current: StockId): StockId {
  if (PACK[pack].looks[current]) return current;
  return PACK[pack].looks.portra400 ? 'portra400' : stocksForPack(pack)[0]?.id ?? current;
}

/** A recipe's optional creative layer; the base camera profile remains independent. */
export const recipeLookFile = (recipe: import('./recipe').Recipe | null): string | null => {
  const file = recipe?.lookEnabled ? (recipe.lookSnapshot ? snapshotLutFile(recipe) : lookFile(recipe.pack, recipe.stock, recipe.push)) : null;
  // Version 2 adds automatic slide scan levels and denser cinema tables where parity requires them.
  const versioned = recipe?.filmVersion === 2 && file && FILM_V2_TABLES.has(file) ? file.replace('film/', 'film/v2/') : file;
  // Scan: the stock's film with a scan in place of its print (engine/lutstore.ts builds it).
  return recipe?.filmOutput === 'scan' && versioned && FILM_SCAN_STOCKS.has(versioned) ? versioned.replace('film/', FILM_SCAN_PREFIX) : versioned;
};
/** Colour negatives printed on photographic paper, which can be scanned instead (public/looks/film/scan, tools/spektrabake/bake-scan.ts). */
const FILM_SCAN_STOCKS = new Set(['fujifilm_c200', 'fujifilm_pro_400h', 'fujifilm_xtra_400', 'kodak_ektar_100', 'kodak_gold_200', 'kodak_portra_160', 'kodak_portra_400', 'kodak_portra_800', 'kodak_portra_800_push1', 'kodak_portra_800_push2', 'kodak_ultramax_400'].map(n => `film/${n}.film`));
/** A scanned film's file: `film/scan/<film>.film`, the film's lattice A with its scan as lattice B. */
export const FILM_SCAN_PREFIX = 'film/scan/';
/** Whether the recipe's look is a film stock that can be scanned instead of printed. */
export const canScanFilm = (recipe: import('./recipe').Recipe | null): boolean => {
  const file = recipeLookFile(recipe && { ...recipe, filmOutput: undefined });
  return !!file && FILM_SCAN_STOCKS.has(file);
};
const FILM_V2_TABLES = new Set(['fujifilm_provia_100f', 'fujifilm_velvia_100', 'kodak_ektachrome_100', 'kodak_kodachrome_64', 'kodak_trix', 'kodak_vision3_200t', 'kodak_vision3_500t'].map(n => `film/${n}.film`));

/** The film whose couplers and scatter Film edges and Film softness use under a look that is not a film stock. */
export const FILM_REFERENCE = 'film/kodak_portra_400.film';
/** Whether Film edges or Film softness is on under a look that is not a film stock (it needs FILM_REFERENCE). */
export function filmReferenceNeeded(recipe: import('./recipe').Recipe | null): boolean {
  const structure = recipe && filmStructureOf(recipe);
  if (!structure || !(structure.edges > 0 || structure.softness > 0)) return false;
  return !recipeLookFile(recipe)?.endsWith('.film');
}
/** Every bundled file a recipe's render needs: its look's LUT, and the reference film when Film edges or softness needs it. */
export const recipeAssetFiles = (recipe: import('./recipe').Recipe | null): string[] =>
  [recipeLookFile(recipe), filmReferenceNeeded(recipe) ? FILM_REFERENCE : null].filter((f): f is string => !!f);

function snapshotLutFile(r: Recipe): string | null {
  const lut = r.lookSnapshot?.settings.lut;
  if (lut?.kind === 'fuji') return fujiLutFile(r.lookSnapshot!.settings, r.push);
  return !lut ? null : lut.kind === 'file' ? `${USER_LOOKS_DIR}${lut.hash}` : lookFile(lut.pack as PackId, lut.stock as StockId, r.push);
}

/** Generated Fuji recipe LUTs are keyed `fuji:` + what they are baked from (engine/lutstore.ts bakes them). */
export const FUJI_LUT_PREFIX = 'fuji:';
export interface FujiLutKey { sim: string | null; fujiSim?: string; curve: ProfileSettings['curve']; recipe: FujiRecipe }
/** A Fuji recipe look's LUT key: its simulation's LUT file and look id (for its own control maps), the curve the controls act after, and the recipe. */
export function fujiLutFile(settings: ProfileSettings, push: Push): string | null {
  const lut = settings.lut;
  if (lut?.kind !== 'fuji') return null;
  const sim = lut.simLut && isPackId(lut.simLut.pack) ? lookFile(lut.simLut.pack, lut.simLut.stock as StockId, push) : null;
  // White balance acts on the photo's light (engine/params.ts), not in the LUT.
  // Only what the LUT is baked from: white balance, grain, clarity and sharpness act elsewhere.
  const key: FujiLutKey = { sim, fujiSim: lut.sim, curve: settings.curve, recipe: { ...lut.recipe, wb: { mode: 'auto' }, wbShift: [0, 0], grain: 'off', grainSize: 'small', clarity: 0, sharpness: 0 } };
  return FUJI_LUT_PREFIX + JSON.stringify(key);
}

export const legacyLooks = new Map<string, { name: string; settings: ProfileSettings; kind?: 'lut' | 'look'; revision?: number }>();

export function captureLook(r: Recipe): Recipe {
  if (!r.lookEnabled || r.lookSnapshot || r.pack !== 'custom') return r;
  const entry = legacyLooks.get(r.stock) ?? PACK.custom.looks[r.stock];
  if (!entry?.settings) return r;
  return { ...r, lookSnapshot: { id: r.stock, name: entry.name ?? 'Look', revision: entry.revision ?? 1, kind: 'kind' in entry ? entry.kind : undefined, settings: structuredClone(entry.settings) } };
}

// ---------- Custom looks and the user's LUT files ----------

/** lookFile's prefix for a LUT file of the user's own; lutstore reads these through the app, not a URL. */
export const USER_LOOKS_DIR = 'user-looks/';
const CUSTOM_LOOK = /^lut:custom:([0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const FILE_LUT = /^lut:file:([0-9a-f]{64})$/;
/** Ids from before Custom looks: imported LUTs and saved profiles, by content hash. */
const OLD_LOOK = /^lut:(mine|profile):([0-9a-f]{64})$/;

/** A custom look's id in its stock id, or null for any other stock. */
export const customLookOf = (stock: unknown): string | null =>
  typeof stock === 'string' ? CUSTOM_LOOK.exec(stock)?.[1] ?? null : null;

export const customLookId = (id: string) => `lut:custom:${id}` as StockId;
export const fileLutId = (hash: string) => `lut:file:${hash}` as StockId;

type UserPack = 'custom' | 'files';
let userLooksVersion = 0;

/** Counts changes to the user's looks, so the develop worker's copy can be kept up to date. */
export const userLookVersion = () => userLooksVersion;

/** The user's looks and LUT files, for the develop worker, which has its own PACK and STOCK (adoptUserLooks). */
export const userLookSnapshot = (): [StockId, UserPack, PackLook][] =>
  (['custom', 'files'] as const).flatMap((pack) =>
    Object.entries(PACK[pack].looks).map(([id, look]) => [id as StockId, pack, look!] as [StockId, UserPack, PackLook]));

/** Register the looks another thread has (userLookSnapshot). */
export function adoptUserLooks(looks: [StockId, UserPack, PackLook][]) {
  for (const [id, pack, look] of looks) put(pack, id, look);
}

function put(pack: UserPack, id: StockId, look: PackLook) {
  PACK[pack].looks[id] = look;
  userLooksVersion++;
  const name = look.name ?? 'Look';
  registerStock({
    id, name, maker: PACK[pack].name, edge: name.toUpperCase(), bw: false,
    halation: 0, halationColor: [1, 0.36, 0.14], iso: 200, grainIso: 200, grain: 0,
  });
}

/** Add a custom look (or update it); without settings it holds the place of one not installed. */
export function registerCustomLook(id: string, name: string, settings: ProfileSettings | null, _legacyKind?: 'lut' | 'look', revision = 1, folder?: string) {
  put('custom', customLookId(id), settings ? { file: '', name, category: PACK.custom.name, settings, kind: 'look', revision, ...(folder ? { folder } : {}) } : { file: '', name, missing: true });
  if (settings?.lut?.kind === 'file') registerFileLut(settings.lut.hash, name, settings.lut.photoMatch);
}

export function unregisterCustomLook(id: string) {
  registerCustomLook(id, 'Missing look', null);
}

/** A LUT file of the user's own, chosen directly while a look is edited or after one is detached. */
export function registerFileLut(hash: string, name?: string, photoMatch?: string) {
  const existing = PACK.files.looks[fileLutId(hash)];
  if (!existing || name || photoMatch && photoMatch !== existing.photoMatch) put('files', fileLutId(hash), { file: hash, name: name ?? existing?.name ?? `LUT ${hash.slice(0, 8)}`, kind: 'lut',
    ...((photoMatch ?? existing?.photoMatch) ? { photoMatch: photoMatch ?? existing?.photoMatch } : {}) });
}

/**
 * Bring a recipe's look id up to date and hold the place of a custom look or LUT file the lists
 * haven't loaded yet (or that was removed), so the recipe keeps it. Returns the pack and stock to use.
 */
export function resolveUserLook(pack: unknown, stock: unknown): { pack: PackId; stock: StockId } | null {
  const old = typeof stock === 'string' ? OLD_LOOK.exec(stock) : null;
  if (old && (pack === 'mine' || pack === 'profiles')) stock = customLookId(old[2]);
  const custom = customLookOf(stock);
  if (custom) {
    if (!PACK.custom.looks[stock as StockId]) registerCustomLook(custom, 'Missing look', null);
    return { pack: 'custom', stock: stock as StockId };
  }
  const file = typeof stock === 'string' ? FILE_LUT.exec(stock)?.[1] : null;
  if (file && pack === 'files') {
    registerFileLut(file);
    return { pack: 'files', stock: stock as StockId };
  }
  return null;
}

/** The hidden settings of the recipe's look when it is a custom look, else null. */
export const profileSettingsFor = (recipe: Recipe | null): ProfileSettings | null =>
  recipe?.lookEnabled ? recipe.lookSnapshot?.settings ?? PACK[recipe.pack]?.looks[recipe.stock]?.settings ?? null : null;

/** Every selectable library entry is a Look; bundled entries are LUT-only Looks. */
export function lookSettings(pack: PackId, stock: StockId): ProfileSettings | null {
  const entry = PACK[pack]?.looks[stock];
  if (!entry || entry.missing) return null;
  if (entry.settings) return entry.settings;
  if (!entry.file) return null;
  return { colorBalance: null, curve: null, lut: pack === 'files'
    ? { kind: 'file', hash: entry.file, amount: 1, ...(entry.photoMatch ? { photoMatch: entry.photoMatch } : {}) }
    : { kind: 'pack', pack, stock, amount: 1 } };
}

/** Only the raw LUT ingredient is selectable in the Look editor. A Spectral Film film is not a LUT. */
export function lutBase(pack: PackId, stock: StockId) {
  if (pack === 'film') return null;
  const settings = lookSettings(pack, stock);
  return settings && !settings.adaptiveShadows && !settings.grey && !settings.colorBalance && !settings.curve && !settings.color && (!settings.scanner || settings.scanner === 'straight') ? settings.lut : null;
}

/** The Emulsion x Fuji look for each Fujifilm film simulation, by the names `lens::fuji_simulation`
 * reads from a RAF.
 * Black and white names carry the colour filter (`acros-r`); a plain `acros` or `monochrome` may also
 * come from a library read before the filters were named. Other cameras' black and white picture
 * modes (`picture_mode.rs`) open in B&W Classic, or B&W Dynamic for a high-contrast one, and
 * their sepia modes in Sepia. */
const SIMULATION_LOOKS: Record<string, string> = {
  'classic-chrome': 'emulsion-fuji-classic-chrome', 'classic-negative': 'emulsion-fuji-classic-negative',
  'pro-neg-hi': 'emulsion-film-pro-neg-hi', 'pro-neg-std': 'emulsion-film-pro-neg-std',
  provia: 'emulsion-film-provia', velvia: 'emulsion-film-velvia', astia: 'emulsion-film-astia',
  eterna: 'emulsion-film-eterna', 'bleach-bypass': 'emulsion-film-bleach',
  'reala-ace': 'emulsion-fuji-reala-ace', 'nostalgic-neg': 'emulsion-fuji-nostalgic-neg',
  bw: 'emulsion-bw-classic', 'bw-dynamic': 'emulsion-bw-dynamic',
  ...Object.fromEntries(['acros', 'acros-ye', 'acros-r', 'acros-g', 'monochrome', 'monochrome-ye', 'monochrome-r', 'monochrome-g', 'sepia']
    .map((s) => [s, `emulsion-fuji-${s}`])),
};
/** The built-in look matching a camera's film simulation, when there is one. */
export function simulationLook(simulation: string | null | undefined): StockId | null {
  const id = simulation ? SIMULATION_LOOKS[simulation] : undefined;
  return id && PACK['emulsion-looks'].looks[id as StockId] ? id as StockId : null;
}

export function withLook(recipe: Recipe, pack: PackId, stock: StockId): Recipe {
  const settings = lookSettings(pack, stock);
  if (!settings) return recipe;
  // A Fuji recipe also sets the photo's Grain, Clarity and Sharpness sliders (film/fujirecipe.ts `fujiSliders`).
  // A film stock develops with its couplers' spread and its scatter, as darktable's spektrafilm does by default.
  const sliders = settings.lut?.kind === 'fuji' ? fujiSliders(settings.lut.recipe) : pack === 'film' ? { filmStructure: 100, filmEdges: undefined, filmSoftness: undefined, filmVersion: 2 as const } : {};
  return { ...recipe, ...sliders, pack, stock, lookEnabled: true, lookAmount: 100, scannerFromLook: true,
    lookSnapshot: { id: stock, name: lookName(pack, stock), kind: 'look', revision: PACK[pack].looks[stock]?.revision ?? 1, settings: structuredClone(settings) } };
}
