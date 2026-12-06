// SPDX-License-Identifier: GPL-3.0-or-later
// The LUT store keeps the most recently used LUTs up to a byte budget (issue #3: every look tried
// stayed parsed in the page and in each engine worker), and the workers' copies follow it.
import { afterEach, describe, expect, it } from 'vitest';
import { forgetLut, loadedLuts, lutFor, lutStats, provideLut, setLutBudget, type LoadedLut } from './lutstore';
import { AssetSync } from './assetsync';

let ids = 1000;
/** A LUT whose table is `kib` KiB. */
const lut = (kib: number): LoadedLut => ({ level: 2, data: new Float32Array(kib * 256), id: ++ids, eightBit: false });
const held = () => new Set(loadedLuts().map(([f]) => f));

afterEach(() => setLutBudget());

describe('LUT store budget', () => {
  it('lets the least recently used go beyond the budget, never the one just added', () => {
    setLutBudget(3 * 1024);
    provideLut('t1/a', lut(1));
    provideLut('t1/b', lut(1));
    provideLut('t1/c', lut(1));
    provideLut('t1/d', lut(1));
    expect([...held()].filter(f => f.startsWith('t1/'))).toEqual(['t1/b', 't1/c', 't1/d']);
    expect(lutStats().bytes).toBeLessThanOrEqual(3 * 1024);
    // One larger than the whole budget is still kept, alone.
    provideLut('t1/huge', lut(8));
    expect([...held()]).toEqual(['t1/huge']);
  });

  it('counts a use as recent', () => {
    setLutBudget(2 * 1024);
    provideLut('t2/a', lut(1));
    provideLut('t2/b', lut(1));
    expect(lutFor('t2/a')).not.toBeNull();
    provideLut('t2/c', lut(1));
    expect(held()).toEqual(new Set(['t2/a', 't2/c']));
  });

  it("forgets a worker's copy only if it is the one let go", () => {
    const first = lut(1), second = lut(1);
    provideLut('t3/a', first);
    provideLut('t3/a', second);
    forgetLut('t3/a', first.id);
    expect(lutFor('t3/a')).toBe(second);
    forgetLut('t3/a', second.id);
    expect(held().has('t3/a')).toBe(false);
  });
});

describe('AssetSync', () => {
  it('sends new LUTs, then the ones let go, and a LUT loaded again', () => {
    setLutBudget(2 * 1024);
    const sync = new AssetSync();
    sync.take();
    const a = lut(1), b = lut(1);
    provideLut('t4/a', a);
    provideLut('t4/b', b);
    expect(sync.take()?.luts?.map(([f]) => f)).toEqual(['t4/a', 't4/b']);
    expect(sync.take()).toBeNull();
    provideLut('t4/c', lut(1));
    const next = sync.take()!;
    expect(next.luts?.map(([f]) => f)).toEqual(['t4/c']);
    expect(next.drop).toEqual([['t4/a', a.id]]);
    // Loaded again: a new copy (new id) goes across, and the stale drop can't remove it.
    const again = lut(1);
    provideLut('t4/a', again);
    const last = sync.take()!;
    expect(last.luts).toEqual([['t4/a', again]]);
    expect(last.drop).toEqual([['t4/b', b.id]]);
  });
});
