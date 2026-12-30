// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../backend/api';
import { FULL } from '../film/crop';
import { defaultRecipe } from '../film/recipe';
import { setCropDraft, startCrop, useApp, type Photo } from '../library/store';
import { InfoOverlay } from './InfoOverlay';
import { INTERFACE_DEFAULTS, usePrefs } from './prefs';

const photo: Photo = { path: '/p/a.orf', name: 'a.orf', rel: 'a.orf', size: 1, modified: 1,
  recipe: null, seed: 1, white: null, rating: 0, label: null, flag: null, raw: true, pair: null };
const base = useApp.getState();
let host: HTMLDivElement, root: Root;
const show = (p: Photo) => act(async () => root.render(createElement(InfoOverlay, { photo: p })));
const lines = () => [...host.querySelectorAll('.info-overlay > *')].map(e => e.textContent);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'photoExposure').mockImplementation(async () => ({ iso: null, shutter: null, aperture: null, focalLength: null, width: 5184, height: 3888, taken: null }));
  useApp.setState(base, true);
  usePrefs.setState({ ...INTERFACE_DEFAULTS, infoOverlay: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('is off, and reads nothing, until it is asked for', async () => {
  usePrefs.setState(INTERFACE_DEFAULTS);
  await show(photo);
  expect(host.innerHTML).toBe('');
  expect(api.photoExposure).not.toHaveBeenCalled();
});

it("shows the size read from the file where the photo isn't decoded, and the crop's", async () => {
  await show(photo);
  expect(lines()).toEqual(['a.orf', '5184 × 3888 · 20.2 MP']);
  await show({ ...photo, recipe: { ...defaultRecipe(), crop: { ...FULL, w: 0.5, h: 0.5 } } });
  expect(lines()).toEqual(['a.orf', '5184 × 3888 · 20.2 MP', 'Crop 4:3 · 2592 × 1944 · 5.0 MP']);
});

it('follows the crop frame while it is dragged', async () => {
  useApp.setState({ photos: [photo], active: 0, view: 'develop', developSize: { path: photo.path, W: 5184, H: 3888 } });
  await show(photo);
  await act(async () => { startCrop(); setCropDraft(c => ({ ...c, w: 0.5 })); });
  expect(lines()[2]).toBe('Crop 3:2 · 2592 × 3888 · 10.1 MP');
});
