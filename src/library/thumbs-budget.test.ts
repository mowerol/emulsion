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

  it('moves a developed thumbnail shown again to the end, once', () => {
    // A Map's iterator reaches an entry moved to its end again: moving it while iterating looped
    // for ever and froze the page whenever an edited photo came on screen.
    const t = new ThumbStore();
    type Developed = { key: string; url: string; path: string; bytes: number };
    const developed = (t as unknown as { developed: Map<string, Developed> }).developed;
    for (const id of ['a', 'b', 'c']) developed.set(id, { key: id, url: `blob:${id}`, path: id === 'c' ? 'a' : id, bytes: 1 });
    let moves = 0;
    const set = developed.set.bind(developed);
    developed.set = (k, v) => { if (++moves > 10) throw new Error('watch keeps moving the same thumbnail'); return set(k, v); };
    t.watch('a');
    expect([...developed.keys()]).toEqual(['b', 'a', 'c']);
    expect(moves).toBe(2);
  });
});
