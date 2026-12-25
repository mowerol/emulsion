import { decodeOf } from '../film/noisereduction';
// SPDX-License-Identifier: GPL-3.0-or-later
// Thumbnails. Originals come from the Rust cache; developed versions are
// rendered on the GPU from those originals, only for frames that are on screen.

import { useEffect, useSyncExternalStore } from 'react';
import { captureInfo, loadImage, logToTerminal, thumbnail } from '../backend/api';
import { recipeKey, type Recipe } from '../film/recipe';
import { framePixels, resolveFrame, cameraFrame, isFull, rectFromTuple, type CameraFrame } from '../film/crop';
import type { Xy } from '../engine/whitebalance';
import { InputMode, type HalfImage } from '../engine/engine';
import { ImageLoadCache } from './imagecache';
import { cachedRemovals, MissingRemovePatch } from './removal';
import { stillEngine, type StillClient, type StillSource } from './stillclient';

const THUMB_EDGE = 512;
const DEVELOPED_EDGE = 384;
/** How long edits must pause before an edited frame's thumbnail is redeveloped. */
const SETTLE_MS = 400;
const FETCH_CONCURRENCY = 4;
const IMAGE_CACHE_BYTES = 512 * 1024 * 1024;
/** The most bytes of camera and of developed thumbnails kept for frames off screen, least recently
 * shown let go first (a camera thumbnail is about 50 KB). Kept without a bound, every thumbnail
 * scrolled past stayed for the session: about 1 GB over a 22,000-photo folder (issue #3). */
export const ORIGINALS_BYTES = 96 * 2 ** 20;
export const DEVELOPED_BYTES = 64 * 2 ** 20;

// Decoded half-float images are expensive to produce, especially for RAWs.
// Keep a bounded session cache so revisiting a photo does not decode it again.
const decodedImages = new ImageLoadCache<HalfImage>(IMAGE_CACHE_BYTES, (img) => img.data.byteLength + (img.denoised?.byteLength ?? 0));

/** `decode` is `decodeOf`'s string: the AI model and hot pixel repair, null for a plain decode. */
export function loadCachedImage(path: string, maxEdge: number, decode: string | null = null): Promise<HalfImage> {
  return decodedImages.get(`${path}\0noise:${decode ?? ''}`, maxEdge, () => loadImage(path, maxEdge, decode));
}

/** Prepare only a bounded ordinary decode, never speculative noise-reduction work (`decode` is at
 * most hot pixel repair, which costs little). The decoded payload shares the existing 512 MiB
 * cache and foreground requests. */
export function prepareFullImage(path: string, width: number, height: number, maxEdge: number, ready?: (img: HalfImage) => void, decode: string | null = null): () => void {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  if (Math.round(width * scale) * Math.round(height * scale) * 8 > IMAGE_CACHE_BYTES / 2) return () => {};
  return decodedImages.prepare(`${path}\0noise:${decode ?? ''}`, maxEdge, () => loadImage(path, maxEdge, decode), ready);
}

interface Original { blob: Blob; url: string }
interface Developed { key: string; url: string; path: string; bytes: number }
interface ThumbJob { path: string; recipe: Recipe | null; seed: number; white: Xy | null; raw: boolean; sourceVersion?: string; framing?: CameraFrame | null }
const hasRemove = (recipe: Recipe | null) => !!recipe?.retouch.some(s => s.tool === 'remove' && s.opacity > 0);

/** A thumbnail fetch dropped from the queue because its frame left the screen before it started. */
class ThumbCancelled extends Error {}

export class ThumbStore {
  private originals = new Map<string, Original>();
  private inflight = new Map<string, Promise<Original>>();
  /** Fetches waiting for a slot, by path; the newest is served first. */
  private waiting = new Map<string, { go: () => void; cancel: () => void }>();
  /** How many frames on screen want each path; a fetch nobody wants any more leaves the queue. */
  private wants = new Map<string, number>();
  private running = 0;
  private developed = new Map<string, Developed>();
  private originalBytes = 0;
  private developedBytes = 0;
  private wanted = new Map<string, ThumbJob>();
  private waitingRemovals = new Map<string, ThumbJob>();
  private latest = new Map<string, ThumbJob>();
  private removalEpoch = new Map<string, number>();
  private developing = false;
  private pauses = 0;
  private failed = new Set<string>();
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = () => this.version;
  private emit() {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }

  /**
   * Wait for a fetch slot. Served newest first, and a path no frame on screen wants any more is
   * dropped: scrolling through a large folder of slow RAWs otherwise queued hundreds of fetches
   * (in order, all to be read) ahead of the frames actually on screen, even ones already cached.
   */
  private async slot(path: string) {
    if (this.running < FETCH_CONCURRENCY) {
      this.running++;
      return;
    }
    await new Promise<void>((go, cancel) => this.waiting.set(path, { go, cancel: () => cancel(new ThumbCancelled()) }));
    this.running++;
  }
  private release() {
    this.running--;
    const last = [...this.waiting.keys()].pop();
    if (last === undefined) return;
    const next = this.waiting.get(last)!;
    this.waiting.delete(last);
    next.go();
  }
  /** Move a waiting fetch to the front of the queue (it is on screen again). */
  private bump(path: string) {
    const w = this.waiting.get(path);
    if (!w) return;
    this.waiting.delete(path);
    this.waiting.set(path, w);
  }

  /** A frame showing `path` came on screen (paired with `unwant`). */
  watch(path: string) {
    this.wants.set(path, (this.wants.get(path) ?? 0) + 1);
    // Shown again: the last to be let go.
    const o = this.originals.get(path);
    if (o) { this.originals.delete(path); this.originals.set(path, o); }
    // Collected first: a Map's iterator reaches an entry moved to its end again, so moving it while
    // iterating never finished (the page froze on any photo with a developed thumbnail).
    const shown = [...this.developed].filter(([, d]) => d.path === path);
    for (const [id, d] of shown) { this.developed.delete(id); this.developed.set(id, d); }
  }

  /** Let go of the least recently shown thumbnails beyond the budgets, except those a frame on screen or a fetch still needs. */
  private trim() {
    for (const [path, o] of this.originals) {
      if (this.originalBytes <= ORIGINALS_BYTES) break;
      if (this.wants.has(path) || this.pinned.has(path) || this.inflight.has(path)) continue;
      URL.revokeObjectURL(o.url);
      this.originals.delete(path);
      this.originalBytes -= o.blob.size;
    }
    for (const [id, d] of this.developed) {
      if (this.developedBytes <= DEVELOPED_BYTES) break;
      if (this.wants.has(d.path)) continue;
      URL.revokeObjectURL(d.url);
      this.developed.delete(id);
      this.developedBytes -= d.bytes;
    }
  }

  /** A frame that wanted `path` left the screen. */
  unwant(path: string, id = path) {
    const n = (this.wants.get(path) ?? 1) - 1;
    if (n > 0) { this.wants.set(path, n); return; }
    this.wants.delete(path);
    if (!this.pinned.has(path)) {
      this.waiting.get(path)?.cancel();
      this.waiting.delete(path);
    }
    // An edited frame not yet developed waits until it is on screen again.
    if (!this.settling.has(id)) this.wanted.delete(id);
  }

  /** Paths fetched for something other than a frame on screen (Develop, tile renders): never dropped. */
  private pinned = new Set<string>();

  /** The camera/cached thumbnail of `path`. `onScreen` fetches (frames) leave the queue with their frame. */
  original(path: string, onScreen = false): Promise<Original> {
    const hit = this.originals.get(path);
    if (hit) {
      this.originals.delete(path);
      this.originals.set(path, hit);
      return Promise.resolve(hit);
    }
    if (!onScreen) this.pinned.add(path);
    let p = this.inflight.get(path);
    if (!p) {
      p = (async () => {
        try { await this.slot(path); } catch (err) { this.inflight.delete(path); this.pinned.delete(path); throw err; }
        try {
          const blob = await thumbnail(path, THUMB_EDGE);
          const o = { blob, url: URL.createObjectURL(blob) };
          this.originals.set(path, o);
          this.originalBytes += blob.size;
          this.trim();
          this.emit();
          void this.pump();
          return o;
        } catch (err) {
          if (!(err instanceof ThumbCancelled)) this.failed.add(path);
          this.emit();
          throw err;
        } finally {
          this.inflight.delete(path);
          this.pinned.delete(path);
          this.release();
        }
      })();
      this.inflight.set(path, p);
    }
    return p;
  }

  /** Pending redevelopments of thumbnails that are being edited, by path. */
  private settling = new Map<string, ReturnType<typeof setTimeout>>();
  /** Frames last asked for unedited: their first edit is a drag starting, so it settles too. */
  private unedited = new Set<string>();

  /** Give the selected photo's first decode the drive before starting more edited
   * thumbnails. Embedded JPEG fetches continue. Releases may overlap on navigation. */
  pauseDevelopment(): () => void {
    this.pauses++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pauses--;
      if (!this.pauses) void this.pump();
    };
  }

  /**
   * Ask for the thumbnails of a frame that is on screen. A frame that already
   * has a developed thumbnail is redeveloped once its edits pause, not on every
   * step of a slider drag, where it would compete with the main render. So is a
   * frame that was shown unedited (its first edit); one opened already edited is
   * developed at once.
   */
  want(path: string, recipe: Recipe | null, seed: number, white: Xy | null, raw = false, id = path, sourceVersion?: string, framing?: CameraFrame | null) {
    if (!this.originals.has(path) && !this.failed.has(path)) {
      this.bump(path);
      this.original(path, true).catch(() => {});
    }
    const cropped = framing && !isFull(cameraFrame(rectFromTuple(framing.rect)));
    if (!recipe && !cropped) this.unedited.add(id);
    if ((recipe || cropped) && this.developed.get(id)?.key !== thumbKey(recipe, white, sourceVersion, framing)) {
      this.waitingRemovals.delete(id);
      const job = { path, recipe, seed, white, raw, sourceVersion, framing };
      this.latest.set(id, job);
      this.wanted.set(id, job);
      if (!this.developed.has(id) && !this.unedited.has(id)) {
        this.pump();
        return;
      }
      clearTimeout(this.settling.get(id));
      this.settling.set(
        id,
        setTimeout(() => {
          this.settling.delete(id);
          this.pump();
        }, SETTLE_MS),
      );
    }
  }

  private async pump() {
    if (this.developing) return;
    this.developing = true;
    try {
      while (this.wanted.size && !this.pauses) {
        // A slow embedded-preview read must not hold up other ready frames,
        // including Remove thumbnails still showing their camera originals.
        // original() resumes the queue when the missing bytes arrive.
        const next = [...this.wanted.entries()].find(([id, job]) => !this.settling.has(id) && this.originals.has(job.path));
        if (!next) break;
        const [id, job] = next;
        const path = job.path;
        this.wanted.delete(id);
        const key = thumbKey(job.recipe, job.white, job.sourceVersion, job.framing);
        if (this.developed.get(id)?.key === key) continue;
        const epoch = this.removalEpoch.get(path) ?? 0;
        try {
          const orig = await this.original(path, true);
          const out = await developBlob(orig.blob, job.recipe, job.seed, DEVELOPED_EDGE, job.white, path, job.raw, job.sourceVersion, job.framing);
          if (this.latest.get(id) !== job) continue;
          const prev = this.developed.get(id);
          if (prev) { URL.revokeObjectURL(prev.url); this.developed.delete(id); this.developedBytes -= prev.bytes; }
          this.developed.set(id, { key, url: URL.createObjectURL(out), path, bytes: out.size });
          this.developedBytes += out.size;
          this.trim();
          this.emit();
        } catch (error) {
          if (error instanceof MissingRemovePatch && this.latest.get(id) === job) {
            // Completion may arrive while a cache miss is still in flight.
            if ((this.removalEpoch.get(path) ?? 0) !== epoch) this.wanted.set(id, job);
            else this.waitingRemovals.set(id, job);
          }
        }
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      this.developing = false;
    }
  }

  url(path: string, recipe: Recipe | null, id = path, white: Xy | null = null, sourceVersion?: string, framing?: CameraFrame | null): string | undefined {
    if (recipe || framing && !isFull(cameraFrame(rectFromTuple(framing.rect)))) {
      const d = this.developed.get(id);
      if (d && (!hasRemove(recipe) || d.key === thumbKey(recipe, white, sourceVersion, framing))) return d.url;
    }
    // Reuse the camera preview while edits or saved Remove patches are unavailable.
    return this.originals.get(path)?.url;
  }

  /** A completed foreground removal can unblock library/filmstrip thumbnails. */
  removalsReady(path: string) {
    this.removalEpoch.set(path, (this.removalEpoch.get(path) ?? 0) + 1);
    for (const [id, job] of this.waitingRemovals) if (job.path === path) {
      this.waitingRemovals.delete(id);
      this.wanted.set(id, job);
    }
    void this.pump();
  }

  hasFailed(path: string) {
    return this.failed.has(path);
  }

  /** What the store holds, for memory reports. */
  stats() {
    return { originals: this.originals.size, originalBytes: this.originalBytes, developed: this.developed.size, developedBytes: this.developedBytes, decodedBytes: decodedImages.bytes, rawPreviews: rawPreviews.size };
  }

  clear() {
    for (const o of this.originals.values()) URL.revokeObjectURL(o.url);
    for (const d of this.developed.values()) URL.revokeObjectURL(d.url);
    this.originals.clear();
    this.originalBytes = 0;
    this.developedBytes = 0;
    rawPreviews.clear();
    decodedImages.clear();
    this.developed.clear();
    this.wanted.clear();
    this.waitingRemovals.clear();
    this.latest.clear();
    this.removalEpoch.clear();
    for (const t of this.settling.values()) clearTimeout(t);
    this.settling.clear();
    this.unedited.clear();
    this.failed.clear();
    this.emit();
  }
}

export const thumbs = new ThumbStore();

/**
 * Read a RAW source's capture sharpening data from Rust and attach it, unless
 * it has it already or is not a RAW. Resolves to whether the source has it.
 */
/** Anything that can take capture data for a source: the offscreen engine, or the develop view's client. */
type CaptureTaker<S> = { attachCapture(src: S, radius: number, toCam: number[], mask: Uint8Array): void };
const captureRequests = new WeakMap<object, Promise<boolean>>();
export function ensureCapture<S extends { capture?: unknown; mode: InputMode; w: number; h: number }>(eng: CaptureTaker<S>, src: S, path: string): Promise<boolean> {
  if (src.capture) return Promise.resolve(true);
  if (src.mode !== InputMode.SceneLinear) return Promise.resolve(false);
  const pending = captureRequests.get(src);
  if (pending) return pending;
  const request = (async () => {
    try {
      const info = await captureInfo(path, src.w, src.h);
      eng.attachCapture(src, info.radius, info.toCam, info.mask);
      return true;
    } catch (err) {
      logToTerminal('warn', `Capture sharpening unavailable for ${path}: ${String(err)}`);
      return false;
    }
  })().finally(() => captureRequests.delete(src));
  captureRequests.set(src, request);
  return request;
}

/** A developed thumbnail depends on the photo's white point only when the recipe changes white balance. */
export const thumbKey = (recipe: Recipe | null, white: Xy | null, sourceVersion?: string, framing?: CameraFrame | null) => (sourceVersion ?? '') + JSON.stringify(framing ?? null) + recipeKey(recipe) + (recipe?.wb && white ? `|${white[0]},${white[1]}` : '');

/** Decode a thumbnail blob into a still-render source; `white` is the photo's as-shot white point. */
export async function sourceFromBlob(eng: StillClient, blob: Blob, white: Xy | null = null, origin?: string, framing?: CameraFrame | null) {
  const src = await eng.uploadBlob(blob, white, origin, framing);
  return { src, w: src.w, h: src.h };
}

async function developBlob(blob: Blob, recipe: Recipe | null, seed: number, edge: number, white: Xy | null, path: string, raw: boolean, sourceVersion?: string, framing?: CameraFrame | null): Promise<Blob> {
  const eng = stillEngine();
  if (!eng) throw new Error('No GPU');
  const { src, w: sw, h: sh } = !recipe && framing
    ? await sourceFromBlob(eng, blob, white, path, framing)
    : await sourceForPreview(eng, path, blob, white, raw, recipe);
  try {
    const [w, h] = framePixels(resolveFrame(recipe, src.frame), sw, sh);
    const s = Math.min(1, edge / Math.max(w, h));
    const removal = hasRemove(recipe) ? await cachedRemovals(src, recipe!, sourceVersion) : null;
    // Developed and encoded in the still-render worker: none of it on this thread.
    return await eng.jpeg(src, recipe, Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)), seed, 0.88, removal);
  } finally {
    eng.release(src);
  }
}

/** The best thumbnail URL for a frame; requests it while `visible`. */
export function useThumb(path: string, recipe: Recipe | null, seed: number, visible: boolean, white: Xy | null, raw = false, id = path, sourceVersion?: string, framing?: CameraFrame | null) {
  useSyncExternalStore(thumbs.subscribe, thumbs.snapshot);
  useEffect(() => {
    if (!visible) return;
    thumbs.watch(path);
    return () => thumbs.unwant(path, id);
  }, [path, visible, id]);
  useEffect(() => {
    if (visible) thumbs.want(path, recipe, seed, white, raw, id, sourceVersion, framing);
  }, [path, recipe, seed, visible, white, raw, id, sourceVersion, framing]);
  return { url: thumbs.url(path, recipe, id, white, sourceVersion, framing), failed: thumbs.hasFailed(path) };
}


// Camera JPEG previews already contain lens corrections. Edited RAW thumbnails and stock
// tiles must instead use the actual RAW so toggles/strengths agree with Develop and export.
// Ordinary photos are decoded too rather than drawn from the cached thumbnail, which carries
// no record of the photo's size: radius-based stages (sharpening, texture, clarity, dehaze,
// grain) are sized in the photo's pixels and were applied as if it were 512 px wide.
const rawPreviews = new Map<string, HalfImage>();
export async function sourceForPreview(eng: StillClient, path: string, blob: Blob, white: Xy | null, raw: boolean, recipe: Recipe | null = null): Promise<{ src: StillSource; w: number; h: number }> {
  const noise = raw ? decodeOf(recipe) : null;
  const cacheKey = `${path}|${noise ?? ''}`;
  let img = rawPreviews.get(cacheKey);
  if (!img) {
    try {
      img = await loadCachedImage(path, THUMB_EDGE, noise);
    } catch {
      // A file the decoder can't read (a JPEG XL DNG) is edited through its embedded preview, as in Develop.
      return sourceFromBlob(eng, blob, white, path);
    }
    rawPreviews.set(cacheKey, img);
    while (rawPreviews.size > 2) rawPreviews.delete(rawPreviews.keys().next().value!);
  }
  return { src: eng.upload(img, path), w: img.width, h: img.height };
}
