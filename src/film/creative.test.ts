// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { CB_DEFAULTS } from '../engine/colorbalance';
import { InputMode, developUniforms } from '../engine/params';
import { curveTable } from './curve';
import { colourAtRest, composedCurveTable, lookColorFor, normalizeSettings, recipeFromSettings, scaledColor, scaledColorBalance, scaledSettings, settingsFromRecipe, withoutProfileFields } from './creative';
import { lutBase } from './looks';
import { customLookId, fileLutId, registerCustomLook, registerFileLut } from './looks';
import { defaultRecipe, type Recipe } from './recipe';

const S = { rgb: [[0, 0.05], [0.5, 0.42], [1, 0.97]], r: [[0, 0], [0.5, 0.55], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0.04], [1, 1]] } as Recipe['curve'];
const graded = (): Recipe => ({
  ...defaultRecipe('portra400'), toneVersions: undefined, lookEnabled: true, pack: 't3mujinpack', lookAmount: 70,
  contrast: 20, vibrance: -10, saturation: 15, shadows: 30, exposure: 0.4, clarity: 25,
  grading: { shadows_C: 0.05, shadows_H: 220, highlights_C: 0.04, highlights_H: 50, brilliance_midtones: 0.1 },
  curve: S,
});
const ctx = { width: 64, height: 64, seed: 1, inputMode: InputMode.SceneLinear, store: 1 };
const lut = { level: 2, data: new Float32Array(24), id: 3, eightBit: true };

describe('creative profiles', () => {
  it('saves only colour and tone: Colour Grading, the colour sliders, the curve and the look', () => {
    const s = settingsFromRecipe(graded(), { kind: 'pack', pack: 't3mujinpack', stock: 'portra400', amount: 0.7 });
    expect(s.colorBalance).toMatchObject({ contrast: 0.2, vibrance: -0.1, saturation_global: 0.15, shadows_Y: 0.3, shadows_C: 0.05, shadows_H: 220 });
    expect(s.curve).toEqual(S);
    expect(JSON.stringify(s)).not.toMatch(/exposure|clarity/);
    expect(settingsFromRecipe(defaultRecipe(), null)).toEqual({ colorBalance: null, curve: null, lut: null });
  });

  it('renders a photo the same after saving it as a profile, with its colour sliders back at zero', () => {
    const r = graded();
    const id = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
    registerCustomLook(id, 'Moody', normalizeSettings(JSON.parse(JSON.stringify(
      settingsFromRecipe(r, { kind: 'pack', pack: r.pack, stock: r.stock, amount: r.lookAmount / 100 }))))!);
    const after = withoutProfileFields({ ...r, pack: 'custom', stock: customLookId(id), lookAmount: 100 });
    expect([after.contrast, after.grading, after.curve, after.exposure, after.clarity]).toEqual([0, null, null, 0.4, 25]);
    const before = developUniforms(r, { ...ctx, look: lut });
    const now = developUniforms(after, { ...ctx, look: lut });
    // The profile's instance does what the photo's own did; the photo's own now does nothing.
    expect(now.uCbL).toEqual(before.uCbP);
    expect(now.uCbLOn).toBe(1);
    expect(now.uCbP).toEqual(developUniforms(defaultRecipe(), ctx).uCbP);
    expect(now.uLutAmount).toBeCloseTo(before.uLutAmount as number, 12);
    expect(now.uCurveOn).toBe(1);
    expect(composedCurveTable(after.curve, normalizeSettings(settingsFromRecipe(r, null))!.curve, 1)).toEqual(composedCurveTable(null, r.curve, 1));
    // Amount fades all of it.
    const half = developUniforms({ ...after, lookAmount: 50 }, { ...ctx, look: lut });
    expect(half.uLutAmount).toBeCloseTo(0.35, 12);
    expect(developUniforms({ ...after, lookAmount: 0 }, ctx).uCurveOn).toBe(0);
  });

  it('retains extended shadow lift when saving, reopening and fading a custom look', () => {
    const r = { ...defaultRecipe(), shadows: 100 };
    const saved = normalizeSettings(JSON.parse(JSON.stringify(settingsFromRecipe(r, null))))!;
    expect(saved.adaptiveShadows).toBe(100);
    expect(recipeFromSettings(defaultRecipe(), saved).shadows).toBe(100);
    expect(scaledSettings(saved, 0.5).adaptiveShadows).toBe(50);
    const reopened = recipeFromSettings(defaultRecipe(), saved);
    expect(developUniforms(reopened, ctx).uCbP).toEqual(developUniforms(r, ctx).uCbP);
    expect(developUniforms(reopened, ctx).uToneControls).toEqual(developUniforms(r, ctx).uToneControls);
    expect(colourAtRest(reopened)).toBe(false);
    // Shadows processing 3 travels with the look, and is applied by the look as a lift.
    expect(saved.adaptiveShadowsVersion).toBe(3);
    expect(reopened.toneVersions?.shadows).toBe(3);
    expect(scaledSettings(saved, 0.5).adaptiveShadowsVersion).toBe(3);
    expect(developUniforms(reopened, ctx).uShadowLift).toBe(1);
    // A look saved with processing 2 keeps it.
    const old = normalizeSettings({ colorBalance: null, curve: null, lut: null, adaptiveShadows: 60 })!;
    expect(old.adaptiveShadowsVersion).toBeUndefined();
    expect(recipeFromSettings(defaultRecipe(), old).toneVersions?.shadows).toBe(2);
    expect(normalizeSettings({ colorBalance: { shadows_Y: 99 } })!.colorBalance?.shadows_Y).toBe(4);
  });

  it('detaches old extended shadow grades onto normalized controls without changing the grade', () => {
    const settings = normalizeSettings({ colorBalance: { shadows_Y: 4 } })!;
    const recipe = recipeFromSettings(defaultRecipe('neutral'), settings);
    expect(recipe.shadows).toBe(100);
    expect(recipe.toneVersions?.shadows).toBe(1);
    expect(settingsFromRecipe(recipe, null).colorBalance?.shadows_Y).toBe(4);
    expect((developUniforms(recipe, ctx).uCbP as number[])[20]).toBeCloseTo(5, 6);
  });

  it('scales a profile towards doing nothing, keeping its hues and fulcrums', () => {
    const cb = { shadows_C: 0.08, shadows_H: 210, contrast: 0.3, grey_fulcrum: 0.2, hue_angle: 20 };
    const s = { colorBalance: cb, curve: null, lut: null };
    expect(scaledColorBalance(s, 1)).toEqual({ ...CB_DEFAULTS, ...cb });
    const half = scaledColorBalance(s, 0.5)!;
    expect([half.shadows_C, half.contrast, half.hue_angle]).toEqual([0.04, 0.15, 10]);
    expect([half.shadows_H, half.grey_fulcrum]).toEqual([210, 0.2]);
    expect(scaledColorBalance(s, 0)).toEqual({ ...CB_DEFAULTS, shadows_H: 210, grey_fulcrum: 0.2 });
    expect(scaledColorBalance(null, 1)).toBeNull();
  });

  it("composes the profile's curve in front of the photo's own", () => {
    const own = { rgb: [[0, 0], [0.5, 0.6], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } as Recipe['curve'];
    expect(composedCurveTable(own, null, 1)).toEqual(curveTable(own!));
    expect(composedCurveTable(null, null, 1)).toBeNull();
    // At Amount 0 the profile's curve drops out entirely.
    expect(composedCurveTable(null, S, 0)).toBeNull();
    expect(composedCurveTable(own, S, 0)).toEqual(curveTable(own!));
    // At a table step the composition is exact: profile master, profile channel, own master, own channel.
    const both = composedCurveTable(own, S, 1)!, p = curveTable(S!), o = curveTable(own!);
    const lerp = (t: Float32Array, k: number, v: number) => { const s = v * 255, i = Math.min(Math.floor(s), 254), f = s - i; return t[i * 4 + k] * (1 - f) + t[(i + 1) * 4 + k] * f; };
    const x = 100 / 255;
    expect(both[100 * 4 + 1]).toBeCloseTo(lerp(o, 1, lerp(o, 0, lerp(p, 1, lerp(p, 0, x)))), 6);
    expect(both[100 * 4]).toBeCloseTo(x, 6);
  });

  it('reads profile files defensively', () => {
    expect(normalizeSettings(null)).toBeNull();
    const s = normalizeSettings({ colorBalance: { contrast: 9, shadows_C: 'x', highlights_C: 0.1 }, curve: 'nope', look: { pack: 'gmic-film', stock: 7 } })!;
    expect(s.colorBalance).toEqual({ contrast: 1, highlights_C: 0.1 });
    expect(s.curve).toBeNull();
    expect(s.lut).toBeNull();
    // Looks saved first wrote a system look as `look`.
    expect(normalizeSettings({ look: { pack: 'gmic-film', stock: 'x', amount: 4 } })!.lut).toEqual({ kind: 'pack', pack: 'gmic-film', stock: 'x', amount: 1 });
    expect(normalizeSettings({ lut: { kind: 'file', hash: 'nope' } })!.lut).toBeNull();
  });

  it('puts a look on the sliders to edit it, and gets the same look back when it is saved', () => {
    const hash = 'ef'.repeat(32);
    registerFileLut(hash);
    const look = settingsFromRecipe(graded(), { kind: 'file', hash, amount: 0.8 });
    const draft = recipeFromSettings(defaultRecipe(), look);
    expect(draft).toMatchObject({ contrast: 20, vibrance: -10, saturation: 15, shadows: 30, curve: S, pack: 'files', stock: fileLutId(hash), lookEnabled: true, lookAmount: 80 });
    expect(settingsFromRecipe(draft, { kind: 'file', hash, amount: draft.lookAmount / 100 })).toEqual(look);
    expect(recipeFromSettings(defaultRecipe(), { colorBalance: null, curve: null, lut: null })).toMatchObject({ lookEnabled: false, stock: 'neutral' });
    // A look's colour-only blend comes onto the photo's Blend control, and back.
    const colour = recipeFromSettings(defaultRecipe(), { ...look, lut: { kind: 'file', hash, amount: 1, blend: 'color' } });
    expect(colour.lookBlend).toBe('color');
    expect(normalizeSettings({ lut: { kind: 'file', hash, amount: 1, blend: 'color' } })!.lut?.blend).toBe('color');
  });

  it('detaches a look at part strength as fixed settings', () => {
    const look = settingsFromRecipe(graded(), { kind: 'pack', pack: 't3mujinpack', stock: 'portra400', amount: 0.8 });
    expect(scaledSettings(look, 1)).toEqual({ ...look, colorBalance: expect.objectContaining(look.colorBalance) });
    const half = scaledSettings(look, 0.5);
    expect(half.colorBalance?.contrast).toBeCloseTo(0.1, 12);
    expect(half.colorBalance?.shadows_H).toBe(220);
    expect(half.lut?.amount).toBeCloseTo(0.4, 12);
    expect(half.curve?.rgb[1][0]).toBe(0.5);
    expect(half.curve?.rgb[1][1]).toBeCloseTo(0.46, 12);
    expect(scaledSettings(look, 0).curve).toBeNull();
    expect(colourAtRest(defaultRecipe())).toBe(true);
    expect(colourAtRest(graded())).toBe(false);
  });

  it('carries HSL as a colour equalizer instance of its own, scaled by Amount', () => {
    const color = { hue: [0, 20, 0, 0, 0, 0, 0, 0], sat: [40, 0, 0, 0, -30, 0, 0, 0], bright: [0, 0, 10, 0, 0, 0, 0, 0] };
    const s = settingsFromRecipe({ ...defaultRecipe(), color }, null);
    expect(s.color).toEqual(color);
    // Through a saved file and back onto the editor's sliders.
    const read = normalizeSettings(JSON.parse(JSON.stringify(s)))!;
    expect(read.color).toEqual(color);
    expect(recipeFromSettings(defaultRecipe(), read).color).toEqual(color);
    expect(normalizeSettings({ color: { hue: [999], sat: 'x' } })!.color).toEqual({ hue: [120, 0, 0, 0, 0, 0, 0, 0], sat: new Array(8).fill(0), bright: new Array(8).fill(0) });
    expect(normalizeSettings({ color: { hue: [0], sat: [], bright: [] } })!.color).toBeUndefined();
    // Amount scales every value towards 0; nothing left is no instance.
    expect(scaledColor(color, 0.5)).toEqual({ hue: [0, 10, 0, 0, 0, 0, 0, 0], sat: [20, 0, 0, 0, -15, 0, 0, 0], bright: [0, 0, 5, 0, 0, 0, 0, 0] });
    expect(scaledColor(color, 0)).toBeNull();
    expect(scaledColor({ ...color, version: 2 }, 0.5)?.version).toBe(2);
    expect(scaledSettings(s, 0.5).color).toEqual(scaledColor(color, 0.5));
    const applied: Recipe = { ...defaultRecipe(), lookEnabled: true, lookAmount: 50, lookSnapshot: { id: 'x', name: 'X', revision: 1, kind: 'look', settings: s } };
    expect(lookColorFor(applied)).toEqual(scaledColor(color, 0.5));
    expect(lookColorFor({ ...applied, lookEnabled: false })).toBeNull();
    // A photo saved as a look hands its HSL to the look.
    expect(withoutProfileFields({ ...defaultRecipe(), color }).color).toBeNull();
    expect(colourAtRest({ ...defaultRecipe(), color })).toBe(false);
  });

  it('does not treat a look with HSL as a bare LUT', () => {
    const settings = { colorBalance: null, curve: null, lut: { kind: 'pack' as const, pack: 't3mujinpack', stock: 'portra400', amount: 1 }, color: { hue: new Array(8).fill(0), sat: [10, 0, 0, 0, 0, 0, 0, 0], bright: new Array(8).fill(0) } };
    const id = customLookId('hsl-probe');
    registerCustomLook('hsl-probe', 'HSL', settings);
    expect(lutBase('custom', id)).toBeNull();
  });

  it('carries a black and white look\'s grey mixer: uniforms by Amount, kept when detached and when read back', () => {
    const grey: [number, number, number] = [1.666, -0.326, -0.34];
    const settings = { colorBalance: { saturation_global: -1 }, curve: null, lut: null, grey };
    const r = { ...defaultRecipe(), lookEnabled: true, lookAmount: 100, lookSnapshot: { id: 'bw', name: 'BW', revision: 1, kind: 'look' as const, settings } };
    const full = developUniforms(r, ctx);
    expect(full.uGreyAmount).toBe(1);
    expect((full.uGreyMix as number[]).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(developUniforms({ ...r, lookAmount: 40 }, ctx).uGreyAmount).toBeCloseTo(0.4, 12);
    expect(developUniforms(defaultRecipe(), ctx).uGreyAmount).toBe(0);
    // Detached at part Amount, the grey mix keeps that strength and renders the same.
    const half = scaledSettings(settings, 0.5);
    expect(half.grey).toEqual(grey);
    expect(half.greyAmount).toBe(0.5);
    expect(developUniforms({ ...r, lookSnapshot: { ...r.lookSnapshot, settings: half } }, ctx).uGreyAmount).toBe(0.5);
    expect(scaledSettings(settings, 0).grey).toBeUndefined();
    // Saved and read back: weights kept (clamped to darktable's range), all-zero weights dropped.
    expect(normalizeSettings(JSON.parse(JSON.stringify(half)))).toMatchObject({ grey, greyAmount: 0.5 });
    expect(normalizeSettings({ ...settings, grey: [3, -0.5, -0.5] })!.grey).toEqual([2, -0.5, -0.5]);
    expect(normalizeSettings({ ...settings, grey: [0, 0, 0] })!.grey).toBeUndefined();
    expect(normalizeSettings(settings)!.greyAmount).toBeUndefined();
  });
});
