// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { BUILTIN_LOOKS, PACK, lookFile, lookSettings, withLook } from './looks';
import { normalizeSettings, scaledColorBalance } from './creative';
import { defaultRecipe, normalizeRecipe } from './recipe';
import { isStockId, type StockId } from './stocks';
import { cbCommit, colorBalanceRgb } from '../engine/colorbalance';
import { lookChoices } from '../ui/lookbrowser';
import { lutSourceOf } from '../library/userlooks';
import { fujiOf } from './fujilooks';
import { isFujiMonoSim } from './fujirecipe';
import { developUniforms, InputMode } from '../engine/params';
import { filmGrainParams } from '../engine/filmgrain';

describe('Emulsion built-in looks', () => {
  it.each([
    ['emulsion-fxw-kodachrome-64', { grain: 25, grainIso: 200, clarity: 30, sharpen: 25 }],
    ['emulsion-fxw-kodak-gold-v2', { grain: 50, grainIso: 800, clarity: -20, sharpen: 15 }],
    ['emulsion-fxw-fujicolor-c200', { grain: 25, grainIso: 800, clarity: -30, sharpen: 5 }],
    ['emulsion-fxw-kodachrome-25', { grain: 0, grainIso: 400, clarity: 30, sharpen: 35 }],
    ['emulsion-fuji-reggies-portra', { grain: 25, grainIso: 200, clarity: 0, sharpen: 10 }],
    ['emulsion-fuji-classic-cuban-neg', { grain: 50, grainIso: 800, clarity: -40, sharpen: 20 }],
    ['emulsion-fuji-leica-x', { grain: 0, grainIso: 400, clarity: 0, sharpen: 20 }],
  ] as const)('applies the published recipe detail settings for %s', (id, expected) => {
    for (const grainType of ['film', undefined] as const) {
      const applied = withLook({ ...defaultRecipe('neutral'), grainType, grainIso: 400, sharpen: 20 }, 'emulsion-looks', id as StockId);
      expect(applied).toMatchObject({ ...expected, grainType });
      expect(developUniforms(applied, { width: 64, height: 64, seed: 1, inputMode: InputMode.SceneLinear, store: 1 }).uGrain)
        .toEqual([grainType === 'film' ? 0 : expected.grain / 100, expect.any(Number), expect.any(Number), 1]);
      if (grainType === 'film') expect(filmGrainParams(applied, 64, 64, 1) !== null).toBe(expected.grain > 0);
    }
  });

  it.each([0, 17])('preserves an older recipe edit with grain %s on reload until explicitly reapplied', (grain) => {
    const stock = 'emulsion-fxw-kodachrome-64' as StockId;
    const applied = withLook(defaultRecipe('neutral'), 'emulsion-looks', stock);
    const settings = structuredClone(applied.lookSnapshot!.settings);
    if (settings.lut?.kind !== 'fuji') throw new Error('Expected a Fuji recipe');
    settings.lut.recipe.grain = 'off';
    const saved = { ...applied, grain, grainIso: 400, clarity: 7, sharpen: 13,
      lookSnapshot: { ...applied.lookSnapshot!, revision: 1, settings } };
    const restored = normalizeRecipe(JSON.parse(JSON.stringify(saved)))!;
    expect(restored).toEqual(saved);
    const ctx = { width: 64, height: 64, seed: 1, inputMode: InputMode.SceneLinear, store: 1 };
    expect(developUniforms(restored, ctx)).toEqual(developUniforms(saved, ctx));
    expect(fujiOf(restored.lookSnapshot!.settings)!.recipe.grain).toBe('off');
    const withoutSnapshot = { ...saved, lookSnapshot: undefined };
    expect(normalizeRecipe(JSON.parse(JSON.stringify(withoutSnapshot)))).toMatchObject({ grain, grainIso: 400, clarity: 7, sharpen: 13 });
    expect(withLook(restored, 'emulsion-looks', stock)).toMatchObject({ grain: 25, grainIso: 200, clarity: 30, sharpen: 25 });
  });

  it('stores each look in the form a saved look is read back in', () => {
    expect(new Set(BUILTIN_LOOKS.map((l) => l.id)).size).toBe(BUILTIN_LOOKS.length);
    for (const l of BUILTIN_LOOKS) {
      expect(isStockId(l.id), l.id).toBe(true);
      expect(normalizeSettings(l.settings), l.name).toEqual(l.settings);
    }
    expect(BUILTIN_LOOKS.map((l) => l.name).slice(0, 6)).toEqual(['Emulsion Standard', 'Emulsion Neg', 'Emulsion Chrome', 'Emulsion Gold', 'B&W Dynamic', 'B&W Classic']);
    // The fitted Fujifilm simulations follow, all in the Emulsion x Fuji folder: colour, then black and white.
    // Recipes come last: the community's own (named with their maker), then Fuji X Weekly's.
    const community = BUILTIN_LOOKS.filter((l) => l.category === 'Community Recipes');
    const weekly = BUILTIN_LOOKS.filter((l) => l.category === 'Fuji X Weekly');
    const recipes = [...community, ...weekly];
    const fuji = BUILTIN_LOOKS.slice(6, BUILTIN_LOOKS.length - recipes.length);
    expect(fuji.every((l) => l.category === 'Emulsion x Fuji')).toBe(true);
    expect(BUILTIN_LOOKS.slice(-recipes.length)).toEqual(recipes);
    expect(community.map((l) => l.id)).toEqual(['emulsion-fuji-reggies-portra', 'emulsion-fuji-classic-cuban-neg', 'emulsion-fuji-leica-x']);
    expect(community.every((l) => /\(.+\)$/.test(l.name))).toBe(true);
    expect(weekly.length).toBeGreaterThan(50);
    expect(new Set(BUILTIN_LOOKS.map((l) => l.name.toLowerCase())).size).toBe(BUILTIN_LOOKS.length);
    // Black and white recipes are those on Acros or Monochrome.
    for (const l of recipes) expect(l.bw, l.name).toBe(isFujiMonoSim(fujiOf(l.settings)!.sim));
    expect(weekly.filter((l) => l.bw).map((l) => l.name)).toEqual(['Monochrome Negative', 'Kentmere Pan 400', 'Ilford HP5 Plus 400', 'Ilford Pan F Plus 50']);
    expect(fuji.filter((l) => l.bw).map((l) => l.id)).toEqual(['acros', 'acros-ye', 'acros-r', 'acros-g', 'monochrome', 'monochrome-ye', 'monochrome-r', 'monochrome-g', 'sepia'].map((s) => `emulsion-fuji-${s}`));
    expect(lookFile('emulsion-looks', 'emulsion-film-neg' as StockId, 0)).toBeNull();
  });

  it('starts new edits with official Emulsion Standard, rendered with its own settings', () => {
    const fresh = defaultRecipe();
    expect(fresh).toMatchObject({ stock: 'emulsion-standard', pack: 'emulsion-looks', lookEnabled: true, lookAmount: 100, scanner: 'straight' });
    expect(lookChoices().filter(c => c.pack === 'emulsion-looks')[0]).toMatchObject({ name: 'Emulsion Standard', stock: fresh.stock, bw: false });
    expect(normalizeRecipe(JSON.parse(JSON.stringify(fresh)))).toEqual(fresh);
    const applied = withLook(defaultRecipe('neutral'), 'emulsion-looks', fresh.stock);
    expect(applied.lookSnapshot).toMatchObject({ name: 'Emulsion Standard', revision: 3, kind: 'look' });
    // An unedited photo shows Standard exactly as choosing it does, and Standard is not Neutral.
    for (const inputMode of [InputMode.SceneLinear, InputMode.DisplayLinear]) {
      const ctx = { width: 64, height: 64, seed: 1, inputMode, store: 1 };
      const neutral = developUniforms(defaultRecipe('neutral'), ctx);
      expect(developUniforms(fresh, ctx)).toEqual(developUniforms(applied, ctx));
      expect(developUniforms(fresh, ctx)).not.toEqual(neutral);
    }
  });

  it('renders B&W Classic as Pat David’s Ilford HP5 Plus 400, unchanged', () => {
    const id = 'emulsion-bw-classic' as StockId;
    expect(lookFile('emulsion-looks', id, 0)).toBe('gmic-film/bw/ilford_hp_5_plus_400.cube');
    expect(lookSettings('emulsion-looks', id)).toEqual({ colorBalance: null, curve: null, lut: { kind: 'pack', pack: 'gmic-film', stock: 'hp5', amount: 1 } });
    // With no settings of its own it is a plain LUT, so a new look can take it as its base.
    expect(lutSourceOf(withLook(defaultRecipe(), 'emulsion-looks', id))).toEqual({ kind: 'pack', pack: 'gmic-film', stock: 'hp5', amount: 1 });
  });

  it('applies with a snapshot of its settings, and photos keep it on reload', () => {
    const r = withLook(defaultRecipe(), 'emulsion-looks', 'emulsion-film-gold' as StockId);
    expect(r.lookSnapshot?.settings).toEqual(lookSettings('emulsion-looks', 'emulsion-film-gold' as StockId));
    const back = normalizeRecipe(JSON.parse(JSON.stringify(r)))!;
    expect([back.pack, back.stock]).toEqual(['emulsion-looks', 'emulsion-film-gold']);
    // Its settings aren't a LUT a new look could take as its base.
    expect(lutSourceOf(r)).toBeNull();
  });

  it('lists the B&W looks as black and white', () => {
    const bw = lookChoices().filter((c) => c.pack === 'emulsion-looks' && c.bw).map((c) => c.name);
    expect(bw).toEqual(['B&W Dynamic', 'B&W Classic', 'Acros', 'Acros + Ye', 'Acros + R', 'Acros + G',
      'Monochrome', 'Monochrome + Ye', 'Monochrome + R', 'Monochrome + G', 'Sepia',
      'Monochrome Negative', 'Kentmere Pan 400', 'Ilford HP5 Plus 400', 'Ilford Pan F Plus 50']);
  });

  it('turns colour grey in B&W Dynamic and the Fujifilm black and white looks, and warm in Sepia', () => {
    const grade = (id: string, rgb: [number, number, number]) =>
      colorBalanceRgb(rgb, cbCommit(scaledColorBalance(PACK['emulsion-looks'].looks[id as StockId]!.settings!, 1)!));
    const colours = [[0.4, 0.1, 0.05], [0.05, 0.2, 0.5], [0.1, 0.3, 0.08]] as [number, number, number][];
    const grey = BUILTIN_LOOKS.filter((l) => l.bw && l.settings.colorBalance && l.id !== 'emulsion-fuji-sepia').map((l) => l.id);
    // B&W Dynamic, the eight Acros and Monochrome looks, and the black and white recipes built on them.
    expect(grey).toHaveLength(13);
    for (const id of grey) for (const rgb of colours) {
      const [r, g, b] = grade(id, rgb);
      expect(Math.max(r, g, b) - Math.min(r, g, b), id).toBeLessThan(1e-3 * Math.max(r, 1e-3));
    }
    // Sepia: the same warm tint whatever the colour was (its tint wheels act after the desaturation).
    for (const rgb of colours) {
      const [r, g, b] = grade('emulsion-fuji-sepia', rgb);
      expect(r > g && g > b).toBe(true);
    }
  });
});
