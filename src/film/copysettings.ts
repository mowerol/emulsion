// SPDX-License-Identifier: GPL-3.0-or-later
// Copy scopes keep coupled settings together (a Look and its snapshot, a sharpening amount
// and its radius). Unchecked fields always belong to the destination photo.
import { defaultRecipe, type Recipe } from './recipe';
import { copyToneVersions } from '../engine/adaptivetone';

export const COPY_GROUPS = {
  Look: ['filmVersion', 'scanSharpening', 'lookEnabled', 'stock', 'pack', 'lookAmount', 'lookBlend', 'lookSnapshot'],
  'White balance': ['wb'],
  Exposure: ['exposure'],
  Contrast: ['contrast'],
  'Tone character': ['toneCharacter'],
  Highlights: ['highlights'],
  Shadows: ['shadows'],
  Whites: ['whites'],
  Blacks: ['blacks'],
  'Tone curve': ['curve'],
  Vibrance: ['vibrance'],
  Saturation: ['saturation'],
  'Colour mixer': ['color'],
  'Colour Grading': ['grading'],
  'Scanner finish': ['scanner', 'scannerFromLook'],
  Halation: ['halation', 'halationSize', 'halationVersion'],
  Glow: ['glow', 'glowSize', 'glowVersion', 'glowFilter'],
  'Film structure': ['filmStructure', 'filmEdges', 'filmSoftness'],
  Vignette: ['vignette'],
  Grain: ['push', 'grainType', 'grain', 'grainIso', 'grainMidtones', 'grainSoftness'],
  Texture: ['texture'],
  Clarity: ['clarity'],
  Dehaze: ['dehaze', 'dehazeDistance'],
  'Capture sharpening': ['captureSharpening'],
  Sharpening: ['sharpen', 'sharpenRadius', 'sharpenMasking', 'sharpenVersion'],
  'Noise reduction': ['noiseReduction', 'profiledDenoise', 'hotPixels'],
  'Lens corrections': ['lens', 'rawCa'],
  Crop: ['crop'],
  Transform: ['transform'],
  Masks: ['masks'],
  'Heal and Remove': ['retouch', 'retouchScales'],
} as const satisfies Record<string, readonly (keyof Recipe)[]>;

export type CopyGroup = keyof typeof COPY_GROUPS;
export const ALL_COPY_GROUPS = Object.keys(COPY_GROUPS) as CopyGroup[];
const OPT_IN: readonly CopyGroup[] = ['Crop', 'Transform', 'Masks', 'Heal and Remove'];
export const DEFAULT_COPY_GROUPS = ALL_COPY_GROUPS.filter(g => !OPT_IN.includes(g));

export const COPY_SECTIONS = [
  { title: 'Develop', groups: ['Look', 'White balance', 'Exposure', 'Contrast', 'Tone character', 'Highlights', 'Shadows', 'Whites', 'Blacks', 'Tone curve'] },
  { title: 'Colour and finish', groups: ['Vibrance', 'Saturation', 'Colour mixer', 'Colour Grading', 'Scanner finish', 'Halation', 'Glow', 'Film structure', 'Vignette', 'Grain'] },
  { title: 'Detail and optics', groups: ['Texture', 'Clarity', 'Dehaze', 'Capture sharpening', 'Sharpening', 'Noise reduction', 'Lens corrections'] },
  { title: 'Geometry and local edits', groups: ['Crop', 'Transform', 'Masks', 'Heal and Remove'] },
] as const satisfies readonly { title: string; groups: readonly CopyGroup[] }[];

export interface CopiedSettings { recipe: Recipe; groups: CopyGroup[] }

/** Unknown saved selections are dropped; an explicit empty selection stays empty. */
export function normalizeCopyGroups(value: unknown): CopyGroup[] {
  // 'Film edges and softness' became 'Film structure' (2026-11-28).
  return Array.isArray(value) ? ALL_COPY_GROUPS.filter(g => value.includes(g) || g === 'Film structure' && value.includes('Film edges and softness')) : [...DEFAULT_COPY_GROUPS];
}

/** Selected neutral values clear the destination's settings, just as non-neutral values replace them. */
export function applyCopiedSettings(clip: CopiedSettings, target: Recipe | null): Recipe {
  const result = { ...(target ?? defaultRecipe()) };
  for (const group of clip.groups) for (const key of COPY_GROUPS[group]) {
    Object.assign(result, { [key]: structuredClone(clip.recipe[key]) });
  }
  result.toneVersions = copyToneVersions(clip.recipe.toneVersions, result.toneVersions, clip.groups.flatMap(group => [...COPY_GROUPS[group]]));
  return result;
}
