// SPDX-License-Identifier: GPL-3.0-or-later
// A photo's size in words: pixels, megapixels and what its crop leaves (ui/InfoOverlay.tsx).
import { cameraFrame, framePixels, orientedSize, ratioLabel, sameFrame, type Crop, type Rect } from '../film/crop';

export interface PixelSize { w: number; h: number; mp: string }

/** Millions of pixels to one decimal, always shown so the text keeps its width while a crop is dragged. */
export const megapixels = (w: number, h: number) => {
  const mp = (w * h) / 1e6;
  return `${mp.toFixed(mp < 0.95 ? 2 : 1)} MP`;
};
const pixelSize = ([w, h]: [number, number]): PixelSize => ({ w, h, mp: megapixels(w, h) });

/**
 * The size of a W × H photo (turned as its crop turns it), and of the frame left by `crop`, or by
 * the camera's own framing when there is no crop. `frame` is null when all of the photo shows.
 * A camera that frames all but a thin border of what is decoded (a Fujifilm RAW: 6240 × 4160 of
 * 6246 × 4170) has framed the whole photo, so the photo's size is then the camera's.
 */
export function photoSizes(crop: Crop | null, camera: Rect | null, W: number, H: number):
  { photo: PixelSize; frame: (PixelSize & { ratio: string; asShot: boolean }) | null } {
  const asShot = cameraFrame(camera), shown = crop ?? asShot;
  const border = !!camera && camera.w * camera.h > 0.98;
  const [w, h] = framePixels(shown, W, H);
  const [pw, ph] = orientedSize(shown, ...(border ? framePixels(asShot, W, H) : [W, H] as [number, number]));
  if (w >= pw && h >= ph) return { photo: pixelSize([w, h]), frame: null };
  return {
    photo: pixelSize([pw, ph]),
    frame: { ...pixelSize([w, h]), ratio: ratioLabel(w / h), asShot: !!camera && sameFrame(shown, asShot) },
  };
}

/** A capture time (YYYY-MM-DDTHH:MM:SS, local to the photo) as this computer writes dates, or null. */
export function takenLabel(taken: string | null | undefined, locale?: string): string | null {
  const date = taken ? new Date(taken) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'medium' }) : null;
}
