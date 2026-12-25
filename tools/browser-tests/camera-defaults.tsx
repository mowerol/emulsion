// SPDX-License-Identifier: GPL-3.0-or-later
// Settings › RAW defaults, over stand-in photos and presets: adds a camera, gives it a preset, and
// checks what its unedited RAWs develop with. Writes PASS or the failure into the page's title.
import { createRoot } from 'react-dom/client';
import { SettingsDialog } from '../../src/ui/SettingsDialog';
import { PresetControls } from '../../src/ui/PresetControls';
import { openSettings } from '../../src/ui/menubridge';
import { useApp, type Photo } from '../../src/library/store';
import { useCameraDefaults } from '../../src/library/cameradefaults';
import { photoCamera } from '../../src/library/cameras';
import { savePreset } from '../../src/library/presets';
import { defaultRecipe, uneditedRecipe } from '../../src/film/recipe';
import '../../src/styles.css';

const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get('theme') ?? 'dark';
localStorage.removeItem('emulsion.cameraDefaults');
const photo = (name: string, camera: string, raw = true): Photo => ({ name, path: `/photos/${name}`, rel: name, recipe: null, size: 1, modified: 0, seed: 1, white: null, rating: 0, label: null, flag: null, raw, pair: null, capture: { camera, date: null, lens: null, simulation: null, read: 3 } });
const om3 = photo('a.orf', 'OM Digital Solutions OM-3');
const photos = [om3, photo('b.raf', 'Fujifilm X-T30 II'), photo('c.nef', 'Nikon Z 6'), photo('d.jpg', 'Canon EOS R6', false)];
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => null } });
if (!query.has('empty')) for (const [n, name] of ['Clean and neutral', 'Punchy'].entries())
  await savePreset({ version: 1, id: `00000000-0000-4000-8000-00000000000${n}`, name, groups: ['Tone'], recipe: { ...defaultRecipe(), contrast: 20 * n } });
useApp.setState({ photos, active: 0, selected: new Set([om3.path]) });
if (query.has('many')) {
  // Long names and a long list, to see the rows at their worst.
  await savePreset({ version: 1, id: '00000000-0000-4000-8000-000000000009', name: 'Evening portraits, soft shoulder and lifted blacks', groups: ['Tone'], collection: 'Weddings', recipe: defaultRecipe() });
  photos.push(...['Panasonic DC-S5M2X', 'Hasselblad X2D 100C', 'Leica Camera AG LEICA M11 Monochrom'].map((c, i) => photo(`m${i}.dng`, c)));
  useCameraDefaults.setState({ all: '00000000-0000-4000-8000-000000000000', cameras: photos.filter(p => p.raw && p !== om3).map(p => ({ ...photoCamera(p)!, preset: p.path.includes('m1') ? null : '00000000-0000-4000-8000-000000000009' })) });
}
// ?panel: the Presets tab instead, with a preset that is this camera's default and its menu open (or ?panel=delete).
createRoot(document.getElementById('root')!).render(query.has('panel') ? <div className="panel" style={{ width: 320, height: '100vh' }}><PresetControls /></div> : <SettingsDialog />);

const tick = () => new Promise<void>(r => setTimeout(r, 50));
const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };
const select = (label: string) => { const el = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`); if (!el) throw Error(`Missing: ${label}`); return el; };
const choose = async (label: string, text: string) => {
  const el = select(label), option = [...el.options].find(o => o.text === text);
  if (!option) throw Error(`${label} has no ${text}`);
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, option.value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await tick();
};
try {
  await tick();
  if (query.has('panel')) {
    const click = async (find: () => HTMLElement | null | undefined, what: string) => { const el = find(); if (!el) throw Error(`Missing: ${what}`); el.click(); await tick(); };
    const manage = () => click(() => document.querySelector<HTMLElement>('[aria-label="Manage Punchy"]'), 'the preset menu');
    const item = () => document.querySelector<HTMLElement>('[role=menuitemcheckbox]');
    await manage();
    check(item()?.getAttribute('aria-checked') === 'false', 'Ticked before it is the default');
    await click(item, 'Default for');
    check(uneditedRecipe(om3).contrast === 20, 'The menu did not set the default');
    await manage();
    check(item()?.getAttribute('aria-checked') === 'true', 'Not ticked as the default');
    if (query.get('panel') === 'delete') await click(() => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(e => e.textContent === 'Delete…'), 'Delete');
    throw Error('shown for a screenshot');
  }
  openSettings();
  await tick();
  const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=tab]')].find(t => t.textContent === name)!;
  tab(query.get('tab') ?? 'RAW defaults').click();
  await tick();
  if (query.has('tab') || query.has('empty')) throw Error('shown for a screenshot');
  check(![...select('Add a camera').options].some(o => o.text.includes('Canon')), 'A camera with only JPEGs is offered');
  await choose('Add a camera', 'OM System OM-3');
  check(uneditedRecipe(om3).contrast === 0, 'Adding a camera changed its photos');
  await choose('Default for OM System OM-3', 'Punchy');
  check(uneditedRecipe(om3).contrast === 20, 'The preset was not used');
  check(uneditedRecipe(photos[1]).contrast === 0, 'Another camera changed');
  check(![...select('Add a camera').options].some(o => o.text.includes('OM-3')), 'A listed camera is offered again');
  check(document.activeElement === select('Default for OM System OM-3'), 'Focus did not move to the new camera');
  if (!query.has('keep')) {
    document.querySelector<HTMLButtonElement>('[aria-label="Remove OM System OM-3"]')!.click();
    await tick();
    check(uneditedRecipe(om3).contrast === 0, 'Removing the camera kept its preset');
    check(document.activeElement === select('Add a camera'), 'Focus was lost after removing a camera');
    tab('RAW defaults').focus();
    for (const [key, name] of [['ArrowRight', 'Catalog & backups'], ['ArrowRight', 'General'], ['End', 'Catalog & backups'], ['ArrowLeft', 'RAW defaults']]) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await tick();
      check(document.activeElement === tab(name) && tab(name).getAttribute('aria-selected') === 'true', `${key} did not reach ${name}`);
    }
  }
  const row = document.querySelector('.settings-dialog')!;
  check(row.scrollWidth <= row.clientWidth, 'The dialog overflows');
  document.title = 'PASS';
} catch (e) { document.title = String(e).includes('for a screenshot') ? 'SHOWN' : `FAIL ${String(e)}`; }
