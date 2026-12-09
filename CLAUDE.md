# Emulsion

A desktop app that develops photos (RAW and ordinary) through film stock looks: Tauri with a Rust core (folders, LibRaw decoding, sidecars, export) and a React interface whose image pipeline runs on the GPU in WebGL2 GLSL.

**Start every session by reading `/Users/oli/Dev/emulsion/HANDOFF.md`**: what just shipped, what is in progress, and the next tasks. **End every session by rewriting it.** It is local working notes for Oli and the agents, not tracked by git (it is in `.gitignore`), so there is one copy: always use that absolute path, also from a worktree, and never commit it.

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before touching the pipeline, a stage, white balance, RAW decoding or the probe. Read [docs/PORTING.md](docs/PORTING.md) before bringing in code or maths from darktable, RawTherapee or a paper.

## Working with Oli

- **Changes go through pull requests**, so the community can see what changed and why. Start each task on its own branch from an up-to-date `main` (a worktree when other agents are working in this checkout). Commit only when Oli says "commit". When he says "push", push the branch and open a pull request with `gh pr create`, filling in `.github/pull_request_template.md`, and link any issue it fixes ("Fixes #12"). Merge only when Oli says "merge", as a squash merge (`gh pr merge --squash --delete-branch`), then update `main` locally. Write commit messages and PR descriptions that explain what changed and why; commits end with the Co-Authored-By line. Don't commit straight to `main` unless Oli asks for it.
- Image processing comes from established open-source tools (see the next rule), ported with credit: upstream copyright lines in the file header, the commit hash, and a `NOTICE.md` entry. Methods from papers are implemented from the paper and credited in `NOTICE.md`.
- **Port the community's best, and stay true to it.** For each job (tones, clarity, sharpening, demosaicing...) use the open-source implementation the photo community regards as the best for it: darktable by default, RawTherapee (or ART) where it is the stronger tool, as with its capture sharpening (RL deconvolution) and wavelet levels. Say which you picked and why. Follow the chosen code, its presets and its curve shapes; mapping a slider onto upstream parameters is fine.
- **Deviate where upstream falls short, and show it.** A deviation is fine without asking first when it rests on a source (spektrafilm, a paper, a standard, measured data) or on a measured shortfall: a comparison of the open-source candidates against an agreed target shows the best one can't reach it (Shadows, December 2026: none got under Oli's p95 ΔE 3). Keep the upstream, change only the part that falls short, take the change from a published method where one exists, and keep any fitted values few and named. Record what deviates, why and the evidence in the file header and `NOTICE.md`, and tell Oli. Retuning by eye, with neither a source nor a measured shortfall, still needs his OK. A closed-source raw developer used as a reference is a target to measure against; the design stays ours, so leave out its code, constants and formulas, including a formula recovered by fitting many free values to its output.
- Halation defaults to 0 on every stock. Grain defaults to 0; built-in recipes are the exception and apply their published Grain Effect and size. Emulsion Standard (the neutral rendering, first in the Emulsion collection) is the default for new edits and unedited RAWs. Unedited JPEGs and other ordinary photos open as Neutral with no sharpening, since they are already developed (`uneditedRecipe`); saved edits without a look still open as Neutral.
- When a change can't be checked headlessly (mouse, trackpad, keyboard, menus), say so and list what Oli should try.

## How a pipeline change is made

Every engine stage has a TypeScript reference with unit tests (`src/engine/*.ts`) and a GLSL twin (`src/engine/shaders/stages/*.glsl`). A change is done when:

1. the reference and its tests pass (`npm test`),
2. the GLSL matches the reference on the GPU, checked with the probe (below),
3. `npm run check` passes (typecheck, tests, build, `cargo test`).

### The probe (GPU checks without the app)

`tools/probe/main.ts` runs stages alone over test values and compares with the references, renders through the whole engine, and can mount real UI components for screenshots. Build with `npm run probe`, then run it in headless Chrome from `file://` (a local HTTP server gets blocked on this Mac):

```sh
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless=new --user-data-dir="$(mktemp -d)" --use-angle=metal --enable-gpu --ignore-gpu-blocklist \
  --allow-file-access-from-files --virtual-time-budget=30000 --dump-dom "file://$PWD/tools/probe/dist/index.html"
```

Results are the JSON in `<pre id="result">`. Swap `--dump-dom` for `--screenshot=out.png --window-size=W,H` to look at the UI it mounts.

### Timing the real app

Headless Chrome understates what Oli feels: the app runs in WKWebView on his Retina screen. `node tools/perf/inapp.mjs <photo,...> [sliders,again,combo,zoom,zoom100,clicks|all]` starts a second dev app on port 1430 (beside his on 1420) on scratch copies of the photos, `src/dev/perfrun.ts` drives real slider drags and clicks in it, and it prints per-drag fps, GPU ms per frame, latency, the worst screen freeze, the passes per frame, and PASS/FAIL against 45 fps and 100 ms. A window opens on Oli's screen for ~30 s (it must stay visible). Each run records its scratch folder as an import in the library catalog.

### Reading a crash

`~/Library/Logs/app.emulsion.desktop/Emulsion.log` (Help › Show Log in Finder). Each interface error there comes with its stack, React component stack, the calls still waiting on Rust, and the last steps from the action trail (`src/backend/trail.ts`: clicks, keys, slider values, state changes, IPC; paths are replaced by session-local ids like `file#3.cr3`). A session that ended without quitting (killed for memory, crashed) has its last steps logged at the next launch. `node tools/diagnostics/symbolicate.mjs [log] [--maps dir]` maps minified frames back to source using the build's source maps (`sourcemaps/<build id>/` locally; for a release, the `-sourcemaps.tar.gz` on its GitHub release). App calls into Rust go through `src/backend/ipc.ts`, not `@tauri-apps/api/core`.

## Running

Whenever you make a change, ensure the project's dev server is running before handing back to Oli, including after documentation or configuration changes. Reuse a running instance; otherwise start `npm run tauri dev` with the Cargo environment loaded, verify the dev server responds and the desktop app launches, and leave it running. Include the dev URL in your handoff.

`source ~/.cargo/env` before cargo or `npm run tauri dev` (Rust is installed with rustup). The dev app relaunches itself when Rust changes (the open folder has to be reopened) and hot-reloads the interface; after engine or shader changes, Oli presses Cmd+R in the window.

## Gotchas that have cost time

- **Texture units:** creating or uploading a WebGL texture binds it into the active unit and can replace a shader's input. Make textures after `Gpu.scratch()` (unit 7), and bind each pass's inputs just before its draw. The develop pass samples 0-6 and 8-15 (5 Film structure, 11 the look's 3D LUT, 12 haze removal, 13 the masks' Glow, 14 and 15 the colour and haze split maps): all 16 samplers a fragment shader may have, so a new input has to replace one (the point curve became uniforms to free unit 5). Unit 7 holds the mask stack (a `sampler2DArray`: brushes, refined masks, AI objects) only during masked draws. Two samplers of different types on one unit make the draw fail with INVALID_OPERATION, silently unless you check `gl.getError()`.
- **macOS menu:** Tauri's default Edit menu takes Cmd+Z, Cmd+Shift+Z and Cmd+A before the webview sees them. The app builds its own menu bar in `src/ui/appmenu.ts` (Tauri's JS menu API), whose items all go through `menuAction` in `App.tsx`. A key the page handles with `preventDefault` doesn't reach the menu; one it lets through fires the menu item too, so record it in `keyClipboard` to drop the repeat.
- **GLSL:** `shared` is reserved. JSX attribute strings don't process escapes; use `{'...'}`.
- **`isnan`/`isinf` in GLSL:** on ANGLE's Metal backend a single `isnan` in the develop shader made the whole pass ~2.7× slower (28 → 10.5 ms at 1800 × 1200). Avoid them in per-pixel shaders; prevent the NaN instead. `tools/browser-tests/develop-cost.ts` (`only`, `combo`, `stub` queries) times shader variants.
- **Float precision:** `pow(1 - k, n)` for tiny k loses precision in 32-bit floats; use a series for ln(1 - k).
- **OpenMP (LibRaw):** the static libomp shuts down when its last root thread exits, and tokio's blocking threads exit when idle, so call `raw::openmp_root()` before any new LibRaw entry point.
- **JPEG XL DNGs** (Apple ProRAW 48 MP on iOS 26, DxO PureRAW 6) decode through our edit to LibRaw's placeholder loader and `jxl.rs`; a LibRaw update must keep that edit. A JPEG XL DNG that still fails says so and is edited through its embedded preview.
