// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseFilm } from './film';
import { renderFilm, type FilmRenderSettings } from './filmrender';
import { GLOW_FILTERS } from './optics';
import { srgbOetf } from './color';
import fixture from './fixtures/film-parity.json';
import { defaultRecipe, normalizeRecipe, resetAdjustments } from '../film/recipe';
import { withLook, recipeLookFile } from '../film/looks';
import { applyCopiedSettings } from '../film/copysettings';
import { applyPreset } from '../film/presets';

const floats = (file: string) => { const b = readFileSync(`src/engine/fixtures/${file}`); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const load = (name: string) => { const b = readFileSync(`public/looks/film/${existsSync(`public/looks/film/v2/${name}.film`) ? 'v2/' : ''}${name}.film`); return parseFilm(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

describe('Spectral Film image parity against the unmodified upstream engine', () => {
  const input = floats('film-parity.in.f32');
  for (const c of fixture.cases) it(c.file, () => {
    const want = floats(c.file);
    const settings: FilmRenderSettings = { pixelUm: c.pixelUm, origin: [c.origin[0], c.origin[1]], softness: 1, softnessScale: 1, edges: 1, halation: c.optics ? 1 : 0, halationScale: 1, glow: c.optics ? 25 : 0, glowScale: 1, glowFilter: GLOW_FILTERS[c.family], scanScale: 1 };
    const got = renderFilm(input, fixture.W, fixture.H, load(c.film), settings);
    let worst = 0, sum = 0;
    for (let i = 0; i < got.length; i++) {
      const error = Math.abs(got[i] - srgbOetf(Math.max(0, want[i]))) * 255;
      worst = Math.max(worst, error); sum += error;
    }
    expect(worst, JSON.stringify({ worst, mean: sum / got.length })).toBeLessThan(2.2);
    expect(sum / got.length).toBeLessThan(.3);
  });
});

describe('Spectral Film processing versions', () => {
  it('keeps saved edits on their original processing until a film is selected again', () => {
    const old = { ...withLook(defaultRecipe(), 'film', 'provia100f'), filmVersion: undefined };
    const restored = normalizeRecipe(JSON.parse(JSON.stringify(old)))!;
    expect(restored.filmVersion).toBeUndefined();
    expect(recipeLookFile(restored)).toBe('film/fujifilm_provia_100f.film');
    const current = withLook(restored, 'film', 'provia100f');
    expect(current.filmVersion).toBe(2);
    expect(recipeLookFile(current)).toBe('film/v2/fujifilm_provia_100f.film');
    expect(normalizeRecipe(JSON.parse(JSON.stringify(current)))).toEqual(current);
    expect(resetAdjustments(restored).filmVersion).toBeUndefined();
  });

  it('copies the processing with the Look, and leaves it alone for unrelated adjustments', () => {
    const old = { ...defaultRecipe(), filmVersion: undefined };
    const current = withLook(defaultRecipe(), 'film', 'gold200');
    expect(applyCopiedSettings({ recipe: old, groups: ['Look'] }, current).filmVersion).toBeUndefined();
    expect(applyCopiedSettings({ recipe: current, groups: ['Look'] }, old).filmVersion).toBe(2);
    expect(applyCopiedSettings({ recipe: current, groups: ['Exposure'] }, old).filmVersion).toBeUndefined();
    expect(applyPreset({ version: 1, id: 'test', name: 'test', groups: ['Treatment'], recipe: old }, current).filmVersion).toBeUndefined();
  });
});
