// SPDX-License-Identifier: GPL-3.0-or-later
// Emulsion › Settings… (⌘,): the app's preferences in one place. Each control writes the same store
// its menu item or in-place control does, so the View menu, the photo menu and the Remove row stay
// in step. Nothing here belongs to a photo.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { exportSettings, importSettings, restoreSettings, showBackups } from '../library/backups';
import { setFoldJpegs, setStageColor, STAGE_COLORS, useApp, type State } from '../library/store';
import { CROP_OVERLAYS, setPrefs, setTheme, THEMES, usePrefs, type InterfacePreferences } from './prefs';
import { setWorkspace, useWorkspace } from './workspace';
import { setEachStroke, useRetouchUi } from './retouchui';
import { onOpenSettings } from './menubridge';
import { BACKUP_FREQUENCIES, backupFolder, chooseBackupFolder, restoreCatalog, setBackupSettings, showCatalogBackups, useCatalogBackup, type BackupFrequency } from '../library/catalogbackup';
import { promptBackup } from './CatalogBackupDialog';
import { useEditStorage, setEditStorage } from '../library/editstorage';
import { checkForUpdates, setUpdateSettings, useUpdateSettings } from '../library/updates';
import { removeCameraDefault, setCameraDefault, setDefaultForAll, useCameraDefaults } from '../library/cameradefaults';
import { countCameras } from '../library/cameras';
import { catalogPhotos } from '../library/catalog';
import { usePresets } from '../library/presets';
import { DEFAULT_ZOOM_SENSITIVITY, MAX_ZOOM_SENSITIVITY, MIN_ZOOM_SENSITIVITY, setZoomSensitivity, useZoomSettings } from './zoomsettings';

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="settings-row">
    <div className="settings-label"><span>{label}</span>{hint && <small>{hint}</small>}</div>
    <div className="settings-control">{children}</div>
  </div>;
}

function Seg<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void;
}) {
  return <div className="seg" role="group" aria-label={label}>
    {options.map(o => <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>{o.label}</button>)}
  </div>;
}

/** A preset menu, filed under the Presets tab's collections. */
function PresetSelect({ id, label, value, onChange }: { id?: string; label: string; value: string | null; onChange: (id: string | null) => void }) {
  const presets = usePresets();
  const collections = [...new Set(presets.map(p => p.collection).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b));
  const options = (collection?: string) => presets.filter(p => p.collection === collection).map(p => <option key={p.id} value={p.id}>{p.name}</option>);
  const unfiled = options();
  return <select id={id} aria-label={label} value={value ?? ''} disabled={!presets.length && !value} onChange={e => onChange(e.target.value || null)}>
    <option value="">Emulsion default</option>
    {value && !presets.some(p => p.id === value) && <option value={value}>Missing preset</option>}
    {!collections.length ? unfiled : <>
      {unfiled.length > 0 && <optgroup label="My presets">{unfiled}</optgroup>}
      {collections.map(c => <optgroup key={c} label={c}>{options(c)}</optgroup>)}
    </>}
  </select>;
}

const cameraSelectId = (key: string) => `settings-camera-${key}`;

/** The preset unedited RAWs start with (library/cameradefaults.ts), for every camera and for single ones. */
function RawDefaults() {
  const { all, cameras } = useCameraDefaults();
  const presets = usePresets();
  // Every camera with a RAW in the library or open now, less those already listed.
  const known = useMemo(() => countCameras([...catalogPhotos(), ...useApp.getState().photos].filter(p => p.raw)), []);
  const others = known.filter(c => !cameras.some(d => d.key === c.key));
  // The control used goes away when a camera is added or removed: focus moves on to what is next.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  }, [cameras]);
  const add = (key: string) => {
    const c = others.find(o => o.key === key);
    if (!c) return;
    focusNext.current = cameraSelectId(c.key);
    // It starts with what it has now, so nothing changes until a preset is chosen.
    setCameraDefault(c, all);
  };
  const remove = (key: string) => { focusNext.current = 'settings-add-camera'; removeCameraDefault(key); };
  return <div className="settings-defaults">
    <section aria-label="RAW defaults">
      <p className="settings-note">The preset a RAW photo starts with until you edit it. Changing it updates every unedited RAW. Edited photos and JPEGs stay as they are.</p>
      {!presets.length && <p className="settings-note">You have no presets yet. To save one, open a photo in Develop, then choose + in Presets.</p>}
      <Row label="All cameras" hint={cameras.length ? 'Except the cameras below' : undefined}>
        <PresetSelect label="Default for all cameras" value={all} onChange={setDefaultForAll} />
      </Row>
    </section>
    {(presets.length > 0 || cameras.length > 0) && <section aria-labelledby="settings-cameras">
      <h3 id="settings-cameras">Specific cameras</h3>
      {cameras.map(c => <Row key={c.key} label={c.name}>
        <button type="button" className="icon-btn" aria-label={`Remove ${c.name}`} title="Remove: use the default for all cameras" onClick={() => remove(c.key)}><X size={14} aria-hidden="true" /></button>
        <PresetSelect id={cameraSelectId(c.key)} label={`Default for ${c.name}`} value={c.preset} onChange={id => setCameraDefault(c, id)} />
      </Row>)}
      {others.length > 0 && <Row label="Add a camera">
        <select id="settings-add-camera" aria-label="Add a camera" value="" onChange={e => add(e.target.value)}>
          <option value="">Choose…</option>
          {others.map(c => <option key={c.key} value={c.key}>{c.name}</option>)}
        </select>
      </Row>}
      {!known.length && !cameras.length && <p className="settings-note">Cameras are listed here once your library has RAW photos from them.</p>}
    </section>}
  </div>;
}

const TABS = [{ id: 'general', label: 'General' }, { id: 'library', label: 'Library & tools' }, { id: 'defaults', label: 'RAW defaults' }, { id: 'catalog', label: 'Catalog & backups' }] as const;
type Tab = (typeof TABS)[number]['id'];
/** The tab last shown, for the next time Settings opens in this session. */
let lastTab: Tab = 'general';

function Tabs({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.findIndex(t => t.id === tab), last = TABS.length - 1;
    const to = e.key === 'ArrowRight' ? (at + 1) % TABS.length : e.key === 'ArrowLeft' ? (at + last) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(TABS[to].id);
    document.getElementById(`settings-tab-${TABS[to].id}`)?.focus();
  };
  return <div className="seg settings-tabs" role="tablist" aria-label="Settings" onKeyDown={onKeyDown}>
    {TABS.map(t => <button key={t.id} id={`settings-tab-${t.id}`} type="button" role="tab" aria-selected={t.id === tab} aria-controls="settings-panel"
      tabIndex={t.id === tab ? 0 : -1} onClick={() => onChange(t.id)}>{t.label}</button>)}
  </div>;
}

function Sheet({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState(lastTab);
  const show = (t: Tab) => { lastTab = t; setTab(t); if (panel.current) panel.current.scrollTop = 0; };
  const prefs = usePrefs();
  const sensitivity = useZoomSettings(s => s.sensitivity);
  const columns = useWorkspace(w => w.imageColumns);
  const stageColor = useApp(s => s.stageColor);
  const foldJpegs = useApp(s => s.foldJpegs);
  const eachStroke = useRetouchUi(u => u.eachStroke);
  const backup = useCatalogBackup();
  const updates = useUpdateSettings();
  const storage = useEditStorage();
  const [backupPath, setBackupPath] = useState('');
  useEffect(() => { void backupFolder(backup).then(setBackupPath).catch(() => {}); }, [backup]);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  // The backup actions open native dialogs and may reload the window: close the sheet first.
  const then = (run: () => Promise<unknown>) => () => { onClose(); void run(); };

  return <dialog ref={ref} className="dialog settings-dialog" aria-labelledby="settings-title"
    onCancel={e => { e.preventDefault(); onClose(); }} onKeyDown={e => e.stopPropagation()}
    onClick={e => { if (e.target === ref.current) onClose(); }}>
    <header>
      <h2 id="settings-title">Settings</h2>
      <button type="button" className="btn" onClick={onClose}>Done</button>
    </header>
    <Tabs tab={tab} onChange={show} />
    <div ref={panel} className="settings-sections" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`}>
      {tab === 'general' ? <>
        <section aria-labelledby="settings-appearance">
          <h3 id="settings-appearance">Appearance</h3>
          <Row label="Theme" hint="Also sets the workspace colour to match">
            <Seg label="Theme" value={prefs.theme} options={THEMES} onChange={setTheme} />
          </Row>
          <Row label="Workspace colour" hint="Round the photo in Develop">
            <select aria-label="Workspace colour" value={stageColor} onChange={e => setStageColor(e.target.value as State['stageColor'])}>
              {STAGE_COLORS.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </Row>
        </section>

        <section aria-labelledby="settings-updates">
          <h3 id="settings-updates">Updates</h3>
          <Row label="Check for updates automatically" hint="After opening and every four hours while Emulsion stays open">
            <input type="checkbox" aria-label="Check for updates automatically" checked={updates.automatic} onChange={e => setUpdateSettings({ automatic: e.target.checked })} />
          </Row>
          <div className="settings-actions">
            <button type="button" className="btn" onClick={then(() => checkForUpdates(true))}>Check Now…</button>
          </div>
        </section>
      </> : tab === 'library' ? <>
        <section aria-labelledby="settings-library">
          <h3 id="settings-library">Library</h3>
          <Row label="Fold JPEGs into RAWs" hint="A RAW and a JPEG of the same shot show as one photo">
            <input type="checkbox" aria-label="Fold JPEGs into RAWs" checked={foldJpegs} onChange={e => setFoldJpegs(e.target.checked)} />
          </Row>
          <Row label="Capture settings under thumbnails">
            <input type="checkbox" aria-label="Capture settings under thumbnails" checked={prefs.libraryExif} onChange={e => setPrefs({ libraryExif: e.target.checked })} />
          </Row>
          <Row label="Photo info over the photo" hint="Name, date, size and crop, in Develop and Library Loupe (I)">
            <input type="checkbox" aria-label="Photo info over the photo" checked={prefs.infoOverlay} onChange={e => setPrefs({ infoOverlay: e.target.checked })} />
          </Row>
          <Row label="Photo columns" hint="In Develop's Images pane">
            <Seg label="Photo columns" value={columns} options={[1, 2, 3].map(n => ({ id: n as 1 | 2 | 3, label: String(n) }))} onChange={n => setWorkspace({ imageColumns: n })} />
          </Row>
        </section>

        <section aria-labelledby="settings-tools">
          <h3 id="settings-tools">Tools</h3>
          <Row label="Zoom sensitivity" hint="Control/Command-scroll and pinch in Develop and Library Loupe. Lower is slower.">
            <div className="settings-zoom">
              <input className="range" type="range" aria-label="Zoom sensitivity" aria-valuetext={`${Math.round(sensitivity * 100)}%`}
                min={MIN_ZOOM_SENSITIVITY * 100} max={MAX_ZOOM_SENSITIVITY * 100} step={10} value={Math.round(sensitivity * 100)}
                onChange={e => setZoomSensitivity(Number(e.target.value) / 100)} />
              <output>{Math.round(sensitivity * 100)}%</output>
              <button type="button" className="btn" aria-label="Reset zoom sensitivity" title="Reset zoom sensitivity to 100%"
                disabled={sensitivity === DEFAULT_ZOOM_SENSITIVITY} onClick={() => setZoomSensitivity(DEFAULT_ZOOM_SENSITIVITY)}>Reset</button>
            </div>
          </Row>
          <Row label="Crop overlay" hint="O steps through them while cropping">
            <select aria-label="Crop overlay" value={prefs.cropOverlay} onChange={e => setPrefs({ cropOverlay: e.target.value as InterfacePreferences['cropOverlay'] })}>
              {CROP_OVERLAYS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </Row>
          <Row label="Remove after each stroke" hint="Off: strokes wait for Apply (↵)">
            <input type="checkbox" aria-label="Remove after each stroke" checked={eachStroke} onChange={e => setEachStroke(e.target.checked)} />
          </Row>
        </section>
      </> : tab === 'defaults' ? <RawDefaults /> : <>
        <section aria-labelledby="settings-catalog">
          <h3 id="settings-catalog">Catalog</h3>
          <p className="settings-note">Your library, saved edits, virtual copies and edit history. Back it up regularly to protect your work.</p>
          <Row label="Also write edits beside photos" hint="Save portable .emulsion.json sidecars when you edit. Existing files are kept when this is off.">
            <input type="checkbox" aria-label="Also write edits beside photos" checked={storage.options.writeSidecars} disabled={storage.busy} onChange={e => void setEditStorage({ writeSidecars: e.target.checked })} />
          </Row>
          <Row label="Share ratings and metadata with other apps" hint="Write ratings, colour labels and keywords to XMP sidecars. Emulsion edits always save in the catalog.">
            <input type="checkbox" aria-label="Share ratings and metadata with other apps" checked={storage.options.writeXmp} disabled={storage.busy} onChange={e => void setEditStorage({ writeXmp: e.target.checked })} />
          </Row>
          {storage.error && <p className="backup-error" role="alert">{storage.error}</p>}
          {!!storage.status?.issues.length && <details className="settings-note"><summary>Edit files that need attention ({storage.status.issues.length})</summary>
            <ul>{storage.status.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
          </details>}
          <Row label="Back up the catalog">
            <select aria-label="How often to back up the catalog" value={backup.frequency} onChange={e => setBackupSettings({ frequency: e.target.value as BackupFrequency })}>
              {BACKUP_FREQUENCIES.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </Row>
          <Row label="Backup folder" hint={backupPath}>
            <button type="button" className="btn" onClick={() => void chooseBackupFolder()}>Choose…</button>
          </Row>
          <div className="settings-actions">
            <button type="button" className="btn" onClick={then(() => promptBackup('now'))}>Back Up Now…</button>
            <button type="button" className="btn" onClick={then(restoreCatalog)}>Restore from Backup…</button>
            <button type="button" className="btn" onClick={then(showCatalogBackups)}>Show Backups</button>
          </div>
        </section>

        <section aria-labelledby="settings-data">
          <h3 id="settings-data">Looks, presets and profiles</h3>
          <p className="settings-note">Your looks, presets, camera profiles and these settings are backed up every day.</p>
          <div className="settings-actions">
            <button type="button" className="btn" onClick={then(exportSettings)}>Export…</button>
            <button type="button" className="btn" onClick={then(importSettings)}>Import…</button>
            <button type="button" className="btn" onClick={then(restoreSettings)}>Restore from Backup…</button>
            <button type="button" className="btn" onClick={then(showBackups)}>Show Backups</button>
          </div>
        </section>
      </>}
    </div>
  </dialog>;
}

export function SettingsDialog() {
  const [open, setOpen] = useState(false);
  useEffect(() => onOpenSettings(() => setOpen(true)), []);
  return open ? <Sheet onClose={() => setOpen(false)} /> : null;
}
