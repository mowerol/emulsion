// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { SLIDERS, defaultRecipe, normalizeRecipe, recipeKey, resetAdjustments, resetSection, sectionChanged, withSettingsFrom, withStock } from './recipe';
import { colorSliderOffset, CURRENT_COLOR_VERSION, filmStructureOf, withColorValue, withGlowFilter, withSlider } from './recipe';
import { withLook } from './looks';
import { COPY_GROUPS } from './copysettings';

it('uses the calibrated HSL response for new adjustments and preserves saved HSL', () => {
  const legacy = normalizeRecipe({ color: { hue: [80], sat: [-30], bright: [30] } })!;
  expect(withColorValue(legacy, 'hue', 0, 120).color?.version).toBeUndefined();
  expect(colorSliderOffset('hue', 120, legacy.color?.version)).toBe(36);
  expect(colorSliderOffset('sat', 100, legacy.color?.version)).toBe(0.5);

  const edited = withColorValue(resetSection(legacy, 'color'), 'sat', 0, 100);
  expect(edited.color?.version).toBe(CURRENT_COLOR_VERSION);
  expect(normalizeRecipe(JSON.parse(JSON.stringify(edited)))?.color).toEqual(edited.color);
  expect(colorSliderOffset('sat', 100, edited.color?.version)).toBe(0.8);
  expect(colorSliderOffset('sat', -100, edited.color?.version)).toBe(-0.6);
  expect(colorSliderOffset('bright', 100, legacy.color?.version)).toBe(0.3);
  expect(colorSliderOffset('bright', 100, edited.color?.version)).toBe(1);
  expect(withColorValue(edited, 'sat', 0, 0).color).toBeNull();
});

it('preserves saved HDR processing and adopts adaptive processing only when an old control is clear', () => {
  const legacy = normalizeRecipe({ shadows: 70, highlights: -80, whites: 25, blacks: -10 })!;
  expect(legacy.toneVersions).toBeUndefined();
  expect(withSlider(legacy, 'shadows', 100).toneVersions).toBeUndefined();
  const cleared = withSlider(legacy, 'shadows', 0);
  expect(withSlider(cleared, 'shadows', 100).toneVersions).toEqual({ shadows: 3 });
  expect(resetSection(legacy, 'hdr').toneVersions).toEqual(defaultRecipe().toneVersions);
  const saved = { ...defaultRecipe(), shadows: 80, highlights: -60, whites: 30, blacks: -20 };
  expect(normalizeRecipe(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
});

it('keeps a saved adaptive Blacks edit and moves Blacks to RawTherapee processing once cleared', () => {
  expect(defaultRecipe().toneVersions?.blacks).toBe(3);
  const adaptive = normalizeRecipe({ blacks: -40, toneVersions: { blacks: 2, shadows: 2 } })!;
  expect(adaptive.toneVersions).toEqual({ blacks: 2, shadows: 2 });
  expect(withSlider(adaptive, 'blacks', -60).toneVersions?.blacks).toBe(2);
  const cleared = withSlider(adaptive, 'blacks', 0);
  expect(cleared.toneVersions?.blacks).toBe(3);
  expect(withSlider(cleared, 'blacks', -60).toneVersions?.blacks).toBe(3);
  expect(normalizeRecipe(JSON.parse(JSON.stringify({ ...cleared, blacks: -60 })))!.toneVersions?.blacks).toBe(3);
  // Processing 3 exists for Shadows, Highlights and Whites (the local stage) and Blacks.
  expect(normalizeRecipe({ shadows: 20, toneVersions: { shadows: 3 } })!.toneVersions).toEqual({ shadows: 3 });
  expect(normalizeRecipe({ highlights: 20, toneVersions: { highlights: 3, whites: 3 } })!.toneVersions).toEqual({ highlights: 3, whites: 3 });
});

it('keeps a saved Whites processing 2 edit and moves to processing 3 once cleared', () => {
  expect(defaultRecipe().toneVersions?.whites).toBe(3);
  const old = normalizeRecipe({ whites: 40, toneVersions: { whites: 2 } })!;
  expect(old.toneVersions).toEqual({ whites: 2 });
  expect(withSlider(old, 'whites', -30).toneVersions?.whites).toBe(2);
  const cleared = withSlider(old, 'whites', 0);
  expect(withSlider(cleared, 'whites', -30).toneVersions?.whites).toBe(3);
  expect(normalizeRecipe(JSON.parse(JSON.stringify({ ...cleared, whites: -30 })))!.toneVersions?.whites).toBe(3);
});

it('keeps a saved Highlights processing 2 edit and moves to processing 3 once cleared', () => {
  expect(defaultRecipe().toneVersions?.highlights).toBe(3);
  const old = normalizeRecipe({ highlights: -60, toneVersions: { highlights: 2 } })!;
  expect(withSlider(old, 'highlights', -80).toneVersions?.highlights).toBe(2);
  const cleared = withSlider(old, 'highlights', 0);
  expect(withSlider(cleared, 'highlights', -40).toneVersions?.highlights).toBe(3);
});

it('gives Blacks a −100…+100 slider and keeps older edits saved up to +200', () => {
  const def = SLIDERS.find(d => d.key === 'blacks')!;
  expect([def.min, def.max]).toEqual([-100, 100]);
  const recipe = withSlider(defaultRecipe(), 'blacks', 100);
  expect(normalizeRecipe(JSON.parse(JSON.stringify(recipe)))).toEqual(recipe);
  expect(normalizeRecipe({ ...recipe, blacks: 150 })!.blacks).toBe(100);
  // Adaptive (2) and legacy Blacks went to +200 in 0.3.3 and 0.3.4: they render as saved.
  const adaptive = normalizeRecipe({ blacks: 150, toneVersions: { blacks: 2 } })!;
  expect(adaptive.blacks).toBe(150);
  expect(normalizeRecipe(JSON.parse(JSON.stringify(adaptive)))).toEqual(adaptive);
  expect(normalizeRecipe({ blacks: 150 })!.blacks).toBe(150);
  expect(normalizeRecipe({ blacks: 999, toneVersions: { blacks: 2 } })!.blacks).toBe(200);
});

it('keeps extended legacy shadow rendering while presenting a -100 to +100 slider', () => {
  for (const value of [150, 250, 400]) {
    const saved = normalizeRecipe({ shadows: value })!;
    expect(saved.shadows).toBe(value / 4);
    expect(saved.toneVersions).toEqual({ shadows: 1 });
    expect(normalizeRecipe(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  }
  const transitional = normalizeRecipe({ shadows: 400, toneVersions: { shadows: 2 } })!;
  expect(transitional.shadows).toBe(100);
  expect(transitional.toneVersions).toEqual({ shadows: 2 });
});

it('preserves active legacy optics across save, edits, copy, and reset', () => {
  const old = { ...defaultRecipe(), halation: 40, glow: 30, halationVersion: undefined, glowVersion: undefined };
  const restored = normalizeRecipe(JSON.parse(JSON.stringify(old)))!;
  expect(restored).toMatchObject({ halation: 40, glow: 30, halationVersion: undefined, glowVersion: undefined });
  expect(withSlider(restored, 'halation', 60).halationVersion).toBeUndefined();
  expect(withSlider(restored, 'halationSize', 150).halationVersion).toBe(3);
  expect(withSlider(withSlider(restored, 'halation', 0), 'halation', 30).halationVersion).toBe(3);
  expect(normalizeRecipe({ glow: 0 })?.glowVersion).toBe(2);
  expect(resetSection(restored, 'optics')).toMatchObject({ halation: 0, glow: 0, halationSize: 100, glowSize: 100, halationVersion: 3, glowVersion: 2 });
});

it('preserves saved still/strong halation until cleared or resized, and saves the stronger model', () => {
  const saved = { ...defaultRecipe(), halation: 40, halationVersion: 2 as const };
  const restored = normalizeRecipe(JSON.parse(JSON.stringify(saved)))!;
  expect(restored).toEqual(saved);
  expect(withSlider(restored, 'halation', 60).halationVersion).toBe(2);
  expect(withSlider(restored, 'halationSize', 150).halationVersion).toBe(3);
  const fresh = withSlider(withSlider(restored, 'halation', 0), 'halation', 40);
  expect(fresh.halationVersion).toBe(3);
  expect(normalizeRecipe(JSON.parse(JSON.stringify(fresh)))).toEqual(fresh);
});
import { STOCK, STOCKS } from './stocks';
import { SCANNERS } from './scanners';

describe('recipes', () => {
  it('reads the look pack and Amount, retiring old parametric stocks and defaulting to the LUT pack', () => {
    const old = normalizeRecipe({ stock: 'portra400' })!;
    expect(old.pack).toBe('t3mujinpack');
    expect(old.lookEnabled).toBe(false);
    expect(old.lookAmount).toBe(100);
    const r = normalizeRecipe({ stock: 'portra400', pack: 't3mujinpack', lookAmount: 140 })!;
    expect(r.pack).toBe('t3mujinpack');
    expect(r.lookAmount).toBe(100);
    expect(normalizeRecipe({ pack: 'nope', lookAmount: 35 })!).toMatchObject({ pack: 't3mujinpack', lookAmount: 35 });
    expect(resetAdjustments({ ...defaultRecipe('portra400'), pack: 't3mujinpack', lookAmount: 60, exposure: 1 })).toMatchObject({ pack: 't3mujinpack', lookAmount: 60, exposure: 0 });
  });

  it('rejects things that are not recipes', () => {
    for (const v of [null, undefined, 3, 'portra', [], true]) expect(normalizeRecipe(v)).toBeNull();
  });

  it('fills defaults from the stock and clamps out-of-range values', () => {
    const r = normalizeRecipe({ stock: 'portra400', pack: 't3mujinpack', exposure: 99, grain: -4, push: 7, scanner: 'nope' })!;
    expect(r.stock).toBe('portra400');
    expect(r.exposure).toBe(5);
    expect(r.grain).toBe(0);
    expect(r.push).toBe(0);
    expect(r.scanner).toBe('frontier');
    expect(r.halation).toBe(STOCK.portra400.halation);
  });

  it('falls back to a known stock', () => {
    expect(normalizeRecipe({ stock: 'aerochrome' })!.stock).toBe('neutral');
  });

  it.each([-5, -4.25, 0.35, 4.25, 5])('round-trips through JSON unchanged at %s EV', (exposure) => {
    const r = { ...defaultRecipe('ektar100', 'noritsu'), push: 1 as const, exposure, wb: { temperature: 4300, tint: -12 } };
    expect(normalizeRecipe(JSON.parse(JSON.stringify(r)))).toEqual(r);
  });

  it('clamps or drops white balance read from a sidecar', () => {
    expect(normalizeRecipe({ stock: 'portra400', wb: { temperature: 900, tint: 400 } })!.wb).toEqual({ temperature: 2000, tint: 100 });
    expect(normalizeRecipe({ stock: 'portra400', wb: { temperature: 'warm' } })!.wb).toBeNull();
    expect(normalizeRecipe({ stock: 'portra400', warmth: 40 })!.wb).toBeNull();
  });

  it('switching look moves no slider: grain, its size and halation stay', () => {
    const r = { ...defaultRecipe('portra400'), exposure: 0.5, halation: 70, grain: 40, grainIso: 1600 };
    const s = withStock(r, 'trix400');
    expect(s).toEqual({ ...r, stock: 'trix400', lookEnabled: true });
    expect(withStock(null, 'ektar100')).toEqual({ ...defaultRecipe(), stock: 'ektar100', pack: 't3mujinpack', lookEnabled: true });
    expect(withStock(null, 'ektar100').grainIso).toBe(defaultRecipe().grainIso);
  });

  it('reads the LUT blend, normal unless it says colour', () => {
    expect(normalizeRecipe({ stock: 'portra400', pack: 't3mujinpack', lookBlend: 'color' })!.lookBlend).toBe('color');
    expect(normalizeRecipe({ stock: 'portra400', pack: 't3mujinpack', lookBlend: 'screen' })!.lookBlend).toBe('normal');
    expect(normalizeRecipe({})!.lookBlend).toBe('normal');
  });

  it('reset keeps stock, development and scanner', () => {
    const r = { ...defaultRecipe('gold200', 'flatbed'), push: 2 as const, contrast: 30 };
    const out = resetAdjustments(r);
    expect([out.stock, out.scanner, out.push, out.contrast]).toEqual(['gold200', 'flatbed', 2, 0]);
  });

  it('every stock default sits inside its slider range', () => {
    for (const s of STOCKS) {
      const r = defaultRecipe(s.id);
      for (const d of SLIDERS) {
        expect(r[d.key]).toBeGreaterThanOrEqual(d.min);
        expect(r[d.key]).toBeLessThanOrEqual(d.max);
      }

    }
    expect(SCANNERS.every((sc) => sc.white > sc.black)).toBe(true);
  });

  it('keys distinguish recipes', () => {
    expect(recipeKey(null)).toBe('original');
    expect(recipeKey(defaultRecipe())).not.toBe(recipeKey({ ...defaultRecipe(), exposure: 0.05 }));
  });

  it('resets one section to its defaults and leaves the rest', () => {
    const r = { ...defaultRecipe('cinestill800t'), exposure: 1, wb: { temperature: 4000, tint: 5 }, grain: 60, grainIso: 1600, push: 1 as const };
    const a = resetSection(r, 'adjust');
    expect(a.exposure).toBe(0);
    expect(a.wb).toBeNull();
    expect(a.grain).toBe(60);
    expect(a.push).toBe(1);
    const g = resetSection(r, 'grain');
    expect(g.grain).toBe(defaultRecipe('cinestill800t').grain);
    expect(g.grainIso).toBe(defaultRecipe('cinestill800t').grainIso);
    expect(g.exposure).toBe(1);
    expect(resetSection(r, 'development').push).toBe(0);
    expect(sectionChanged(r, 'adjust')).toBe(true);
    expect(sectionChanged(a, 'adjust')).toBe(false);
    expect(sectionChanged(r, 'curve')).toBe(false);
    expect(sectionChanged(null, 'grain')).toBe(false);
  });
});

describe('Glow filter', () => {
  it('is Black Pro-Mist when absent, and keeps only darktable\'s other filters', () => {
    expect(defaultRecipe().glowFilter).toBeUndefined();
    expect(normalizeRecipe({ ...defaultRecipe(), glowFilter: 'cinebloom' })!.glowFilter).toBe('cinebloom');
    for (const v of ['black-pro-mist', 'softfx', 3, null]) expect(normalizeRecipe({ ...defaultRecipe(), glowFilter: v })!.glowFilter).toBeUndefined();
  });
  it('moves a legacy Glow onto the new renderer, as its size does', () => {
    const legacy = normalizeRecipe({ ...defaultRecipe(), glow: 40, glowVersion: undefined })!;
    expect(legacy.glowVersion).toBeUndefined();
    const picked = withGlowFilter(legacy, 'glimmerglass');
    expect(picked).toMatchObject({ glowFilter: 'glimmerglass', glowVersion: 2, glow: 40 });
    expect('glowFilter' in withGlowFilter(picked, 'black-pro-mist')).toBe(false);
  });
  it('resets with the Optics section', () => {
    const r = withGlowFilter({ ...defaultRecipe(), glow: 30 }, 'pro-mist');
    expect(sectionChanged(r, 'optics')).toBe(true);
    expect(resetSection(r, 'optics').glowFilter).toBeUndefined();
    expect(sectionChanged(withGlowFilter(defaultRecipe(), 'pro-mist'), 'optics')).toBe(true);
  });
});

describe('crop in recipes', () => {
  const crop = { x: 0.1, y: 0.1, w: 0.6, h: 0.6, angle: 2.5, aspect: '1:1' as const };

  it('reads a crop from a sidecar and keeps it through slider resets', () => {
    const r = normalizeRecipe({ ...defaultRecipe(), crop })!;
    expect(r.crop).toEqual(crop);
    expect(resetAdjustments({ ...r, exposure: 1 }).crop).toEqual(crop);
    expect(resetSection(r, 'crop').crop).toBeNull();
    expect(sectionChanged(r, 'crop')).toBe(true);
    expect(normalizeRecipe({ ...defaultRecipe() })!.crop).toBeNull();
  });

  it('keeps each frame\'s own crop when settings are pasted', () => {
    const from = { ...defaultRecipe('portra400'), crop };
    expect(withSettingsFrom(from, null).crop).toBeNull();
    const other = { ...defaultRecipe(), crop: { ...crop, x: 0.2 } };
    expect(withSettingsFrom(from, other)).toEqual({ ...from, crop: other.crop });
  });

  it('reads capture sharpening saved under its old name, and keeps sharpening off in edits saved before it existed', () => {
    const r = normalizeRecipe({ stock: 'neutral', sharpening: 60 })!;
    expect(r.captureSharpening).toBe(60);
    expect(r.sharpen).toBe(0);
    expect(r.sharpenRadius).toBe(0.8);
    expect(r.sharpenMasking).toBe(0);
    expect(normalizeRecipe({ captureSharpening: 30, sharpening: 60 })!.captureSharpening).toBe(30);
    expect(normalizeRecipe({ stock: 'neutral' })!.captureSharpening).toBe(0);
    expect(resetSection({ ...r, sharpen: 40, sharpenRadius: 1.2, clarity: 20 }, 'detail')).toEqual({ ...r, captureSharpening: 100, sharpen: 15 });
  });

  it('keeps the old mask on edits sharpened before sharpenVersion 2, until sharpening is cleared', () => {
    const old = normalizeRecipe({ stock: 'neutral', sharpen: 30, sharpenMasking: 10 })!;
    expect(old.sharpenVersion).toBeUndefined();
    expect(old.sharpenMasking).toBe(10);
    expect(normalizeRecipe({ stock: 'neutral', sharpen: 30 })!.sharpenMasking).toBe(10);
    expect(normalizeRecipe(JSON.parse(JSON.stringify(old)))).toEqual(old);
    expect(withSlider(old, 'sharpenMasking', 40).sharpenVersion).toBeUndefined();
    expect(withSlider(old, 'sharpen', 50).sharpenVersion).toBeUndefined();
    // Cleared: today's mask, with an untouched Masking at today's default and a chosen one kept.
    expect(withSlider(old, 'sharpen', 0)).toMatchObject({ sharpenVersion: 3, sharpenMasking: 0, sharpenRadius: 0.8 });
    expect(withSlider({ ...old, sharpenMasking: 35, sharpenRadius: 1.5 }, 'sharpen', 0)).toMatchObject({ sharpenVersion: 3, sharpenMasking: 35, sharpenRadius: 1.5 });
    expect(normalizeRecipe({ stock: 'neutral', sharpen: 0, sharpenMasking: 10 })).toMatchObject({ sharpenVersion: 3, sharpenMasking: 0 });
    expect(resetSection(old, 'detail')).toMatchObject({ sharpenVersion: 3, sharpenMasking: 0 });
    // A Masking of 10 chosen on today's mask stays 10.
    const now = normalizeRecipe({ ...defaultRecipe(), sharpenMasking: 10 })!;
    expect(now).toMatchObject({ sharpenVersion: 3, sharpenMasking: 10 });
    expect(withSlider(now, 'sharpen', 0).sharpenMasking).toBe(10);
    expect(COPY_GROUPS.Sharpening).toContain('sharpenVersion');
  });

  it('keeps the soft threshold on edits from 0.4.0 (sharpenVersion 2) until sharpening or Masking is cleared', () => {
    const v2 = { ...defaultRecipe(), sharpenVersion: 2, sharpen: 20, sharpenRadius: 0.5, sharpenMasking: 4 };
    const open = normalizeRecipe(v2)!;
    expect(open).toMatchObject({ sharpenVersion: 2, sharpen: 20, sharpenRadius: 0.5, sharpenMasking: 4 });
    expect(normalizeRecipe(open)).toEqual(open);
    expect(withSlider(open, 'sharpenMasking', 30)).toMatchObject({ sharpenVersion: 2, sharpenMasking: 30 });
    // At 0 every mask is the same, so the next one is today's.
    expect(withSlider(open, 'sharpenMasking', 0)).toMatchObject({ sharpenVersion: 3, sharpenRadius: 0.5 });
    expect(normalizeRecipe({ ...v2, sharpenMasking: 0 })).toMatchObject({ sharpenVersion: 3, sharpen: 20, sharpenRadius: 0.5, sharpenMasking: 0 });
    // Not sharpened: today's defaults, ready for when it is.
    expect(normalizeRecipe({ ...v2, sharpen: 0 })).toMatchObject({ sharpenVersion: 3, sharpenRadius: 0.8, sharpenMasking: 0 });
    // Edits before either, with no radius saved, keep the one they rendered with.
    expect(normalizeRecipe({ stock: 'neutral', sharpen: 30 })!.sharpenRadius).toBe(0.5);
  });

  it("sharpens new edits with RawTherapee's 20 capture iterations and a light unsharp mask everywhere", () => {
    const r = defaultRecipe();
    expect(r.captureSharpening).toBe(100);
    expect(r).toMatchObject({ sharpen: 15, sharpenRadius: 0.8, sharpenMasking: 0, sharpenVersion: 3 });
    expect(normalizeRecipe(r)).toEqual(r);
  });

  it('reads Colour from a sidecar, clamping it, and keeps an untouched one as null', () => {
    const r = normalizeRecipe({ color: { hue: [200, 0, 10], sat: [0, -150, 0, 0, 0, 0, 0, 40], bright: 'x' } })!;
    expect(r.color).toEqual({ hue: [120, 0, 10, 0, 0, 0, 0, 0], sat: [0, -100, 0, 0, 0, 0, 0, 40], bright: [0, 0, 0, 0, 0, 0, 0, 0] });
    expect(normalizeRecipe({ color: { hue: [0], sat: [], bright: [] } })!.color).toBeNull();
    expect(resetSection({ ...r }, 'color').color).toBeNull();
  });
});

describe('camera base and optional creative look', () => {
  it('starts new edits from Emulsion Standard with a straight scanner', () => {
    expect(defaultRecipe()).toMatchObject({ lookEnabled: true, stock: 'emulsion-standard', pack: 'emulsion-looks', scanner: 'straight' });
    expect(defaultRecipe('neutral')).toMatchObject({ lookEnabled: false, stock: 'neutral', pack: 't3mujinpack' });
    expect(defaultRecipe('portra400')).toMatchObject({ lookEnabled: true, stock: 'portra400', pack: 't3mujinpack' });
  });
  it('keeps existing LUTs and retires parametric stock selections', () => {
    expect(normalizeRecipe({ stock: 'portra400', pack: 't3mujinpack' })).toMatchObject({ lookEnabled: true, scanner: 'frontier' });
    expect(normalizeRecipe({ stock: 'pro400h' })).toMatchObject({ lookEnabled: false, stock: 'neutral', pack: 't3mujinpack' });
    expect(normalizeRecipe({ stock: 'neutral', pack: 't3mujinpack', exposure: 0.5 })).toMatchObject({ lookEnabled: false, stock: 'neutral', pack: 't3mujinpack', exposure: 0.5 });
  });
  it('drops the retired camera profile choice from older sidecars', () => {
    const r = normalizeRecipe({ ...defaultRecipe(), profile: `dcp:${'a'.repeat(64)}`, autoProfile: 'a'.repeat(64) });
    expect(r).not.toHaveProperty('profile');
    expect(r).not.toHaveProperty('autoProfile');
  });
});

describe('Film structure (Film softness and Film edges together)', () => {
  it('is one 0–100 slider; the two old sliders are gone', () => {
    const def = SLIDERS.find(d => d.key === 'filmStructure')!;
    expect([def.label, def.min, def.max]).toEqual(['Film structure', 0, 100]);
    expect(SLIDERS.some(d => (d.key as string) === 'filmEdges' || (d.key as string) === 'filmSoftness')).toBe(false);
    expect(filmStructureOf(defaultRecipe())).toEqual({ edges: 0, softness: 0 });
  });

  it('drives both effects by the one value', () => {
    expect(filmStructureOf(withSlider(defaultRecipe(), 'filmStructure', 70))).toEqual({ edges: 70, softness: 70 });
  });

  it('opens saved equal values as Film structure, and keeps other saved pairs exactly', () => {
    const same = normalizeRecipe({ filmEdges: 100, filmSoftness: 100 })!;
    expect(same.filmStructure).toBe(100);
    expect([same.filmEdges, same.filmSoftness]).toEqual([undefined, undefined]);
    const apart = normalizeRecipe({ filmEdges: 150, filmSoftness: 0 })!;
    expect(filmStructureOf(apart)).toEqual({ edges: 150, softness: 0 });
    expect(apart.filmStructure).toBe(75);
    const strong = normalizeRecipe({ filmEdges: 180, filmSoftness: 180 })!;
    expect(filmStructureOf(strong)).toEqual({ edges: 180, softness: 180 });
    expect(strong.filmStructure).toBe(100);
    // Saved again and reopened, the same.
    expect(filmStructureOf(normalizeRecipe(JSON.parse(recipeKey(apart)))!)).toEqual({ edges: 150, softness: 0 });
  });

  it('moving the slider or resetting the section replaces the saved pair', () => {
    const apart = normalizeRecipe({ filmEdges: 150, filmSoftness: 0 })!;
    expect(filmStructureOf(withSlider(apart, 'filmStructure', 40))).toEqual({ edges: 40, softness: 40 });
    const reset = resetSection(apart, 'optics');
    expect(filmStructureOf(reset)).toEqual({ edges: 0, softness: 0 });
    expect(sectionChanged(reset, 'optics')).toBe(false);
  });
});

describe('Spectral Film scanner sharpening', () => {
  it('turns on with a film stock, as darktable has it, and is off in edits saved before it', () => {
    const film = withLook(defaultRecipe(), 'film', 'gold200');
    expect(film.scanSharpening).toBe(true);
    expect(normalizeRecipe({ ...defaultRecipe(), pack: 'film', stock: 'gold200', filmVersion: 2 })!.scanSharpening).toBeUndefined();
    expect(defaultRecipe().scanSharpening).toBeUndefined();
  });

  it('is saved, survives a reset of the adjustments and travels with the look', () => {
    const off = { ...withLook(defaultRecipe(), 'film', 'gold200'), scanSharpening: false };
    expect(normalizeRecipe(JSON.parse(recipeKey(off)))!.scanSharpening).toBe(false);
    expect(resetAdjustments(off).scanSharpening).toBe(false);
    expect(COPY_GROUPS.Look).toContain('scanSharpening');
  });
});
