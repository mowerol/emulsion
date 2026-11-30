// SPDX-License-Identifier: GPL-3.0-or-later
// Undo and redo for edits: every change to recipes, stars or colour tags is a
// step that records each photo it touched, before and after. Pure, so it can be tested.

import { SLIDER, defaultRecipe, type Recipe, type SliderKey } from '../film/recipe';
import { STOCK } from '../film/stocks';
import type { Marks } from './marks';
import type { PhotoMeta } from './meta';
import type { Photo } from './store';

const keysChanged = (a: Recipe, b: Recipe) =>
  (Object.keys(b) as (keyof Recipe)[]).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

/** One photo's look, or (with `marks`) its stars and colour tag, or (with `meta`) its source's metadata, before and after. */
export type Change =
  | { path: string; frames?: false; marks?: false; meta?: false; before: Recipe | null; after: Recipe | null }
  | { path: string; frames?: false; marks: true; meta?: false; before: Marks; after: Marks }
  /** A source's keywords and IPTC fields: `path` is the source file, shared by its copies. */
  | { path: string; frames?: false; marks?: false; meta: true; before: PhotoMeta; after: PhotoMeta }
  | { path: string; frames: true; marks?: false; meta?: false; before: Photo[]; after: Photo[] };

export interface Step {
  label: string;
  changes: Change[];
  /** Edits with the same key in quick succession merge into one step. */
  key: string;
  at: number;
  /** In-memory tool edits, discarded when their session is applied or cancelled. */
  transient?: { scope: string; before: () => void; after: () => void };
}

/** A slider drag sends a stream of edits; ones this close together are one step. */
export const MERGE_MS = 1000;
export const LIMIT = 200;

export class History {
  private past: Step[] = [];
  private future: Step[] = [];

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  get undoLabel() {
    return this.past[this.past.length - 1]?.label ?? null;
  }
  get redoLabel() {
    return this.future[this.future.length - 1]?.label ?? null;
  }

  record(label: string, changes: Change[], now: number, key = `${label}|${changes.map((c) => c.path).join('|')}`, continuous = false) {
    if (!changes.length) return;
    this.future = [];
    const last = this.past[this.past.length - 1];
    if (last && last.key === key && (continuous || now - last.at < MERGE_MS)) {
      // Keep the first "before" of each photo and the latest "after".
      const byPath = new Map(last.changes.map((c) => [c.path, c]));
      for (const c of changes) {
        const prev = byPath.get(c.path);
        // Steps merge only with the same label, so both changes are of one kind.
        byPath.set(c.path, prev ? ({ ...prev, after: c.after } as Change) : c);
      }
      last.changes = [...byPath.values()];
      last.at = now;
      return;
    }
    this.past.push({ label, changes, key, at: now });
    if (this.past.length > LIMIT) this.past.shift();
  }

  recordTransient(label: string, transient: NonNullable<Step['transient']>) {
    this.future = [];
    this.past.push({ label, changes: [], key: transient.scope, at: -Infinity, transient });
    if (this.past.length > LIMIT) this.past.shift();
  }

  discardTransient(scope: string) {
    const count = this.past.length + this.future.length;
    this.past = this.past.filter(s => s.transient?.scope !== scope);
    this.future = this.future.filter(s => s.transient?.scope !== scope);
    return count !== this.past.length + this.future.length;
  }

  /** The step to undo; apply each change's `before`. */
  undo(): Step | null {
    const s = this.past.pop();
    if (s) this.future.push(s);
    return s ?? null;
  }

  /** The step to redo; apply each change's `after`. */
  redo(): Step | null {
    const s = this.future.pop();
    // A redone step never merges with the next edit.
    if (s) this.past.push({ ...s, at: -Infinity });
    return s ?? null;
  }

  clear() {
    this.past = [];
    this.future = [];
  }
}

const FIELD_LABELS: Partial<Record<keyof Recipe, string>> = {
  lookEnabled: 'Look',
  lookBlend: 'LUT blend',
  stock: 'Film look',
  toneCharacter: 'Tone character',
  push: 'Development',
  filmOutput: 'Print or scan',
  scanAuto: 'Auto levels',
  scanHypertone: 'Hypertone',
  scanner: 'Scanner finish',
  scannerFromLook: 'Scanner finish source',
  curve: 'Tone curve',
  wb: 'White balance',
  crop: 'Crop',
  masks: 'Masks',
  color: 'Colour',
  grading: 'Colour Grading',
  lens: 'Lens correction',
  captureSharpening: 'Capture sharpening',
  sharpen: 'Sharpening',
  sharpenRadius: 'Sharpening radius',
  sharpenMasking: 'Sharpening masking',
  grain: 'Grain amount',
  grainIso: 'Grain speed',
  grainSeed: 'Grain reshuffle',
  grainMidtones: 'Grain mid-tones',
  grainSoftness: 'Grain softness',
  grainType: 'Grain type',
  glowFilter: 'Glow filter',
};

/** A short name for a change to one recipe, for the undo and redo buttons. */
export function describe(before: Recipe | null, after: Recipe | null): string {
  if (!before && after) {
    // Name the first change against the new-photo default.
    const keys = keysChanged(defaultRecipe(), after);
    return keys.length === 0 || keys.includes('stock') ? STOCK[after.stock].name : describe(defaultRecipe(), after);
  }
  if (before && !after) return 'Reset photo';
  if (!before || !after) return 'Edit';
  const keys = keysChanged(before, after).filter(k => k !== 'toneVersions');
  if (keys.length === 0) return 'Edit';
  if (keys.includes('stock')) return STOCK[after.stock].name;
  if (keys.length > 1) return 'Several settings';
  const k = keys[0];
  return FIELD_LABELS[k] ?? SLIDER[k as SliderKey]?.label ?? 'Edit';
}
