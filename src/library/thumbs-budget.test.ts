// SPDX-License-Identifier: GPL-3.0-or-later
// Camera thumbnails of frames off screen are let go beyond a budget (issue #3: every thumbnail
// scrolled past stayed for the session), least recently shown first; frames on screen keep theirs.
import { describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ thumbnail: vi.fn() }));
vi.mock('../backend/api', async importOriginal => ({ ...await importOriginal<typeof import('../backend/api')>(), ...api }));
let urls = 0;
const revoked = new Set<string>();
globalThis.URL.createObjectURL = () => `blob:${++urls}`;
globalThis.URL.revokeObjectURL = (u: string) => { revoked.add(u); };
import { ORIGINALS_BYTES, ThumbStore } from './thumbs';

const flush = () => new Promise(r => setTimeout(r, 0));

describe('thumbnail budget', () => {
  it('lets go of the least recently shown off-screen thumbnails beyond the budget', async () => {
    // Each thumbnail a fifth of the budget, so the sixth goes over it.
    api.thumbnail.mockImplementation(async () => new Blob([new Uint8Array(ORIGINALS_BYTES / 5)]));
    const t = new ThumbStore();
    const show = async (p: string) => { t.watch(p); t.want(p, null, 1, null); await flush(); await flush(); };
    for (const p of ['a', 'b', 'c', 'd', 'e']) { await show(p); t.unwant(p); }
    const a = t.url('a', null)!, b = t.url('b', null)!;
    // 'a' shown again: 'b' is now the least recently shown.
    t.watch('a');
    await show('f');
    expect(t.url('b', null)).toBeUndefined();
    expect(revoked.has(b)).toBe(true);
    expect(t.url('a', null)).toBe(a);
    // On screen, nothing is let go even far over the budget.
    for (const p of ['g', 'h', 'i', 'j', 'k', 'l']) await show(p);
    expect(t.url('a', null)).toBe(a);
    for (const p of ['g', 'h', 'i', 'j', 'k', 'l']) expect(t.url(p, null)).toBeDefined();
    expect(t.stats().originals).toBeGreaterThan(5);
  });
});
