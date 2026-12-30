// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from 'vitest';
import { FULL, setAspect, turn } from '../film/crop';
import { megapixels, photoSizes, takenLabel } from './photosize';

it('writes megapixels to one decimal, and two for a small crop', () => {
  expect(megapixels(5184, 3888)).toBe('20.2 MP');
  expect(megapixels(6000, 4000)).toBe('24.0 MP');
  expect(megapixels(1000, 800)).toBe('0.80 MP');
});

it('gives only the photo size when nothing is cropped', () => {
  expect(photoSizes(null, null, 5184, 3888)).toEqual({ photo: { w: 5184, h: 3888, mp: '20.2 MP' }, frame: null });
  expect(photoSizes(FULL, null, 5184, 3888).frame).toBeNull();
});

it('gives what a crop leaves, with its ratio', () => {
  expect(photoSizes(setAspect(FULL, '1:1', 5184, 3888), null, 5184, 3888).frame)
    .toEqual({ w: 3888, h: 3888, mp: '15.1 MP', ratio: '1:1', asShot: false });
  expect(photoSizes({ ...FULL, w: 0.5, h: 0.5 }, null, 6000, 4000).frame).toMatchObject({ w: 3000, h: 2000, mp: '6.0 MP', ratio: '3:2' });
});

it('turns the photo with its crop, without calling a turn a crop', () => {
  expect(photoSizes(turn(FULL, 1), null, 5184, 3888)).toEqual({ photo: { w: 3888, h: 5184, mp: '20.2 MP' }, frame: null });
});

it("names the camera's own framing, until the photo is cropped or set to the full sensor", () => {
  const camera = { x: 0, y: 0.078125, w: 1, h: 0.84375 };
  expect(photoSizes(null, camera, 6000, 4000).frame).toMatchObject({ w: 6000, h: 3375, ratio: '16:9', asShot: true });
  expect(photoSizes({ ...FULL, w: 0.5, h: 0.5 }, camera, 6000, 4000).frame).toMatchObject({ asShot: false });
  expect(photoSizes(FULL, camera, 6000, 4000).frame).toBeNull();
});

it("takes the camera's size for a photo it framed all but a thin border of", () => {
  const camera = { x: 0.00096, y: 0.00168, w: 0.99904, h: 0.9976 }; // X-T30 II
  expect(photoSizes(null, camera, 6246, 4170)).toEqual({ photo: { w: 6240, h: 4160, mp: '26.0 MP' }, frame: null });
  expect(photoSizes(turn({ ...FULL, ...camera }, 1), camera, 6246, 4170)).toEqual({ photo: { w: 4160, h: 6240, mp: '26.0 MP' }, frame: null });
  expect(photoSizes(FULL, camera, 6246, 4170)).toEqual({ photo: { w: 6246, h: 4170, mp: '26.0 MP' }, frame: null });
  expect(photoSizes({ ...FULL, w: 0.5, h: 0.5 }, camera, 6246, 4170)).toMatchObject({ photo: { w: 6240, h: 4160 }, frame: { w: 3123, h: 2085, asShot: false } });
});

it('writes the capture time as the camera had it, and nothing for a missing or broken one', () => {
  expect(takenLabel('2004-01-01T13:05:09', 'en-GB')).toBe('1 Jan 2004, 13:05:09');
  expect(takenLabel(null)).toBeNull();
  expect(takenLabel('2004-01-01Tnoon')).toBeNull();
});
