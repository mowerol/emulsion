# spektrabake

The Film stage's bake tool ([plan](../../docs/plans/film-stage.md)). It compiles darktable's spektrafilm engine (`spektra_sim.c`, `spektra_core.c`) unmodified, pinned at darktable `c247126`, with the official data pack 0.3.3, and runs it with the darktable module's default parameters.

```sh
brew install json-glib pkgconf      # once
tools/spektrabake/build.sh          # fetches the pinned sources and pack into .cache, builds .cache/spektrabake
B=tools/spektrabake/.cache
$B/spektrabake bake  $B/pack kodak_gold_200 $B/out/kodak_gold_200      # the original .film file, checked against the engine
$B/spektrabake fixture $B/pack kodak_gold_200 out.json [push]          # scene colours and darktable's print, for the tests
$B/spektrabake render $B/pack kodak_gold_200 in.f32 W H out.f32 [--pixel-um X] [--no-couplers] [--no-spread] [--scatter]
node tools/spektrabake/mtf.mjs kodak_portra_400 6                     # modulation transfer through the chain
node tools/spektrabake/photo.mjs <payload.bin> kodak_gold_200 0.5 0.5 <out dir>   # 1:1 crop of a RAW, four configurations
node tools/spektrabake/bake-v2.mjs                                 # corrected slide scans and denser cinema tables
node tools/spektrabake/parity-fixture.mjs                          # independent image references (all 22 stocks)
```

**What a `.film` file holds** (parsed by `src/engine/film.ts`): a JSON header (the film's density curves, coupler matrix and Langmuir factors, the coupler spread and the film's scatter, from `sf_sim_gpu_export`), then two 65³ × RGB lattices in half floats (r fastest): A, scene light (each channel log2-encoded over −18…+6 stops) to film log exposure (`sf_sim_expose` + `sf_sim_lograw`); B, film density to the finished print, sRGB-encoded linear Rec.2020 (`sf_sim_print_expose`, `print_develop`, `scan`; a slide's B scans the film directly).

So the Film stage per pixel is `B(curvesBefore(e − corr))` with `e = A(shaper(rgb))` and `corr = M · Langmuir(curvesNorm(e))`; Film edges adds the correction's spread (20 µm plus a 3 % 200 µm tail).

Everything in `.cache` is downloaded or generated, and is git-ignored. The data and anything baked from it is CC BY-SA 4.0 with the spektrafilm preamble.

Processing 2 follows the pinned darktable module's order: expose → optional camera
diffusion → scatter and halation → log exposure → spatial DIR inhibition → film
development → paper exposure/development (negatives) → spectral scan → scanner
unsharp mask (0.7 px, amount 0.7). Grain is disabled in the reference; Emulsion's
grain runs afterward. Unexposed controls retain darktable defaults: highlight
boost, glare and print diffusion off. Halation stays off by Emulsion's existing
default, with the selected film's own coefficients when enabled.

`render-v2` selects darktable's automatic slide scan normalization. It accepts
`--scanner`, `--halation <0–8>`, `--glow <filter grade>`, `--family <0–3>` and
`--origin-x/--origin-y`, in addition to the original render options. `bake-v2`
records the scan correction in its metadata. `SPEKTRA_GRID=97 build.sh` builds the
denser cinema bake; `bake-v2.mjs` builds both resolutions automatically.

The image references contain ramps, saturated colour edges and alternating fine
detail. All 22 stocks are checked with and without camera diffusion/halation,
including scanner sharpening; six further cases cover 6 µm pixels, nonzero
region origins and every diffusion family. CPU tests and native WebKit compare
against these independent C results, not an image rendered by the port itself:

```sh
npm test -- --run src/engine/filmrender.test.ts
node tools/browser-tests/webkit.mjs film-parity
node tools/browser-tests/webkit.mjs film-pipeline
node tools/browser-tests/webkit.mjs film-tiles
node tools/browser-tests/webkit.mjs film-region
node tools/browser-tests/webkit.mjs film-speed
```

The 50 image cases differ from the C reference by at most 2.07 encoded 8-bit
steps, with per-case mean below 0.08. The enforced limits are 2.2 maximum and
0.3 mean; the remaining error is table interpolation/half-float storage plus
floating-point evaluation. The native GPU also matches the TypeScript renderer
within 0.014 of a step in these cases. This is measured numerical parity with a
fixed configuration, not bitwise equality or independent validation of the film
profiles against physical stock.

Full renders, exports and settled previews run the complete calculation. During
upstream slider drags, a cached log-exposure change holds the spatial/development
effect while the current scene is still exposed and developed. That live view
is marked inexact; releasing the slider rebuilds the full film and scanner
result. The existing grain implementation is unchanged.
