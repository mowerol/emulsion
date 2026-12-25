// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, expect, it, vi } from 'vitest';
const gpu = vi.hoisted(() => ({ ready: Promise.resolve(4096), upload: vi.fn(() => ({ key: 1, w: 2, h: 1, fullW: 160, fullH: 120, mode: 0, white: null })),
  removeInput: vi.fn(async () => ({ image: new Uint8Array(512 * 512 * 4), mask: new Uint8Array(512 * 512) })),
  pixels: vi.fn(async (..._args: unknown[]) => new Uint8Array(8)), pixels16: vi.fn(async (..._args: unknown[]) => new Uint16Array(6)), release: vi.fn(), dropBuffers: vi.fn() }));
vi.mock('./stillclient', () => ({ stillEngine: () => gpu, StillsLost: class extends Error {} }));
vi.mock('./thumbs', () => ({ ensureCapture: vi.fn() }));
vi.mock('../backend/api', () => ({ isTauri: () => false,
  loadImage: vi.fn(async () => ({ width: 2, height: 1 })),
  removeInpaint: vi.fn(async () => new Uint8Array(512 * 512 * 4)),
  checkExportDir: vi.fn(async () => {}),
  ExportWriteError: class extends Error { constructor(m: string, readonly stop: boolean) { super(m); } },
  writeExport: vi.fn(async (_dir: string, stem: string) => ({ path: `/exports/${stem}.jpg`, skipped: false })),
  exportExists: vi.fn(async () => false),
}));
import { checkExportDir, exportExists, loadImage, writeExport, removeInpaint } from '../backend/api';
import { defaultRecipe, setRawDefault, uneditedRecipe } from '../film/recipe';
import { exportPhotos } from './export';
import { newCircleSpot } from '../film/retouch';
import type { Photo } from './store';
import * as watermark from './watermark';

beforeEach(() => { vi.clearAllMocks(); vi.mocked(removeInpaint).mockReset().mockResolvedValue(new Uint8Array(512 * 512 * 4)); });

it('requests the shared denoised source for RAW exports and surfaces failures', async () => {
  const recipe = { ...defaultRecipe(), noiseReduction: { enabled: true, amount: 42, model: 'rawnind-linear-v1' as const } };
  const photo: Photo = { path: '/test.ORF', rel: 'test.ORF', name: 'test.ORF', size: 1, modified: 0, recipe,
    seed: 1, white: null, rating: 0, label: null, flag: null, raw: true, pair: null };
  const options = { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const };
  const result = await exportPhotos([photo], options, vi.fn(), { canceled: false });
  expect(result.failed).toEqual([]);
  expect(loadImage).toHaveBeenLastCalledWith('/test.ORF', 4096, 'rawnind-linear-v1');
  vi.mocked(loadImage).mockRejectedValueOnce(new Error('Model missing'));
  const failed = await exportPhotos([photo], options, vi.fn(), { canceled: false });
  expect(failed.written).toEqual([]);
  expect(failed.failed[0].error).toContain('Model missing');
  vi.mocked(loadImage).mockClear(); vi.mocked(writeExport).mockClear(); gpu.pixels.mockClear();
});

it('exports an unedited RAW with its camera default, denoised when that turns AI Noise Reduction on', async () => {
  const recipe = { ...defaultRecipe(), contrast: 20, noiseReduction: { enabled: true, amount: 42, model: 'rawnind-linear-v1' as const } };
  setRawDefault(() => recipe);
  try {
    const photo: Photo = { path: '/test.ORF', rel: 'test.ORF', name: 'test.ORF', size: 1, modified: 0, recipe: null,
      seed: 1, white: null, rating: 0, label: null, flag: null, raw: true, pair: null };
    const result = await exportPhotos([photo], { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), { canceled: false });
    expect(result.failed).toEqual([]);
    expect(loadImage).toHaveBeenLastCalledWith('/test.ORF', 4096, 'rawnind-linear-v1');
    expect((gpu.pixels.mock.calls[0] as unknown[])[1]).toBe(recipe);
  } finally { setRawDefault(() => null); }
});

it('exports each version with its own recipe, a distinct name and the real source path', async () => {
  const original: Photo = { path: '/a.jpg', rel: 'a.jpg', name: 'a.jpg', size: 1, modified: 0, recipe: null,
    seed: 1, white: null, rating: 0, label: null, flag: null, raw: false, pair: null };
  const versions = [original, ...['one', 'two'].map((copyId, i) => ({ ...original, copyId, copyName: 'Warm', recipe: { ...defaultRecipe(), exposure: i + 1 } }))];
  const result = await exportPhotos(versions, { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), { canceled: false });
  expect(result.failed).toEqual([]);
  expect(new Set(result.written).size).toBe(3);
  expect(loadImage).toHaveBeenCalledTimes(3);
  expect(vi.mocked(loadImage).mock.calls.every(([path]) => path === '/a.jpg')).toBe(true);
  // The unedited original exports as Neutral at its defaults.
  // The unedited JPEG exports as it is (Neutral), its versions with their own recipes.
  expect(gpu.pixels.mock.calls.map(c => (c as unknown[])[1])).toEqual(versions.map(p => p.recipe ?? uneditedRecipe(p)));
  expect((gpu.pixels.mock.calls[0] as unknown[])[1]).toMatchObject({ stock: 'neutral', lookEnabled: false });
  expect(writeExport).toHaveBeenCalledWith('/exports', 'a_Warm_one', expect.any(Uint8Array), 2, 1, { kind: 'jpeg', quality: 92 }, 'rename', '/a.jpg', undefined);
});


const removalPhoto: Photo = { path: '/remove.jpg', rel: 'remove.jpg', name: 'remove.jpg', size: 1, modified: 0,
  recipe: { ...defaultRecipe(), retouch: [newCircleSpot([.5, .5], 'remove', .1, .02)] },
  seed: 1, white: null, rating: 0, label: null, flag: null, raw: false, pair: null };

it('waits for Remove before rendering or writing and uses the original resolution even for small exports', async () => {
  let release!: (pixels: Uint8Array) => void;
  vi.mocked(removeInpaint).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const result = exportPhotos([removalPhoto], { dir: '/exports', subfolder: '', longEdge: 1, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), { canceled: false });
  await vi.waitFor(() => expect(removeInpaint).toHaveBeenCalledTimes(1));
  expect(loadImage).toHaveBeenCalledWith('/remove.jpg', 4096, null);
  expect(gpu.pixels).not.toHaveBeenCalled();
  expect(writeExport).not.toHaveBeenCalled();
  release(new Uint8Array(512 * 512 * 4));
  expect((await result).written).toHaveLength(1);
  expect(gpu.pixels).toHaveBeenCalledTimes(1);
  expect(gpu.release).toHaveBeenCalledTimes(1);
});

it('names the failed photo and writes nothing when Remove cannot be filled', async () => {
  vi.mocked(removeInpaint).mockRejectedValueOnce(new Error('Remove model missing'));
  const result = await exportPhotos([removalPhoto], { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), { canceled: false });
  expect(result.failed).toEqual([{ name: 'remove.jpg', error: 'Remove model missing' }]);
  expect(writeExport).not.toHaveBeenCalled();
  expect(gpu.pixels).not.toHaveBeenCalled();
  expect(gpu.release).toHaveBeenCalledTimes(1);
});

it('cancels an export awaiting native Remove without writing its eventual result', async () => {
  const signal = { canceled: false };
  let release!: (pixels: Uint8Array) => void;
  vi.mocked(removeInpaint).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const pending = exportPhotos([removalPhoto], { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), signal);
  await vi.waitFor(() => expect(removeInpaint).toHaveBeenCalledTimes(1));
  signal.canceled = true; release(new Uint8Array(512 * 512 * 4));
  const result = await pending;
  expect(result.canceled).toBe(true);
  expect(writeExport).not.toHaveBeenCalled();
  expect(gpu.release).toHaveBeenCalledTimes(1);
});

it('waits for consent before exporting a named photo with an unfilled Remove', async () => {
  vi.mocked(removeInpaint).mockRejectedValueOnce(new Error('Remove model missing'));
  let answer!: (proceed: boolean) => void;
  const warn = vi.fn(() => new Promise<boolean>(resolve => { answer = resolve; }));
  const result = exportPhotos([removalPhoto], { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), { canceled: false }, warn);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(removalPhoto, 'Error: Remove model missing'));
  expect(gpu.pixels).not.toHaveBeenCalled();
  expect(writeExport).not.toHaveBeenCalled();
  answer(true);
  expect((await result).written).toHaveLength(1);
  expect(gpu.pixels).toHaveBeenCalledTimes(1);
});

it('stops without writing when the user declines export with an unfilled Remove', async () => {
  vi.mocked(removeInpaint).mockRejectedValueOnce(new Error('Remove model missing'));
  const signal = { canceled: false };
  const warn = vi.fn(async () => { signal.canceled = true; return false; });
  const result = await exportPhotos([removalPhoto], { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), signal, warn);
  expect(result.canceled).toBe(true);
  expect(writeExport).not.toHaveBeenCalled();
  expect(gpu.release).toHaveBeenCalledTimes(1);
});

it('retains completed earlier patches when export continues past a later failed Remove', async () => {
  vi.mocked(removeInpaint).mockResolvedValueOnce(new Uint8Array(512 * 512 * 4)).mockRejectedValueOnce(Error('inference failed'));
  const p = { ...removalPhoto, recipe: { ...removalPhoto.recipe!, retouch: [...removalPhoto.recipe!.retouch, newCircleSpot([.6, .6], 'remove')] } };
  let filled: number | undefined;
  gpu.pixels.mockImplementationOnce(async (...args: unknown[]) => { filled = (args[5] as { patches: Map<string, unknown> } | null)?.patches.size; return new Uint8Array(8); });
  const result = await exportPhotos([p], { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const }, vi.fn(), { canceled: false }, async () => true);
  expect(result.failed).toEqual([]);
  expect(filled).toBe(1);
});

const plain: Photo = { path: '/p.jpg', rel: 'p.jpg', name: 'p.jpg', size: 1, modified: 0, recipe: null,
  seed: 1, white: null, rating: 0, label: null, flag: null, raw: false, pair: null };
const opts = { dir: '/exports', subfolder: '', longEdge: null, format: { kind: 'jpeg' as const, quality: 92 }, existing: 'rename' as const };

it('composites the watermark after development at the final size before writing both bit depths', async () => {
  const mark = { ...watermark.WATERMARK_DEFAULTS, enabled: true, text: 'Photographer' };
  const render = vi.fn(() => ({ x: 1, y: 0, width: 1, height: 1, pixels: new Uint8ClampedArray([255, 0, 0, 255]) }));
  const prepare = vi.spyOn(watermark, 'prepareWatermark').mockResolvedValue(render);
  try {
    const eight = await exportPhotos([plain], { ...opts, watermark: mark }, vi.fn(), { canceled: false });
    expect(eight.failed).toEqual([]);
    expect(prepare).toHaveBeenCalledWith(mark);
    expect(render).toHaveBeenCalledWith(2, 1);
    expect([...vi.mocked(writeExport).mock.calls[0][2]]).toEqual([0, 0, 0, 0, 255, 0, 0, 0]);
    await exportPhotos([plain], { ...opts, format: { kind: 'png', bits: 16 }, watermark: mark }, vi.fn(), { canceled: false });
    const deep = vi.mocked(writeExport).mock.calls[1][2];
    expect(deep).toBeInstanceOf(Uint16Array);
    expect([...deep]).toEqual([0, 0, 0, 65535, 0, 0]);
  } finally { prepare.mockRestore(); }
});

it('rejects an empty active watermark before developing or writing any photos', async () => {
  await expect(exportPhotos([plain], { ...opts, watermark: { ...watermark.WATERMARK_DEFAULTS, enabled: true } }, vi.fn(), { canceled: false })).rejects.toThrow('watermark text');
  expect(loadImage).not.toHaveBeenCalled();
  expect(writeExport).not.toHaveBeenCalled();
});

it('checks the destination before developing anything', async () => {
  const { checkExportDir } = await import('../backend/api');
  vi.mocked(checkExportDir).mockRejectedValueOnce(new Error('Could not create /exports: the disk is read-only'));
  await expect(exportPhotos([plain], opts, vi.fn(), { canceled: false })).rejects.toThrow('read-only');
  expect(loadImage).not.toHaveBeenCalled();
});

it('retries a photo once on a fresh engine when the engine stops under it', async () => {
  const { StillsLost } = await import('./stillclient');
  gpu.pixels.mockRejectedValueOnce(new StillsLost('context lost'));
  const result = await exportPhotos([plain, plain], opts, vi.fn(), { canceled: false });
  expect(result.failed).toEqual([]);
  expect(result.written).toHaveLength(2);
  expect(gpu.pixels).toHaveBeenCalledTimes(3);
  // Lost twice in a row: that photo fails, the next one still exports.
  gpu.pixels.mockClear();
  gpu.pixels.mockRejectedValueOnce(new StillsLost('context lost')).mockRejectedValueOnce(new StillsLost('context lost again'));
  const twice = await exportPhotos([plain, plain], opts, vi.fn(), { canceled: false });
  expect(twice.failed).toEqual([{ name: 'p.jpg', error: 'context lost again' }]);
  expect(twice.written).toHaveLength(1);
});

it('stops the whole export when the destination fails, but not when one frame does', async () => {
  const { ExportWriteError } = await import('../backend/api');
  vi.mocked(writeExport).mockRejectedValueOnce(new ExportWriteError('Could not encode JPEG: bad', false));
  const one = await exportPhotos([plain, plain], opts, vi.fn(), { canceled: false });
  expect(one.failed).toEqual([{ name: 'p.jpg', error: 'Could not encode JPEG: bad' }]);
  expect(one.written).toHaveLength(1);
  expect(one.stopped).toBeUndefined();
  vi.mocked(writeExport).mockRejectedValueOnce(new ExportWriteError('Could not write /exports/p.jpg: the disk is full', true));
  const full = await exportPhotos([plain, plain, plain], opts, vi.fn(), { canceled: false });
  expect(full.stopped).toBe('Could not write /exports/p.jpg: the disk is full');
  expect(full.written).toHaveLength(0);
  expect(loadImage).toHaveBeenCalledTimes(3);
});

it('exports next to each original, into a subfolder, and checks each folder first', async () => {
  const at = (path: string): Photo => ({ ...plain, path, name: path.split('/').pop()! });
  const result = await exportPhotos([at('/shoot/a/x.jpg'), at('/shoot/b/y.jpg'), at('/shoot/a/z.jpg')],
    { ...opts, dir: null, subfolder: 'Edits/../web' }, vi.fn(), { canceled: false });
  expect(result.failed).toEqual([]);
  expect(vi.mocked(checkExportDir).mock.calls.map(c => c[0])).toEqual(['/shoot/a/Edits/web', '/shoot/b/Edits/web']);
  expect(vi.mocked(writeExport).mock.calls.map(c => c[0])).toEqual(['/shoot/a/Edits/web', '/shoot/b/Edits/web', '/shoot/a/Edits/web']);
});

it('skips taken names before developing, and sends 16-bit pixels for a 16-bit TIFF', async () => {
  vi.mocked(exportExists).mockResolvedValueOnce(true);
  const tiff = { kind: 'tiff' as const, bits: 16 as const, compression: 'zip' as const };
  const result = await exportPhotos([plain, plain], { ...opts, format: tiff, existing: 'skip' }, vi.fn(), { canceled: false });
  expect(result.skipped).toEqual(['p.jpg']);
  expect(result.written).toHaveLength(1);
  expect(exportExists).toHaveBeenCalledWith('/exports', 'p', 'tif');
  expect(loadImage).toHaveBeenCalledTimes(1);
  expect(gpu.pixels).not.toHaveBeenCalled();
  expect(writeExport).toHaveBeenCalledWith('/exports', 'p-2', expect.any(Uint16Array), 2, 1, tiff, 'skip', plain.path, undefined);
});

it('uses the same planned template name for Skip and write, without renumbering after a skip or failure', async () => {
  vi.mocked(exportExists).mockResolvedValueOnce(true);
  vi.mocked(loadImage).mockRejectedValueOnce(new Error('Bad source'));
  const result = await exportPhotos([plain, plain, plain], { ...opts, existing: 'skip', naming: { template: 'Client-{sequence}', start: 7 } }, vi.fn(), { canceled: false });
  expect(vi.mocked(exportExists).mock.calls.map(c => c[1])).toEqual(['Client-007', 'Client-008', 'Client-009']);
  expect(result.skipped).toEqual(['p.jpg']);
  expect(result.failed).toEqual([{ name: 'p.jpg', error: 'Bad source' }]);
  expect(vi.mocked(writeExport).mock.calls.map(c => c[1])).toEqual(['Client-009']);
});

it('rejects an invalid template before creating a folder or developing a frame', async () => {
  await expect(exportPhotos([plain], { ...opts, naming: { template: '{bad}', start: 1 } }, vi.fn(), { canceled: false })).rejects.toThrow('Unknown token');
  expect(checkExportDir).not.toHaveBeenCalled();
  expect(loadImage).not.toHaveBeenCalled();
});

it('never lets a custom template replace another original in the batch', async () => {
  const other = { ...plain, path: '/originals/Other.JPG', name: 'Other.JPG' };
  const result = await exportPhotos([plain, other], { ...opts, dir: '/originals', existing: 'overwrite', naming: { template: 'other', start: 1 } }, vi.fn(), { canceled: false });
  expect(result.failed).toEqual([{ name: 'p.jpg', error: 'This filename belongs to an original photo. Change the filename or destination.' }]);
  expect(vi.mocked(writeExport).mock.calls.map(c => c[1])).toEqual(['other-2']);
});
