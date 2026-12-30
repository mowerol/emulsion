// SPDX-License-Identifier: GPL-3.0-or-later
// The photo info overlay (I) in the real Develop and Library loupe; native photo IPC mocked.
// Run with cdp-timing.mjs info-overlay; query state=crop|cropped|loupe, stage=black|dark|grey|white.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import '@fontsource-variable/geist/wght.css';
import { useShortcuts } from '../../src/App';
import { InputMode } from '../../src/engine/params';
import { FULL, setAspect } from '../../src/film/crop';
import { defaultRecipe } from '../../src/film/recipe';
import { NO_FILTER } from '../../src/library/filter';
import { setCropDraft, setLibraryView, setStageColor, startCrop, useApp, type Photo, type StageColorId } from '../../src/library/store';
import { Develop } from '../../src/ui/Develop';
import { Library } from '../../src/ui/Library';
import { setPrefs, usePrefs } from '../../src/ui/prefs';
import { TopBar } from '../../src/ui/TopBar';
import { useTools } from '../../src/ui/tools';
import '../../src/styles.css';

const W = 5220, H = 3912;
const params = new URLSearchParams(location.search), mode = params.get('state') ?? 'crop';
const wait = (ms = 40) => new Promise(r => setTimeout(r, ms));
function assert(ok: unknown, why: string): asserts ok { if (!ok) throw Error(why); }
async function until(test: () => unknown, why: string) {
  for (let i = 0; i < 200; i++) { if (test()) return; await wait(); }
  throw Error(why);
}
const overlay = () => document.querySelector<HTMLElement>('.info-overlay');
const lines = () => [...overlay()?.children ?? []].map(e => e.textContent);
const press = async (key: string, on: EventTarget = document.body) => {
  on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); await wait();
};

/** A bright sky over dark ground, so the text is seen over both. */
function payload() {
  const w = 1305, h = 978, bytes = new ArrayBuffer(32 + w * h * 8), header = new DataView(bytes);
  [w, h, InputMode.SceneLinear, 0, 0, 0, W, H].forEach((v, i) => header.setUint32(i * 4, v, true));
  const px = new Uint16Array(bytes, 32);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    px.set(y < h * 0.6 ? [0x3800, 0x3a00, 0x3c00, 0x3c00] : [0x2c00, 0x2e00, 0x2a00, 0x3c00], (y * w + x) * 4);
  return bytes;
}

function Harness() {
  useShortcuts();
  const view = useApp(s => s.view);
  return <div className="app"><TopBar />
    <div className={`workspace ${view === 'library' ? 'workspace-library' : 'workspace-workflow'}`}>
      <div className="main">{view === 'library' ? <Library /> : <Develop />}</div>
    </div>
  </div>;
}

async function main() {
  localStorage.clear();
  document.documentElement.dataset.theme = 'mid';
  const image = document.createElement('canvas'); image.width = 1600; image.height = 1200;
  const ctx = image.getContext('2d')!;
  ctx.fillStyle = '#cfe0ec'; ctx.fillRect(0, 0, 1600, 720); ctx.fillStyle = '#39402f'; ctx.fillRect(0, 720, 1600, 480);
  const jpeg = await (await new Promise<Blob>(r => image.toBlob(b => r(b!), 'image/jpeg'))).arrayBuffer();
  mockWindows('main');
  mockIPC(async command => {
    if (command === 'load_image') return payload();
    if (command === 'thumbnail' || command === 'cull_preview') return jpeg.slice(0);
    if (command === 'photo_exposure') return { iso: 200, shutter: 1 / 640, aperture: 5.6, focalLength: 25, width: W, height: H, taken: '2026-09-25T06:54:27' };
    if (command === 'plugin:event|listen') return 1;
    if (command === 'browse_directory' || command === 'computer_folders') return [];
    return null;
  });
  const crop = setAspect(FULL, '16:9', W, H);
  const photo: Photo = { path: '/p/P9250490.ORF', name: 'P9250490.ORF', rel: 'P9250490.ORF', size: 1, modified: 1,
    recipe: { ...defaultRecipe('neutral', 'straight'), crop: mode === 'crop' ? null : crop }, seed: 1, white: null, rating: 0, label: null, flag: null, raw: true, pair: null };
  setPrefs({ infoOverlay: false });
  setStageColor((params.get('stage') ?? 'grey') as StageColorId);
  useApp.setState({ photos: [photo], active: 0, selected: new Set([photo.path]), filter: NO_FILTER, source: null,
    folder: { root: '/p', name: 'p', unreadable: 0 }, view: mode === 'loupe' ? 'library' : 'develop' });
  createRoot(document.getElementById('root')!).render(<StrictMode><Harness /></StrictMode>);
  if (mode === 'loupe') {
    await wait(200); await press('i');
    assert(!usePrefs.getState().infoOverlay, 'I acted in the grid, which has no overlay');
    setLibraryView('loupe');
    await until(() => document.querySelector('.cull-image-window img'), 'No loupe preview');
  } else await until(() => useApp.getState().developSize?.path === photo.path, 'Develop not ready');
  await wait(300);
  assert(!overlay(), 'Shown before it was asked for');
  await press('i');
  await until(() => lines().length >= 3, 'I did not show the photo info');
  assert(lines()[0] === 'P9250490.ORF' && lines()[2] === '5220 × 3912 · 20.4 MP', `Wrong info: ${lines().join(' | ')}`);
  const box = overlay()!.getBoundingClientRect();
  assert(!overlay()!.contains(document.elementFromPoint(box.left + 10, box.top + 10)), 'The info takes the pointer from the photo');
  if (mode === 'crop') {
    assert(lines().length === 3, 'A crop line on an uncropped photo');
    startCrop(); setCropDraft(c => setAspect(c, '1:1', W, H)); await wait(100);
    assert(lines()[3] === 'Crop 1:1 · 3912 × 3912 · 15.3 MP', `Crop frame not followed: ${lines()[3]}`);
  } else assert(lines()[3] === 'Crop 16:9 · 5220 × 2936 · 15.3 MP', `Wrong crop: ${lines()[3]}`);
  if (mode === 'cropped') {
    useTools.setState({ preview: { name: 'Classic Chrome', apply: r => r! } }); await wait(100);
    const label = document.querySelector('.preview-label')!.getBoundingClientRect();
    assert(label.top > box.bottom, 'The previewed look is named under the info');
    useTools.setState({ preview: null });
  }
  await press('i'); assert(!overlay(), 'I did not hide the photo info');
  await press('i'); assert(overlay(), 'I did not bring the photo info back');
  await document.fonts.ready; await wait(400);
  document.body.dataset.result = `PASS: ${mode}: ${lines().join(' | ')}`;
}
main().catch(error => { document.body.dataset.result = `FAIL: ${error.stack ?? error}`; });
