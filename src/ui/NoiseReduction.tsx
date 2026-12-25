// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../backend/api';
import { defaultRecipe, type Recipe } from '../film/recipe';
import { CHROMA_ONLY, effectiveProfiled, NOISE_DEFAULTS, NOISE_MODELS, noiseDefaultsFor, noiseModelSupports, PROFILED_OFF, profiledEnabled, RAW_PROFILED_DEFAULT, STRAND_DEFAULT, STRAND_MODELS, type NoiseModel, type NoiseReduction, type ProfiledDenoise } from '../film/noisereduction';
import { useDragGrouping, ValueInput } from './Panel';
import type { CameraMetadata } from '../film/profiles';
import { editActive } from '../library/store';
import { noiseJob, useNoiseJobs } from '../library/noise';
import { LiveRange } from './LiveRange';
import { CheckRow, Help } from './ControlRow';
import { checkNoiseModel, installNoiseModel, useNoiseModel } from './noisemodel';

export function NoiseReductionControls({ recipe, path, raw, camera, hideAmount = false }: { recipe: Recipe; path: string; raw: boolean; camera?: CameraMetadata | null; hideAmount?: boolean }) {
  const defaults = noiseDefaultsFor(camera);
  const p = recipe.noiseReduction ?? defaults;
  const job = useNoiseJobs(s => s.jobs[path]);
  const models = useNoiseModel();
  const model = models.models[p.model];
  const selected = NOISE_MODELS.find(m => m.id === p.model) ?? NOISE_MODELS[0];
  const sensor = camera?.sensor ?? null;
  const supported = noiseModelSupports(p.model, sensor);
  // Turning it on without the model asks for the download first, for this photo.
  const [asked, setAsked] = useState<string | null>(null);
  const shownPath = useRef(path);
  shownPath.current = path;
  const drag = useRef<string | null>(null);
  useEffect(() => { if (raw) void checkNoiseModel(p.model); }, [raw, p.model]);
  useEffect(() => {
    if (!isTauri()) return;
    const subscription = listen<{ path: string; done: number; total: number }>('noise-reduction-progress', event => {
      const e = event.payload;
      noiseJob(e.path, { done: e.done, total: e.total });
    });
    return () => { void subscription.then(unlisten => unlisten()); };
  }, []);
  const change = (patch: Partial<NoiseReduction>) => editActive(r => ({ ...(r ?? defaultRecipe()), noiseReduction: { ...defaults, ...r?.noiseReduction, ...patch } }), 'Noise reduction',
    drag.current ? { key: drag.current, continuous: true } : undefined);
  const toggle = (on: boolean) => {
    if (on && model.phase !== 'ready') {
      setAsked(path);
      if (model.phase === 'idle' || model.phase === 'error') void checkNoiseModel(p.model);
      return;
    }
    setAsked(null);
    change({ enabled: on });
  };
  const choose = (id: NoiseModel) => {
    if (id === p.model || !noiseModelSupports(id, sensor)) return;
    const ready = useNoiseModel.getState().models[id].phase === 'ready';
    // A model that isn't downloaded yet turns the reduction off and offers the download,
    // so the photo isn't decoded with a model that cannot run.
    // Choosing a model with strand detail starts it at the default when the edit has none yet.
    const strands = STRAND_MODELS.includes(id) && p.strands === undefined ? { strands: STRAND_DEFAULT } : {};
    if (p.enabled && !ready) {
      change({ model: id, enabled: false, ...strands });
      setAsked(path);
      void checkNoiseModel(id);
    } else {
      change({ model: id, ...strands });
    }
  };
  const download = async () => {
    const wanted = asked;
    // Turn it on only if the photo it was asked for is still the one shown.
    if (!await installNoiseModel(p.model)) return; // The error stays up, with Try again.
    if (wanted && wanted === shownPath.current) change({ enabled: true });
    setAsked(null);
  };
  // The model's state matters while it is on, or being turned on.
  const offer = raw && (p.enabled || asked === path) && model.phase !== 'ready' && model.phase !== 'idle';
  // Its sliders only show while it is on, or being turned on. The model can be picked first: a run is slow.
  const settings = raw && (p.enabled || asked === path);
  const mb = Math.ceil(model.download / 1e6);
  return <div className="noise-reduction">
    <CheckRow label="AI Noise Reduction" checked={raw && p.enabled} disabled={!raw} onChange={toggle} status={!raw && 'RAW only'}
      help="Cleans sensor noise before anything else is applied, on this Mac. Check fine detail at 100%." />
    {raw && <div className={`menu-row with-help${p.model !== defaults.model ? ' changed' : ''}`}>
      <label htmlFor="noise-model">Model</label>
      <select id="noise-model" value={p.model} aria-label="AI noise reduction model" onChange={e => choose(e.target.value as NoiseModel)}>
        {NOISE_MODELS.map(m => <option key={m.id} value={m.id} disabled={!noiseModelSupports(m.id, sensor)}>{m.label}</option>)}
      </select>
      <Help about="the models"><b>NoiseTamer</b> is Emulsion's own, for Bayer sensors. <b>RawNIND</b> works on every sensor, including X-Trans.</Help>
    </div>}
    {raw && !supported && <p className="hint">{selected.label} doesn't work with this camera's sensor. Choose RawNIND.</p>}
    {offer && <div className="model-status" role={model.phase === 'error' ? 'alert' : 'status'}>
      {model.phase === 'missing' ? <>
        <p className="hint">{selected.label} is a one-time {mb} MB download. Photos stay on this Mac.</p>
        <button type="button" className="btn" onClick={() => void download()}>Download model</button>
      </> : model.phase === 'downloading' ? <>
        <p className="hint">Downloading the model… {model.progress?.total ? `${Math.round(100 * model.progress.done / model.progress.total)}%` : ''}</p>
        <progress aria-label="Noise reduction model download" max={model.progress?.total || 1} value={model.progress?.done ?? 0} />
      </> : model.phase === 'checking' ? <p className="hint">Checking for the model…</p>
        : <>
          <p className="hint">{model.error}</p>
          {model.phase === 'error' && <button type="button" className="btn" onClick={() => void checkNoiseModel(p.model)}>Try again</button>}
        </>}
    </div>}
    {settings && <>
      {!hideAmount && <div className={`slider${p.enabled ? ' changed' : ''}`}>
        <label htmlFor="noise-amount" onDoubleClick={() => change({ amount: NOISE_DEFAULTS.amount })}>Amount</label>
        <ValueInput id="noise-amount" value={p.amount} label="Noise reduction amount" display={String(Math.round(p.amount))} disabled={!p.enabled}
          onCommit={(text) => { const v = Number(text); if (text.trim() !== '' && Number.isFinite(v)) change({ amount: Math.min(100, Math.max(0, Math.round(v))) }); }} />
        <div className="track"><LiveRange id="noise-amount" aria-label="Noise reduction amount" min={0} max={100} step={1} value={p.amount} disabled={!p.enabled}
          onPointerDown={() => { drag.current = `noise:${crypto.randomUUID()}`; }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
          onChange={(v) => change({ amount: v })} /></div>
      </div>}
      {p.enabled && STRAND_MODELS.includes(p.model) && <div className={`slider${(p.strands ?? 0) > 0 ? ' changed' : ''}`}>
        <label htmlFor="noise-strands" onDoubleClick={() => change({ strands: 0 })} title="Brings back texture in fur and hair that noise reduction smooths away. 1 is true to the scene, 2 is crisper. Double-click to turn off">Strand detail</label>
        <ValueInput id="noise-strands" value={p.strands ?? 0} label="Strand detail" display={(p.strands ?? 0).toFixed(2)}
          onCommit={(text) => { const v = Number(text); if (text.trim() !== '' && Number.isFinite(v)) change({ strands: Math.min(2, Math.max(0, Math.round(v * 20) / 20)) }); }} />
        <div className="track"><LiveRange id="noise-strands" aria-label="Strand detail" min={0} max={2} step={0.05} value={p.strands ?? 0}
          onPointerDown={() => { drag.current = `strands:${crypto.randomUUID()}`; }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
          onChange={(v) => change({ strands: v })} onDoubleClick={() => change({ strands: 0 })} /></div>
      </div>}
      {p.enabled && job?.pending && <p className="hint" role="status">{job.total ? `Reducing noise… ${Math.round(100 * job.done / job.total)}%` : 'Preparing noise reduction…'}</p>}
      {p.enabled && job?.error && !offer && <p className="hint error" role="alert">{job.error}</p>}
    </>}
  </div>;
}

/**
 * Hot pixel repair: darktable's hotpixels at its defaults, on the sensor data before demosaicing and
 * before AI noise reduction (src-tauri hotpixels.rs). RAW only; one switch, no settings.
 */
export function HotPixelsControl({ recipe, raw }: { recipe: Recipe; raw: boolean }) {
  if (!raw) return null;
  const on = recipe.hotPixels === true;
  const set = (next: boolean) => editActive(r => {
    const { hotPixels: _, ...rest } = r ?? defaultRecipe();
    return next ? { ...rest, hotPixels: true } : rest;
  }, next ? 'Remove hot pixels' : 'Keep hot pixels');
  return <div className="noise-reduction">
    <CheckRow label="Remove hot pixels" checked={on} onChange={set} help="Replaces stray bright dots, common in long exposures and at high ISO, with the pixels around them." />
  </div>;
}

/** Which noise profile the reduction uses for this photo, in a sentence. */
export function profileLabel(raw: boolean, camera: CameraMetadata | null | undefined): string {
  if (!raw) return 'Not a RAW, so a generic noise profile is used.';
  if (!camera) return 'Reading camera information…';
  const n = camera.noise;
  if (!n || n.generic) return `No measured noise profile for the ${camera.model} at this ISO, so a generic one is used.`;
  return `Uses the ${camera.model}'s measured noise at ISO ${n.iso}${n.name.startsWith('interpolated') ? ' (interpolated)' : ''}.`;
}

let profiledEdits = 0;

/**
 * Luminance and Colour noise reduction: darktable's denoise (profiled), wavelets, with the Y0 and
 * U0V0 forces on two sliders. A RAW starts with Colour at upstream's chroma-only preset; both at 0 is off.
 */
export function ProfiledDenoiseControls({ recipe, raw, camera }: { recipe: Recipe; raw: boolean; camera: CameraMetadata | null | undefined }) {
  const current = effectiveProfiled(recipe, raw);
  const shown = profiledEnabled(current) ? current : PROFILED_OFF;
  const fallback = raw ? RAW_PROFILED_DEFAULT : PROFILED_OFF;
  const drag = useDragGrouping('profiled');
  const set = (key: 'luma' | 'chroma', v: number, grouping?: { key: string; continuous: boolean }) =>
    editActive(r => {
      const base = r ?? defaultRecipe();
      const was = effectiveProfiled(base, raw);
      // Keep the photo's own strength and transform settings; a fresh one takes the preset's.
      const next: ProfiledDenoise = { ...CHROMA_ONLY, ...(profiledEnabled(was) ? was : { luma: 0, chroma: 0 }), enabled: true, [key]: v };
      return { ...base, profiledDenoise: next.luma === 0 && next.chroma === 0 ? null : next };
    }, key === 'luma' ? 'Luminance noise reduction' : 'Colour noise reduction', grouping);
  const both = profiledEnabled(current) && raw && recipe.noiseReduction?.enabled === true;
  const row = (key: 'luma' | 'chroma', label: string) => {
    const id = `profiled-${key}`;
    const value = shown[key];
    const reset = () => set(key, fallback[key], { key: `reset:${id}:${++profiledEdits}`, continuous: false });
    return <div className={`slider${value !== fallback[key] ? ' changed' : ''}`}>
      <label htmlFor={id} onDoubleClick={reset} title={`${label} noise reduction. ${profileLabel(raw, camera)}${both ? ' AI Noise Reduction runs first; this cleans its result.' : ''} Double-click to reset`}>{label}</label>
      <ValueInput id={id} value={value} label={`${label} noise`} display={String(Math.round(value))}
        onCommit={(text) => { const v = Number(text); if (text.trim() !== '' && Number.isFinite(v) && v !== value) set(key, Math.min(100, Math.max(0, Math.round(v))), { key: `typed:${id}:${++profiledEdits}`, continuous: false }); }} />
      <div className="track"><LiveRange id={id} aria-label={`${label} noise`} min={0} max={100} step={1} value={value} aria-valuetext={String(value)}
        onChange={(v) => set(key, v, drag.grouping())} onDoubleClick={reset}
        onPointerDown={drag.start} onPointerUp={drag.end} onPointerCancel={drag.end} /></div>
    </div>;
  };
  return <div className="noise-reduction">
    <div className="sliders">
      {row('luma', 'Luminance')}
      {row('chroma', 'Colour')}
    </div>
  </div>;
}
