// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('../backend/api', () => ({ isTauri: () => true, noiseModelStatus: vi.fn(), noiseModelInstall: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
import { listen } from '@tauri-apps/api/event';
import { noiseModelInstall, noiseModelStatus } from '../backend/api';
import { checkNoiseModel, installNoiseModel, modelState, useNoiseModel } from './noisemodel';
import type { NoiseModel } from '../film/noisereduction';

const linear: NoiseModel = 'rawnind-linear-v1';
const tamer: NoiseModel = 'noisetamer-v1';
const idle = () => ({ phase: 'idle' as const, download: 0, progress: null, error: null });

beforeEach(() => {
  vi.resetAllMocks();
  useNoiseModel.setState({ models: { [linear]: idle(), [tamer]: idle() }, installs: 0 });
  vi.mocked(noiseModelStatus).mockResolvedValue({ supported: true, installed: false, download: 67_700_000 });
  vi.mocked(listen).mockResolvedValue(vi.fn());
});

it('checking a missing model never downloads it', async () => {
  await checkNoiseModel(linear);
  expect(modelState(linear)).toMatchObject({ phase: 'missing', download: 67_700_000 });
  expect(modelState(tamer).phase).toBe('idle');
  expect(noiseModelInstall).not.toHaveBeenCalled();
  expect(noiseModelStatus).toHaveBeenCalledWith(linear);
});

it('installs once after consent, counts the install and unsubscribes', async () => {
  let finish!: () => void;
  vi.mocked(noiseModelInstall).mockImplementation(() => new Promise<void>(r => { finish = r; }));
  const unlisten = vi.fn(); vi.mocked(listen).mockResolvedValue(unlisten);
  await checkNoiseModel(linear);
  const install = installNoiseModel(linear);
  await vi.waitFor(() => expect(noiseModelInstall).toHaveBeenCalledTimes(1));
  expect(await installNoiseModel(linear)).toBe(false);
  expect(modelState(linear).phase).toBe('downloading');
  finish();
  expect(await install).toBe(true);
  expect(modelState(linear)).toMatchObject({ phase: 'ready', progress: null });
  expect(useNoiseModel.getState().installs).toBe(1);
  expect(noiseModelInstall).toHaveBeenCalledTimes(1);
  expect(unlisten).toHaveBeenCalledOnce();
});

it('keeps a failed download recoverable without retrying on its own', async () => {
  vi.mocked(noiseModelInstall).mockRejectedValue(Error('Download interrupted'));
  await checkNoiseModel(linear);
  expect(await installNoiseModel(linear)).toBe(false);
  expect(modelState(linear)).toMatchObject({ phase: 'error', error: 'Error: Download interrupted', progress: null });
  expect(useNoiseModel.getState().installs).toBe(0);
  await checkNoiseModel(linear);
  expect(modelState(linear).phase).toBe('missing');
  expect(noiseModelInstall).toHaveBeenCalledTimes(1);
});

it('an installed model is ready even where downloads are unsupported (a setup-script install)', async () => {
  vi.mocked(noiseModelStatus).mockResolvedValueOnce({ supported: false, installed: true, download: 0 });
  await checkNoiseModel(linear);
  expect(modelState(linear)).toMatchObject({ phase: 'ready', error: null });
});

it('reports unsupported Macs without offering a download', async () => {
  vi.mocked(noiseModelStatus).mockResolvedValueOnce({ supported: false, installed: false, download: 0 });
  await checkNoiseModel(linear);
  expect(await installNoiseModel(linear)).toBe(false);
  expect(modelState(linear).phase).toBe('unsupported');
  expect(noiseModelInstall).not.toHaveBeenCalled();
});

it('checks each model separately', async () => {
  vi.mocked(noiseModelStatus).mockResolvedValueOnce({ supported: true, installed: true, download: 0 });
  await checkNoiseModel(tamer);
  expect(modelState(tamer).phase).toBe('ready');
  expect(modelState(linear).phase).toBe('idle');
  expect(noiseModelStatus).toHaveBeenCalledWith(tamer);
});
