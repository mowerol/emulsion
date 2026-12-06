// SPDX-License-Identifier: GPL-3.0-or-later
// What an engine in a worker still lacks of the LUTs and user looks this thread has loaded. The
// worker's copies of the stores never load files themselves (lutstore `mirrorLuts`), so each
// client sends what is new before a render: the develop view's (ui/developclient.ts) and the
// still renders' (library/stillclient.ts).
import { loadedLuts, lutDrops, lutVersion, type LoadedLut } from './lutstore';
import { userLookSnapshot, userLookVersion } from '../film/looks';

/** `drop`: LUTs this thread has let go of (lutstore's budget), by file and id, which the worker lets go of too. */
export interface Assets { luts?: [string, LoadedLut][]; drop?: [string, number][]; looks?: ReturnType<typeof userLookSnapshot> }

export class AssetSync {
  private sentLuts = '';
  private sentLooks = -1;
  /** What the worker holds: each file and the very LUT sent, so one loaded again is sent again. */
  private sent = new Map<string, LoadedLut>();

  /** The LUTs and looks not sent yet and the LUTs let go since, or null when the other side matches. */
  take(): Assets | null {
    let luts: [string, LoadedLut][] | undefined, drop: [string, number][] | undefined;
    const stamp = `${lutVersion()}:${lutDrops()}`;
    if (stamp !== this.sentLuts) {
      this.sentLuts = stamp;
      const loaded = new Map(loadedLuts());
      luts = [...loaded].filter(([f, lut]) => this.sent.get(f) !== lut);
      drop = [...this.sent].filter(([f, lut]) => loaded.get(f) !== lut).map(([f, lut]) => [f, lut.id]);
      for (const [f] of drop) this.sent.delete(f);
      for (const [f, lut] of luts) this.sent.set(f, lut);
    }
    // Looks registered on this thread (a new custom look or imported LUT): the worker's PACK and STOCK lack them.
    let looks: Assets['looks'];
    if (userLookVersion() !== this.sentLooks) {
      this.sentLooks = userLookVersion();
      looks = userLookSnapshot();
    }
    return luts?.length || drop?.length || looks?.length ? { luts, drop, looks } : null;
  }
}
