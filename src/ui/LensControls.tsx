// SPDX-License-Identifier: GPL-3.0-or-later
import { LENS_DEFAULTS, lensSupport, normalizeLens, type LensAdjust, type LensMetadata } from '../engine/lenscorrection';
import { defaultRecipe, type Recipe } from '../film/recipe';
import { editActive } from '../library/store';
import type { CameraMetadata } from '../film/profiles';
import { CheckRow } from './ControlRow';
import { LiveRange } from './LiveRange';
import { ValueInput } from './Panel';

/**
 * Colour fringes corrected on the sensor data before demosaicing (darktable's raw chromatic aberrations,
 * src-tauri native/cacorrect.cpp), measured from the photo itself. Bayer RAWs only; one switch.
 */
export function ColourFringesControl({ recipe, camera }: { recipe: Recipe; camera: CameraMetadata | null | undefined }) {
  const unsupported = !!camera?.sensor && camera.sensor !== 'bayer';
  const on = recipe.rawCa === true && !unsupported;
  const set = (next: boolean) => editActive(r => {
    const { rawCa: _, ...rest } = r ?? defaultRecipe();
    return next ? { ...rest, rawCa: true } : rest;
  }, next ? 'Remove colour fringes' : 'Keep colour fringes');
  return <CheckRow label="Remove colour fringes" checked={on} disabled={unsupported} onChange={set}
    status={unsupported ? 'Not for this sensor' : on && camera?.rawCa === false && 'Left as it was'}
    help="Lines up red and blue with green towards the corners, measured from the photo itself. Used instead of the lens profile's chromatic aberration correction. If it wouldn't clearly help, the photo is left as it was." />;
}

export function LensControls({ recipe, metadata, camera, toolsOnly = false }: { recipe: Recipe; metadata: LensMetadata | null | undefined; camera?: CameraMetadata | null; toolsOnly?: boolean }) {
  const p = recipe.lens ?? LENS_DEFAULTS;
  const profile = metadata?.correction;
  const available = profile ? lensSupport(profile) : { distortion: false, ca: false, vignette: false };
  // The sensor data's own correction takes the place of the profile's.
  const replaced = recipe.rawCa === true && camera?.rawCa !== false && camera?.sensor === 'bayer';
  const change = (patch: Partial<LensAdjust>) => editActive(r => {
    const base = r ?? defaultRecipe();
    return { ...base, lens: normalizeLens({ ...LENS_DEFAULTS, ...base.lens, ...patch }) };
  }, 'Lens correction');
  const name = { distortion: profile?.kind === 'dng' && profile.warp?.length === 3 ? 'Distortion & colour alignment' : 'Distortion', ca: 'Chromatic aberration', vignette: 'Vignetting' };
  const usable = (feature: 'distortion' | 'ca' | 'vignette') => available[feature] && !(feature === 'ca' && (profile?.kind === 'dng' || replaced));
  const amounts = ([['distortionAmount', 'Distortion', 'distortion'], ['redAmount', 'Red CA', 'ca'], ['blueAmount', 'Blue CA', 'ca'], ['vignetteAmount', 'Vignetting', 'vignette']] as const)
    .filter(([, , feature]) => usable(feature) && p.enabled && p[feature]);
  return <>
    {metadata?.lens && <p className="lens-name">{metadata.lens}</p>}
    {!profile ? <p className="hint">{metadata === undefined ? 'Reading lens information…' : metadata?.unsupported ?? 'This file has no lens profile.'}</p> : <div className="check-group">
      <CheckRow label="Use lens profile" checked={p.enabled} onChange={enabled => change({ enabled })} status={!Object.values(available).some(Boolean) && 'Nothing to correct'}
        help="Corrections the camera saved in this file for the lens it was taken with." />
      {(['distortion', 'ca', 'vignette'] as const).filter(key => profile.kind !== 'dng' || key !== 'ca').map(key => <CheckRow key={key} nested label={name[key]}
        checked={p[key] && usable(key)} disabled={!p.enabled || !usable(key)} onChange={on => change({ [key]: on })}
        status={!available[key] ? 'Not in profile' : key === 'ca' && replaced && 'Replaced below'} />)}
    </div>}
    <ColourFringesControl recipe={recipe} camera={camera} />
    {profile && !toolsOnly && amounts.length > 0 && <details className="grade-details lens-amounts"><summary>Profile strength</summary>
      <div className="sliders">{amounts.map(([key, label]) => {
        const id = `lens-${key}`, value = Math.round(p[key] * 100), reset = () => change({ [key]: 1 });
        return <div className={`slider${value !== 100 ? ' changed' : ''}`} key={key}>
          <label htmlFor={id} onDoubleClick={reset} title={`${label}, as a percentage of the profile's correction. Double-click to reset`}>{label}</label>
          <ValueInput id={id} value={value} label={label} display={String(value)} onCommit={text => { const v = Number(text); if (text.trim() !== '' && Number.isFinite(v)) change({ [key]: Math.min(200, Math.max(0, v)) / 100 }); }} />
          <div className="track"><LiveRange id={id} aria-label={label} min={0} max={200} step={1} value={value} onDoubleClick={reset} onChange={v => change({ [key]: v / 100 })} /></div>
        </div>;
      })}</div>
    </details>}
  </>;
}
