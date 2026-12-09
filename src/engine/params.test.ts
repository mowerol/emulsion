// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { defaultRecipe } from '../film/recipe';
import { toneCurveFor, packCurve, sigmoidCurve, NEUTRAL } from './tone';
import { InputMode, developUniforms, needsPasses } from './params';
import { BLACKS_SR, blackParam } from './blacks';
import { DEFAULT_FUJI_SIM, fujiLookSettings, withFujiLook } from '../film/fujilooks';
import { FUJI_NEUTRAL } from '../film/fujirecipe';
import type { Mat3 } from '../film/stocks';

const ctx = { width: 1600, height: 1067, seed: 3, inputMode: InputMode.DisplayLinear, store: 1 };

describe('develop uniforms', () => {
  it('routes broad HDR controls through the adaptive stage and leaves legacy controls independent', () => {
    for (const [key, toneVersions] of [['highlights', defaultRecipe('neutral').toneVersions], ['whites', { whites: 2 as const }]] as const) {
      const r = { ...defaultRecipe('neutral'), toneVersions, [key]: 50 };
      const u = developUniforms(r, ctx);
      expect(u.uToneOn).toBe(1);
      expect(u.uTeqLegacy).toBe(0);
      expect(needsPasses(u).toneEqualizer).toBe(true);
      expect((u.uCbP as number[])[20]).toBeCloseTo(1, 6);
      expect(u.uExpBlack).toBe(0);
      expect(u.uSigMag).toBe(1);
    }
    // Shadows processing 3 lifts through the local stage; its negative values use processing 2's curve.
    const lift = developUniforms({ ...defaultRecipe('neutral'), shadows: 50 }, ctx);
    expect([lift.uShadowLift, lift.uTeqOn, lift.uToneOn, (lift.uToneControls as number[])[0]]).toEqual([0.5, 1, 0, 0]);
    expect(needsPasses(lift).toneEqualizer).toBe(true);
    expect((lift.uCbP as number[])[20]).toBeCloseTo(1, 6);
    const darken = developUniforms({ ...defaultRecipe('neutral'), shadows: -50 }, ctx);
    expect([darken.uShadowLift, darken.uToneOn, (darken.uToneControls as number[])[0]]).toEqual([0, 1, -50]);
    const v2 = developUniforms({ ...defaultRecipe('neutral'), toneVersions: { shadows: 2 }, shadows: 50 }, ctx);
    expect([v2.uShadowLift, v2.uToneOn, (v2.uToneControls as number[])[0]]).toEqual([0, 1, 50]);
    // Highlights processing 3 pulls down through the same local stage; positive values keep processing 2's curve.
    const pull = developUniforms({ ...defaultRecipe('neutral'), highlights: -50 }, ctx);
    expect([pull.uHighlightPull, pull.uShadowLift, pull.uTeqOn, pull.uToneOn, pull.uTeqLegacy, (pull.uToneControls as number[])[1]]).toEqual([0.5, 0, 1, 0, 0, 0]);
    expect(needsPasses(pull).toneEqualizer).toBe(true);
    const lifted = developUniforms({ ...defaultRecipe('neutral'), shadows: 40, highlights: -50 }, ctx);
    expect(lifted.uLocalToneF0).not.toEqual(lift.uLocalToneF0);
    const h2 = developUniforms({ ...defaultRecipe('neutral'), toneVersions: { highlights: 2 }, highlights: -50 }, ctx);
    expect([h2.uHighlightPull, h2.uToneOn, (h2.uToneControls as number[])[1]]).toEqual([0, 1, -50]);
    // Whites processing 3, both signs, on the same local stage: no print stretch and no curve.
    for (const whites of [-60, 40]) {
      const w = developUniforms({ ...defaultRecipe('neutral'), whites }, ctx);
      expect([w.uLocalWhites, w.uShadowLift, w.uHighlightPull, w.uTeqOn, w.uToneOn, w.uToneWhite, (w.uToneControls as number[])[3], w.uSigMag]).toEqual([whites / 100, 0, 0, 1, 0, 1, 0, 1]);
      expect(w.uSigS).toEqual(packCurve(toneCurveFor(0, 0)));
      expect(needsPasses(w).toneEqualizer).toBe(true);
    }
    expect(developUniforms({ ...defaultRecipe('neutral'), whites: 40, highlights: -50 }, ctx).uLocalToneF0).not.toEqual(pull.uLocalToneF0);
    // Saved processing 2 Whites keeps its print stretch (positive) and curve (negative).
    const w2 = developUniforms({ ...defaultRecipe('neutral'), toneVersions: { whites: 2 }, whites: -60 }, ctx);
    expect([w2.uLocalWhites, w2.uToneOn, (w2.uToneControls as number[])[3]]).toEqual([0, 1, -60]);
    const mixed = developUniforms({ ...defaultRecipe(), toneVersions: { shadows: 2 }, shadows: 100, highlights: -50, blacks: -40 }, ctx);
    expect(mixed.uToneOn).toBe(1);
    expect(mixed.uTeqLegacy).toBe(1);
    expect(mixed.uExpBlack).toBeCloseTo(0.0032, 8);
  });
  it('runs RawTherapee Blacks on the print for new edits, and nothing else', () => {
    for (const blacks of [-100, -40, 30, 200]) {
      const u = developUniforms({ ...defaultRecipe('neutral'), blacks }, ctx);
      expect(u.uBlacks).toEqual([blackParam(blacks), BLACKS_SR]);
      expect(u.uToneBlack).toBe(0);
      expect(u.uToneOn).toBe(0);
      expect(u.uExpBlack).toBe(0);
      expect((u.uBlackToe as number[])[0]).toBe(0);
      expect(u.uSigS).toEqual(packCurve(toneCurveFor(0, 0)));
    }
    expect((developUniforms(defaultRecipe('neutral'), ctx).uBlacks as number[])[0]).toBe(0);
    // Earlier processing keeps its own path and leaves this stage off.
    for (const toneVersions of [undefined, { blacks: 2 as const }]) expect((developUniforms({ ...defaultRecipe('neutral'), blacks: -50, toneVersions }, ctx).uBlacks as number[])[0]).toBe(0);
  });
  it('opens adaptive near-blacks with anchored sigmoid contrast and retains legacy target lift', () => {
    const v2 = { ...defaultRecipe('neutral'), toneVersions: { ...defaultRecipe('neutral').toneVersions, blacks: 2 as const } };
    for (const blacks of [25, 50, 100]) {
      const u = developUniforms({ ...v2, blacks }, ctx);
      expect(u.uToneBlack).toBe(0);
      expect(u.uToneOn).toBe(0);
      expect(needsPasses(u).toneEqualizer).toBe(false);
      expect(u.uSigS).toEqual(packCurve(toneCurveFor(0, 0)));
      expect((u.uBlackToe as number[])[0]).toBe(60 / 255);
      expect(u.uBlackToeCurve).toEqual(packCurve(sigmoidCurve({ ...NEUTRAL, contrast: NEUTRAL.contrast * (1 - 0.5 * blacks / 100) })));
      const legacy = developUniforms({ ...defaultRecipe('neutral'), blacks, toneVersions: undefined }, ctx);
      expect(legacy.uSigS).toEqual(packCurve(toneCurveFor(0, blacks)));
      expect((legacy.uBlackToe as number[])[0]).toBe(0);
    }
    const extended = developUniforms({ ...v2, blacks: 200 }, ctx);
    expect(extended.uBlackToeCurve).toEqual(packCurve(sigmoidCurve({ ...NEUTRAL, contrast: NEUTRAL.contrast * 0.25 })));
    const down = developUniforms({ ...v2, blacks: -100 }, ctx);
    expect(down.uToneOn).toBe(1);
    expect(down.uToneBlack).toBeLessThan(0);
    expect(down.uExpBlack).toBe(0);
  });
  it("applies a look LUT at the recipe's Amount, with the stock's own colour switched off", () => {
    const lut = { level: 2, data: new Float32Array(24), id: 7, eightBit: true };
    const r = { ...defaultRecipe('portra400'), lookAmount: 40 };
    const u = developUniforms(r, { ...ctx, look: lut });
    expect(u.uLutOn).toBe(1);
    expect(u.uLutAmount).toBeCloseTo(0.4, 12);
    expect(developUniforms({ ...r, lookEnabled: false }, { ...ctx, look: lut }).uLutOn).toBe(0);
    expect(u.uLutColor).toBe(0);
    expect(developUniforms({ ...r, lookBlend: 'color' }, { ...ctx, look: lut }).uLutColor).toBe(1);
    const own = developUniforms(r, ctx);
    expect(own.uLutOn).toBe(0);
    expect(own.uLutAmount).toBeUndefined();
  });

  it('renders the original when there is no recipe or when comparing', () => {
    expect(developUniforms(null, ctx).uCompare).toBe(1);
    expect(developUniforms(defaultRecipe(), { ...ctx, compare: true }).uCompare).toBe(1);
    expect(needsPasses(developUniforms(null, ctx))).toEqual({ highlights: false, sharpen: false, toneEqualizer: false, clarity: false, texture: false, usm: false, colorEq: false });
  });

  it('keeps the base tone independent of the selected creative stock', () => {
    expect(developUniforms(defaultRecipe('portra400'), ctx).uSigS).toEqual(developUniforms(defaultRecipe('gold200'), ctx).uSigS);
  });

  it('leaves white balance alone until it is set, then adapts from the photo\'s as-shot white', () => {
    expect(developUniforms(defaultRecipe(), ctx).uWbMat).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const r = { ...defaultRecipe(), wb: { temperature: 3200, tint: 0 } };
    const fromD65 = developUniforms(r, ctx).uWbMat as number[];
    const fromWarm = developUniforms(r, { ...ctx, white: [0.42, 0.4] }).uWbMat as number[];
    // Balancing for tungsten light makes a daylight photo blue: blue gain beats red.
    expect(fromD65[8]).toBeGreaterThan(fromD65[0]);
    expect(fromWarm).not.toEqual(fromD65);
  });

  it('uses the recorded camera channel gains for a Fuji recipe\'s Auto white balance', () => {
    const cameraToWorking: Mat3 = [[0.7288158, 0.51535386, -0.24416961], [-0.049517203, 1.4294661, -0.3799489], [0.0107025, -0.21646446, 1.205762]];
    const r = withFujiLook(defaultRecipe('neutral'), 'r', 'Recipe', fujiLookSettings(DEFAULT_FUJI_SIM, FUJI_NEUTRAL)!);
    const u = developUniforms(r, { ...ctx, inputMode: InputMode.SceneLinear, white: [0.32614687, 0.34293032], cameraToWorking, camera: { autoWhite: [0.34746826, 0.36284813] } });
    const matrix = u.uWbMat as number[];
    // Camera R/G and B/G coefficients: as shot 592/302, 481/302; Auto 539/302, 545/302.
    for (const [channel, gain] of [[0, 539 / 592], [1, 1], [2, 545 / 481]]) {
      const primary = cameraToWorking.map(row => row[channel]);
      for (let i = 0; i < 3; i++) {
        const got = primary.reduce((sum, v, k) => sum + matrix[k * 3 + i] * v, 0);
        expect(got).toBeCloseTo(primary[i] * gain, 5);
      }
    }
  });

  it('sends contrast, vibrance, saturation and shadows to the colour balance stage, not the print', () => {
    const base = developUniforms(defaultRecipe(), ctx);
    const u = developUniforms({ ...defaultRecipe(), toneVersions: undefined, contrast: 40, vibrance: -30, saturation: 25, shadows: 60 }, ctx);
    const P = u.uCbP as number[];
    expect([P[0], P[1], P[8]]).toEqual([1.4, -0.3, 0.25]);
    expect(P[20]).toBeCloseTo(1.6, 6);
    expect((base.uCbP as number[]).slice(0, 2)).toEqual([1, 0]);
    expect(u.uSigS).toEqual(base.uSigS);
    expect(u.uPrimIn).toEqual(base.uPrimIn);
    expect((u.uCbGamut as number[]).length).toBe(512);
  });

  it('push and pull change grain speed while retaining the camera base', () => {
    const at = (push: -1 | 0 | 1 | 2) => developUniforms({ ...defaultRecipe(), push }, ctx);
    expect(at(2).uSigS).toEqual(at(0).uSigS);
    // Grain is drawn at the pushed film speed: coarser when pushed.
    const zoom = (u: ReturnType<typeof at>) => (u.uGrain as number[])[1];
    expect(zoom(at(2))).toBeGreaterThan(zoom(at(0)));
    expect(zoom(at(-1))).toBeLessThan(zoom(at(0)));
  });

  it('runs the clarity filter only when Clarity is set, at darktable\'s preset at +100', () => {
    expect(needsPasses(developUniforms(defaultRecipe(), ctx)).clarity).toBe(false);
    const u = developUniforms({ ...defaultRecipe(), clarity: 100 }, ctx);
    expect(needsPasses(u).clarity).toBe(true);
    expect(u.uLl).toEqual([0.5, 0, 0, 0.33]);
    expect(needsPasses(developUniforms({ ...defaultRecipe(), clarity: 40 }, { ...ctx, compare: true })).clarity).toBe(false);
  });

  it('runs the texture equalizer only when Texture is set, with darktable\'s mix as slider / 100', () => {
    expect(needsPasses(developUniforms(defaultRecipe(), ctx)).texture).toBe(false);
    const u = developUniforms({ ...defaultRecipe(), texture: -40 }, ctx);
    expect(needsPasses(u).texture).toBe(true);
    expect(u.uTextureMix).toBe(-0.4);
  });

  it('maps darktable haze-removal controls and leaves them off by default', () => {
    const base = developUniforms(defaultRecipe(), ctx);
    expect(base.uDehazeOn).toBe(0);
    const u = developUniforms({ ...defaultRecipe(), dehaze: 60, dehazeDistance: 35 }, ctx);
    expect(u.uDehazeOn).toBe(1);
    expect(u.uDehazeStrength).toBeCloseTo(0.6);
    expect(u.uDehazeDistance).toBeCloseTo(0.35);
    expect(u.uDehazeA0).toEqual([1, 1, 1]);
  });

  it('keeps the legacy tone equalizer limited to Highlights', () => {
    expect(needsPasses(developUniforms(defaultRecipe(), ctx)).toneEqualizer).toBe(false);
    expect(needsPasses(developUniforms({ ...defaultRecipe(), toneVersions: undefined, shadows: 40 }, ctx)).toneEqualizer).toBe(false);
    const u = developUniforms({ ...defaultRecipe(), toneVersions: undefined, highlights: -40 }, ctx);
    expect(needsPasses(u).toneEqualizer).toBe(true);
    expect((u.uTeqF0 as number[]).length).toBe(4);
    expect(needsPasses(developUniforms({ ...defaultRecipe(), highlights: -10 }, { ...ctx, compare: true })).toneEqualizer).toBe(false);
  });

  it('maps whites to the display white and blacks to a lift or a cut', () => {
    const at = (whites: number, blacks: number) => developUniforms({ ...defaultRecipe(), toneVersions: undefined, whites, blacks }, ctx);
    expect(at(0, 0).uSigMag).toBe(1);
    expect(at(100, 0).uSigMag).toBeCloseTo(Math.SQRT2, 9);
    expect(at(0, 0).uExpBlack).toBe(0);
    expect(at(0, 50).uExpBlack).toBe(0);
    expect(at(0, -100).uExpBlack).toBeCloseTo(0.008, 9);
    expect(at(0, 50).uSigS).not.toEqual(at(0, 0).uSigS);
  });

  it('skips the highlight passes when halation and glow are off', () => {
    const r = { ...defaultRecipe(), halation: 0, glow: 0 };
    expect(needsPasses(developUniforms(r, ctx)).highlights).toBe(false);
    expect(needsPasses(developUniforms({ ...r, glow: 10 }, ctx)).highlights).toBe(true);
    expect(needsPasses(developUniforms({ ...r, scanner: 'straight' }, ctx)).sharpen).toBe(false);
  });

  it('uses stronger halation for new adjustments and preserves saved still/strong strength', () => {
    const r = { ...defaultRecipe(), halation: 100 };
    expect(developUniforms(r, ctx)).toMatchObject({ uHalModel: 3, uHalStrength: [.64, .16, 0] });
    expect(developUniforms({ ...r, halationVersion: 2 }, ctx)).toMatchObject({ uHalModel: 2, uHalStrength: [.12, .04, 0] });
  });
});


describe('LUT white and black targets', () => {
  const lut = { level: 2, data: new Float32Array(24), id: 1, eightBit: true };
  it('sets the curve for Whites and Blacks, preserving the zero path', () => {
    const r = { ...defaultRecipe('portra400'), toneVersions: undefined };
    const at = (whites: number, blacks: number) => developUniforms({ ...r, whites, blacks }, { ...ctx, look: lut });
    expect(at(0, -100).uExpBlack).toBeCloseTo(0.008, 9);
    expect(at(50, 25).uSigS).toEqual(packCurve(toneCurveFor(50, 25)));
    expect(developUniforms({ ...r, whites: 50, blacks: 25 }, ctx).uSigS).toEqual(at(50, 25).uSigS);
  });
});

it('tone character changes the output curve without changing grain or the Contrast slider instance', () => {
  const base = { ...defaultRecipe(), grain: 0 };
  const neutral = developUniforms(base, ctx);
  for (const toneCharacter of [-100, 100]) {
    const u = developUniforms({ ...base, toneCharacter }, ctx);
    expect(u.uSigS).not.toEqual(neutral.uSigS);
    expect(u.uCbP).toEqual(neutral.uCbP);
    expect(u.uGrain).toEqual(neutral.uGrain);
    expect((u.uGrain as number[])[0]).toBe(0);
  }
});
