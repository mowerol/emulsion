// SPDX-License-Identifier: GPL-3.0-or-later
// Times the real app: starts `npm run tauri dev` (WKWebView, the real window on this screen) on a
// scratch copy of a photo, lets src/dev/perfrun.ts drive it, prints its result and quits.
// The window has to stay visible while it runs (macOS throttles hidden webviews).
// Usage: [PROD=1|PACKAGED=1|PACKAGED=debug] [CATALOG=real] [FILL=22000] node tools/perf/inapp.mjs <photo> [which=all|sliders|combo|clicks,...] [timeout s]
// PROD=1 times a production build of the interface (`vite build`, served by `vite preview`) in the
// same dev shell: the controls bar is judged on production React (Oli, 2026-11-10).
// PACKAGED=1 uses the release binary with embedded assets and release CSP; PACKAGED=debug
// uses a debug binary with the same asset origin/policy. PERF_BINARY reuses a built driver.
// VITE_PERF_RECIPE=<recipe JSON> applies saved settings on the scratch photo before timing;
// `zoomdetail` reports time to resolution, final detail, and each preparation frame.
// `pan100` checks exact settling after small/large pans; PERF_KEEP_FOCUS=1 keeps its window visible.
// `filmstructure` drags Exposure, Highlights, Saturation and Film structure at Fit and at 100%.
// Timings use a separate app identifier so test imports never enter the user's catalog.
// CATALOG=real first copies the user's library catalog into that identifier's folder (CATALOG=<file>
// copies another library.db, CATALOG=empty removes it); otherwise the last run's is used. An empty
// catalog hides whatever costs grow with the library: a slider drag was 25% slower on 22,000 photos.
import { spawn, execFile } from 'node:child_process';
import { copyFile, link, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [photo, which = 'all', limit = '300'] = process.argv.slice(2);
if (!photo) throw new Error('Usage: inapp.mjs <photo> [which] [timeout s]');
// A scratch folder, so the run's edits go to scratch sidecars, never the photo's own.
const dir = await mkdtemp(join(process.env.PERF_TMP ?? tmpdir(), 'emulsion-perf-'));
for (const p of photo.split(',')) await copyFile(p, join(dir, basename(p)));
// FILL=<n> adds n small JPEGs beside the photos (hard links to one file, sorted after them): the
// open folder's size is the other thing an empty run hides. Oli works in a 22,000-photo folder.
// FILL_REAL=1 links the given photos instead, round robin, so every frame has a real thumbnail
// (a long-session memory soak, `soak`, needs thumbnails of a real size).
if (Number(process.env.FILL) > 0 && process.env.FILL_REAL) {
  const sources = photo.split(',').map(p => join(dir, basename(p)));
  for (let i = 0; i < Number(process.env.FILL); i++) {
    const from = sources[i % sources.length];
    await link(from, join(dir, `zz-fill-${String(i).padStart(5, '0')}${from.slice(from.lastIndexOf('.'))}`));
  }
} else if (Number(process.env.FILL) > 0) {
  const tile = join(dir, 'zz-fill-00000.jpg');
  await promisify(execFile)('sips', ['-s', 'format', 'jpeg', '-Z', '64', new URL('../../public/brand/logo-tile.png', import.meta.url).pathname, '--out', tile]);
  for (let i = 1; i < Number(process.env.FILL); i++) await link(tile, join(dir, `zz-fill-${String(i).padStart(5, '0')}.jpg`));
}
// Its own port, so it can run beside a `tauri dev` already open on 1420.
if (process.env.CATALOG) {
  const support = join(homedir(), 'Library/Application Support');
  const to = join(support, 'app.emulsion.slider-perf');
  await mkdir(to, { recursive: true });
  for (const f of ['library.db', 'library.db-wal', 'library.db-shm']) await rm(join(to, f), { force: true });
  if (process.env.CATALOG !== 'empty') {
    const from = process.env.CATALOG === 'real' ? join(support, 'app.emulsion.desktop/library.db') : resolve(process.env.CATALOG);
    // A consistent copy even while the app has the catalog open.
    await promisify(execFile)('sqlite3', [`file:${from}?mode=ro`, `.backup '${join(to, 'library.db')}'`]);
  }
}
const port = process.env.PERF_PORT ?? '1430';
// DIST=<dir> serves an interface already built there (`VITE_PERF=<which> vite build`), e.g. an
// older commit's, against today's Rust: how a slowdown is bisected to the commit that made it.
const packaged = process.env.PACKAGED;
const out = (process.env.PROD || packaged) && !process.env.DIST && !process.env.PERF_BINARY ? await mkdtemp(join(tmpdir(), 'emulsion-perf-dist-')) : null;
const serve = process.env.DIST
  ? `npx vite preview --outDir ${process.env.DIST} --port ${port} --strictPort`
  : out
  ? `npx vite build --logLevel warn --outDir ${out} --emptyOutDir && npx vite preview --outDir ${out} --port ${port} --strictPort`
  : `npx vite --port ${port} --strictPort`;
const config = JSON.stringify({ identifier: 'app.emulsion.slider-perf', build: { devUrl: `http://localhost:${port}`, beforeDevCommand: serve } });
const env = { ...process.env, VITE_PERF: which, EMULSION_OPEN_FOLDER: dir };
let command = 'npx', args = ['tauri', 'dev', '--config', config];
if (process.env.PERF_BINARY) {
  command = resolve(process.env.PERF_BINARY);
  args = [];
} else if (packaged) {
  const run = promisify(execFile);
  if (out) await run('npx', ['vite', 'build', '--logLevel', 'warn', '--outDir', out, '--emptyOutDir'], { env });
  const bundleConfig = JSON.stringify({ identifier: 'app.emulsion.slider-perf', build: { frontendDist: resolve(process.env.DIST ?? out), beforeBuildCommand: '' } });
  console.log(`Building ${packaged === 'debug' ? 'debug' : 'release'} app with bundled assets and release CSP (isolated perf catalog)`);
  await run('npx', ['tauri', 'build', '--no-bundle', ...(packaged === 'debug' ? ['--debug'] : []), '--config', bundleConfig], { env, maxBuffer: 8 * 1024 * 1024 });
  command = resolve(`src-tauri/target/${packaged === 'debug' ? 'debug' : 'release'}/emulsion`);
  args = [];
}
// PERF_FOOTPRINT=1 samples the memory macOS charges this run's web process every 500 ms: WebKit
// kills it and reloads the page above 8192 MB (issue #3), and that total includes the GPU
// memory WebGL uses, which the engine's own texture count only estimates. The web process isn't
// a child of the app, so it is the WebContent process that appeared after the app started.
const webContents = async () => (await promisify(execFile)('pgrep', ['-f', 'com.apple.WebKit.WebContent']).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean).map(Number);
const before = new Set(process.env.PERF_FOOTPRINT ? await webContents() : []);
const footprints = [];
let footprintTimer;
if (process.env.PERF_FOOTPRINT) {
  const t0 = Date.now();
  let watched = null;
  footprintTimer = setInterval(async () => {
    const ours = (await webContents()).filter(p => !before.has(p));
    if (watched && !ours.includes(watched)) { console.log(`FOOTPRINT web process ${watched} is gone (killed or reloaded) at ${((Date.now() - t0) / 1000).toFixed(1)} s`); watched = null; }
    for (const pid of ours) {
      const text = (await promisify(execFile)('footprint', ['-p', String(pid)]).catch(() => ({ stdout: '' }))).stdout;
      const total = text.match(/Footprint: (\d+) MB/), graphics = text.match(/^\s*(\d+(?:\.\d+)?) (MB|GB|KB)\s.*Owned physical footprint \(unmapped\) \(graphics\)/m);
      if (!total) continue;
      const mb = Number(total[1]), gfx = graphics ? Number(graphics[1]) * ({ GB: 1024, MB: 1, KB: 1 / 1024 })[graphics[2]] : null;
      if (mb < 200) continue; // a spare web process, not the page
      if (watched !== pid) console.log(`FOOTPRINT watching web process ${pid}`);
      watched = pid;
      // WebKit's own split of the rest: its allocator (JS objects and the page) and the
      // Gigacage (ArrayBuffer contents).
      const category = (name) => { const m = text.match(new RegExp(`^\\s*(\\d+(?:\\.\\d+)?) (MB|GB|KB|B)\\s.*\\s${name}$`, 'm')); return m ? Math.round(Number(m[1]) * ({ GB: 1024, MB: 1, KB: 1 / 1024, B: 0 })[m[2]]) : null; };
      footprints.push({ at: Date.now(), pid, mb, gfx: gfx === null ? null : Math.round(gfx), mallocMB: category('WebKit malloc'), gigacageMB: category('JS VM Gigacage') });
    }
  }, 500);
}
const child = spawn(command, args, {
  cwd: new URL('../..', import.meta.url).pathname, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env,
});
if (which.split(',').includes('zoomtrace')) console.log(`PERF-APP-PID ${child.pid}`);
// The photo's budget while a control is dragged (Oli, 2026-11-10: the controls must pass their own
// bar below; the applied change over the photo aims for 40 fps), and no freeze over 50 ms.
const FPS = Number(process.env.PERF_FPS ?? 40), FREEZE = Number(process.env.PERF_FREEZE ?? 50);
// The controls' own budget, apart from the photo's (Oli, 2026-11-04: sliders and knobs never
// below 60 fps, even when the photo drops to 30): screen frames on the main thread at 60 Hz,
// no frame longer than 25 ms (one dropped), and no frame showing an older value than was input.
const UI_FPS = Number(process.env.PERF_UI_FPS ?? 58), UI_GAP = Number(process.env.PERF_UI_GAP ?? 25);
function report(r) {
  // Pair each step the driver marked (`marks`: label and wall time) with the web process's
  // footprint sampled nearest after it.
  if (footprints.length) {
    for (const m of r.marks ?? []) {
      const f = footprints.find(s => s.at >= m.at) ?? footprints[footprints.length - 1];
      Object.assign(m, { footprintMB: f.mb, graphicsMB: f.gfx, mallocMB: f.mallocMB, gigacageMB: f.gigacageMB });
    }
    const peak = footprints.reduce((a, b) => (b.mb > a.mb ? b : a));
    r.footprint = { peakMB: peak.mb, peakGraphicsMB: peak.gfx, samples: footprints.length };
    console.log(`FOOTPRINT peak ${peak.mb} MB (graphics ${peak.gfx} MB) of WebKit's 8192 MB limit`);
  }
  console.log(JSON.stringify(r, null, 1));
  if (r.error) return 1;
  // Cold Z → sharp frame budget, independent of the slider throughput checks.
  const sharpBudget = Number(process.env.PERF_SHARP_MS ?? 1000);
  const detail = r.zoomDetail;
  if (detail) {
    const ok = detail.sharpMs != null && detail.sharpMs <= sharpBudget;
    if ('resolutionMs' in detail) console.log(`zoomResolution: ${detail.resolutionMs ?? 'timed out'} ms to visible resolution`);
    console.log(`${ok ? 'PASS' : 'FAIL'} zoomDetail: ${detail.sharpMs ?? 'timed out'} ms to sharp detail (budget ${sharpBudget} ms)`);
  }
  const opened = r.initialOpen;
  const openBudget = Number(process.env.PERF_OPEN_MS ?? 1000);
  if (opened && 'resolutionMs' in opened) console.log(`openResolution: ${opened.resolutionMs ?? 'timed out'} ms to visible resolution`);
  if (opened) console.log(`${opened.sharpMs != null && opened.sharpMs <= openBudget ? 'PASS' : 'FAIL'} initialOpen: ${opened.sharpMs ?? 'timed out'} ms to sharp Fit (budget ${openBudget} ms)`);
  let bad = opened && (opened.sharpMs == null || opened.sharpMs > openBudget) ? 1 : 0;
  bad += detail && (detail.sharpMs == null || detail.sharpMs > sharpBudget) ? 1 : 0;
  const panBudget = Number(process.env.PERF_PAN_MS ?? 500);
  for (const pan of r.panDetail ?? []) {
    const ok = pan.valid !== false && pan.sharpMs != null && pan.sharpMs <= panBudget;
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} pan ${pan.name}${pan.valid === false ? ' (window lost focus)' : ''}: ${pan.sharpMs ?? 'timed out'} ms to sharp detail (budget ${panBudget} ms), ${pan.motionFps ?? '?'} fps during motion`);
  }
  for (const stop of r.zoomStops ?? []) {
    const ok = stop.valid && stop.sharpMs != null && stop.sharpMs <= sharpBudget;
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} zoom stop ${stop.scale}: ${stop.sharpMs ?? 'timed out'} ms to sharp detail${stop.valid ? '' : ' (invalid sample)'} (budget ${sharpBudget} ms)`);
  }
  for (const [k, v] of Object.entries(r)) {
    if (!v || typeof v !== 'object' || !('fps' in v)) continue;
    if (v.valid === false) {
      bad++;
      console.log(`INVALID ${k}: input interrupted (${v.interruptions.join(', ')})`);
      continue;
    }
    const ok = v.fps >= FPS && v.screenGapMax <= FREEZE;
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${k}: ${v.fps} fps, GPU ${v.gpuFrameMs} ms/frame, latency ${v.latencyMs} ms, worst freeze ${v.screenGapMax} ms`);
    const ui = v.ui;
    if (ui) {
      const uiOk = ui.fps >= UI_FPS && ui.gapMax <= UI_GAP && !ui.staleFrames;
      if (!uiOk) bad++;
      console.log(`${uiOk ? 'PASS' : 'FAIL'} ${k} controls: ${ui.fps} fps, worst frame ${ui.gapMax} ms, ${ui.staleFrames} stale frames, main thread blocked up to ${ui.mainBlockMax} ms (${ui.mainLongMsPerSec} ms/s in long tasks), engine on it ${ui.engineMainMsPerSec} ms/s`);
    }
  }
  return bad ? 1 : 0;
}
let done = false;
let focusTimer;
const finish = (code) => {
  if (done) return;
  done = true;
  clearInterval(focusTimer);
  clearInterval(footprintTimer);
  try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
  setTimeout(() => process.exit(code), 500);
};
// The production build has to finish before the window opens.
if (out) console.log(`Production build: ${out}`);
const timer = setTimeout(() => { console.log(`FAIL: timed out\n${log.slice(-3000)}`); finish(1); }, Number(limit) * 1000);
let buf = '', log = '';
// Development binaries may open behind an existing app. Focus this run's process,
// never another Emulsion window, before the driver starts timing.
const focus = () => {
  if (process.platform !== 'darwin') return;
  execFile('ps', ['-axo', 'pid=,pgid=,comm='], (error, output) => {
    if (error) return;
    const app = output.split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/))
      .find(m => m && Number(m[2]) === child.pid && m[3].endsWith('/emulsion'));
    if (app) execFile('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${Number(app[1])}) to true`], () => {});
  });
};
const scan = (chunk) => {
  buf += chunk; log += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (line.includes('[webview:error]')) console.error(line);
    // Cues for a recorder running beside the app (tools/perf/trace.mjs).
    const cue = line.match(/PERF-TRACE-[A-Z]+/);
    if (cue) console.log(cue[0]);
    if (cue?.[0] === 'PERF-TRACE-FOCUS') focus();
    const m = line.match(/\[webview:info\] PERF (.*)$/);
    if (m) { clearTimeout(timer); finish(report(JSON.parse(m[1]))); }
  }
};
// Opt in for unattended visible-window measurements; macOS suspends covered webviews.
if (process.env.PERF_KEEP_FOCUS === '1') focusTimer = setInterval(focus, 750);
child.stdout.on('data', scan);
child.stderr.on('data', scan);
child.on('exit', (code) => { if (!done) { console.log(`FAIL: app exited ${code}\n${log.slice(-3000)}`); finish(1); } });
