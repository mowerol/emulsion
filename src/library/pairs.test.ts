// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { findPairs, foldPairs } from './pairs';
import { NO_META } from './meta';

const photo = (rel: string, over: Partial<{ recipe: unknown; rating: number; label: string | null; flag: 'pick' | 'reject' | null }> = {}) => ({
  path: `/roll/${rel}`,
  rel,
  raw: /\.(raf|orf|cr3|nef|arw|dng)$/i.test(rel),
  recipe: null,
  rating: 0,
  label: null,
  flag: null,
  ...over,
});

describe('RAW+JPEG pairs', () => {
  it('folds a JPEG into the RAW of the same name, keeping order', () => {
    const photos = [photo('A1.JPG'), photo('A1.RAF'), photo('A2.RAF'), photo('B.jpg')];
    const { shown, hidden } = foldPairs(photos);
    expect(shown.map((p) => p.rel)).toEqual(['A1.RAF', 'A2.RAF', 'B.jpg']);
    expect(shown[0].pair).toBe('/roll/A1.JPG');
    expect(shown[1].pair).toBeNull();
    expect(hidden.map((p) => p.rel)).toEqual(['A1.JPG']);
  });

  it('matches names case-insensitively, within a folder only, and .jpeg too', () => {
    const photos = [photo('x/DSC1.orf'), photo('x/dsc1.JPEG'), photo('y/DSC1.jpg')];
    expect([...findPairs(photos).entries()].map(([r, j]) => [r, j.rel])).toEqual([['/roll/x/DSC1.orf', 'x/dsc1.JPEG']]);
  });

  it('never folds away a JPEG with an edit, stars, a tag or a flag', () => {
    for (const over of [{ recipe: {} }, { rating: 2 }, { label: 'red' }, { flag: 'pick' as const }]) {
      const { shown, hidden } = foldPairs([photo('A.RAF'), photo('A.JPG', over)]);
      expect(shown).toHaveLength(2);
      expect(hidden).toHaveLength(0);
      expect(shown[0].pair).toBeNull();
    }
  });

  it('folds a camera JPEG whose only metadata is its capture date, but not one with typed metadata', () => {
    // XMP Toolkit's smart handler reports a camera JPEG's EXIF capture time as IPTC Date Created
    // (an OM-3 folder: all 80 ORF+JPG pairs stayed unfolded).
    const camera = { ...photo('PB072172.JPG'), meta: { ...NO_META, dateCreated: '2026-11-07T11:46:55-05:00' } };
    const folded = foldPairs([photo('PB072172.ORF'), camera]);
    expect(folded.hidden.map((p) => p.rel)).toEqual(['PB072172.JPG']);
    expect(folded.shown[0].pair).toBe('/roll/PB072172.JPG');
    for (const meta of [{ ...camera.meta, title: 'Low tide' }, { ...camera.meta, keywords: ['Beach'] }]) {
      const kept = foldPairs([photo('PB072172.ORF'), { ...camera, meta }]);
      expect(kept.hidden).toHaveLength(0);
    }
  });

  it('leaves JPEGs alone when two RAWs share the name', () => {
    expect(foldPairs([photo('A.RAF'), photo('A.DNG'), photo('A.JPG')]).hidden).toHaveLength(0);
  });

  it('checks virtual-copy ownership in linear work while folding a large folder', () => {
    let copyReads = 0;
    const photos = Array.from({ length: 1000 }, (_, i) => ({
      ...photo(`IMG_${Math.floor(i / 2)}.${i % 2 ? 'JPG' : 'RAF'}`),
      get copyId(): string | undefined { copyReads++; return undefined; },
    }));
    const { shown, hidden } = foldPairs(photos);
    expect(shown).toHaveLength(500);
    expect(hidden).toHaveLength(500);
    expect(copyReads).toBeLessThan(photos.length * 10);
  });

  it('keeps a JPEG with a virtual copy visible while folding unrelated pairs', () => {
    const photos = [photo('A.RAF'), photo('A.JPG'), { ...photo('A.JPG'), copyId: 'copy' }, photo('B.RAF'), photo('B.JPG')];
    const { shown, hidden } = foldPairs(photos);
    expect(shown.map(p => p.rel)).toEqual(['A.RAF', 'A.JPG', 'A.JPG', 'B.RAF']);
    expect(hidden.map(p => p.rel)).toEqual(['B.JPG']);
  });
});
