// SPDX-License-Identifier: GPL-3.0-or-later
// AI Noise Reduction's models, one status each. Checking is read-only; only the Download
// button installs, and each model is a separate package.
import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';
import { isTauri, noiseModelInstall, noiseModelStatus } from '../backend/api';
import type { NoiseModel } from '../film/noisereduction';

export interface ModelState {
  phase: 'idle' | 'checking' | 'missing' | 'downloading' | 'ready' | 'unsupported' | 'error';
  download: number;
  progress: { done: number; total: number } | null;
  error: string | null;
}
interface NoiseModels {
  models: Record<NoiseModel, ModelState>;
  /** Counts finished installs, so a photo that failed for want of a model loads again. */
  installs: number;
}
const idle = (): ModelState => ({ phase: 'idle', download: 0, progress: null, error: null });
export const useNoiseModel = create<NoiseModels>(() => ({ models: { 'rawnind-linear-v1': idle(), 'noisetamer-v1': idle() }, installs: 0 }));
const set = useNoiseModel.setState;
const patch = (model: NoiseModel, value: Partial<ModelState>) =>
  set(s => ({ models: { ...s.models, [model]: { ...s.models[model], ...value } } }));

export const modelState = (model: NoiseModel): ModelState => useNoiseModel.getState().models[model];

export async function checkNoiseModel(model: NoiseModel) {
  if (['checking', 'downloading', 'ready'].includes(modelState(model).phase)) return;
  if (!isTauri()) return patch(model, { phase: 'unsupported', error: 'AI Noise Reduction runs in the desktop app.' });
  patch(model, { phase: 'checking', error: null });
  try {
    const status = await noiseModelStatus(model);
    patch(model, {
      phase: status.installed ? 'ready' : !status.supported ? 'unsupported' : 'missing',
      download: status.download,
      error: !status.installed && !status.supported ? 'AI Noise Reduction needs a Mac with Apple silicon.' : null,
    });
  } catch (error) { patch(model, { phase: 'error', error: String(error) }); }
}

/** Invoked only by the explicit, sized Download button. True once the model is installed. */
export async function installNoiseModel(model: NoiseModel): Promise<boolean> {
  const { phase, download } = modelState(model);
  if (phase !== 'missing') return false;
  patch(model, { phase: 'downloading', progress: { done: 0, total: download }, error: null });
  let unlisten: (() => void) | undefined;
  try {
    unlisten = await listen<{ done: number; total: number }>('noise-model-progress', event => patch(model, { progress: event.payload }));
    await noiseModelInstall(model);
    set(s => ({ models: { ...s.models, [model]: { ...s.models[model], phase: 'ready', progress: null } }, installs: s.installs + 1 }));
    return true;
  } catch (error) {
    patch(model, { phase: 'error', error: String(error), progress: null });
    return false;
  } finally { unlisten?.(); }
}
