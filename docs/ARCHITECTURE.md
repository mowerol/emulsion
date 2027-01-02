# Architecture

Emulsion has two halves. The Rust core (`src-tauri/`) owns the file system: it scans folders, decodes photos, caches thumbnails, reads and writes sidecars, and encodes exports. The webview (`src/`) owns the interface and the image pipeline, which runs on the GPU through WebGL2.

```
 Rust core (src-tauri/src)                    Webview (src)
 ─────────────────────────                    ─────────────
 library.rs   scan_folder ──── entries ─────▶ library/store.ts   folder, photos, recipes, selection
 thumbs.rs    thumbnail   ──── JPEG bytes ──▶ library/thumbs.ts  grid and filmstrip thumbnails
 decode.rs    load_image  ──── RGBA half ───▶ engine/            develop on the GPU
 edit_store.rs write_sidecar ◀─ recipe JSON ── library/sidecars.ts (debounced)
 export.rs    write_export  ◀─ RGBA8 pixels ─ library/export.ts
```

## The film pipeline

### Colour

- **Working space:** scene-linear Rec.2020, the same choice darktable makes. Everything up to the tone stage happens in scene light, where light adds and multiplies physically.
- **Input:** ordinary photos are display-referred, so the input stage expands them into scene light with the inverse of the neutral tone curve. This guarantees that a photo with no look applied (or with Compare held) renders back exactly as it came in. RAW files arrive already scene-linear (input mode 2) and skip the expansion.
- **Output:** the tone stage produces a display-encoded print in Rec.2020 primaries; grain is added to its lightness, then the output stage converts it to sRGB and the scanner works on the display image, like a real scan.

Input modes (`engine/params.ts`, `InputMode`):

| Mode | Meaning | Used for |
| --- | --- | --- |
| 0 | Linear light, sRGB primaries, display-referred | Decoded JPEG, PNG, TIFF, WebP, converted from their embedded ICC profile to sRGB (`decode::to_srgb`, moxcms) after resizing; CMYK uses the decoder's naive conversion and float images are taken as linear sRGB |
| 1 | sRGB-encoded, display-referred | 8-bit thumbnails in the browser |
| 2 | Scene-linear Rec.2020 | Decoded RAW |

### Stages

Remove colour fringes (`recipe.rawCa`, Bayer RAWs, off unless switched on) works in the decode: `native/cacorrect.cpp` measures how far red and blue sit from green across the frame and resamples them on the mosaic, before LibRaw demosaics it. Each colour's correction is kept only when it clearly lines the colour up better towards the corners. With NoiseTamer the shifts are measured on the denoised mosaic and applied to the original too (`noise_cache.rs`). `decodeOf` carries it as `+raw-ca` in every decode cache key, and the camera metadata's `rawCa` says whether the photo was corrected; the engine then leaves the lens profile's colour alignment out.

RAW sources first pass through cached embedded lens correction (`engine/lenscorrection.ts`, `lenscorrect.frag.glsl`), after capture sharpening but before all analysis maps and creative edits. Rust's bounded TIFF/maker-note reader supplies Fuji/Sony/Olympus/Panasonic/DNG profiles (Panasonic: distortion only, from the RW2's DistortionInfo) in the decoder payload. The pass recovers white-balanced camera RGB with the decoder's matrix, applies source-space vignette gain and per-channel radial bilinear resampling, then returns to Rec.2020. RAW working values retain their sign until after this pass so camera channels can be reconstructed. The correction is on by default, independently switchable per photo; DNG's combined warp has one switch/strength as upstream. Camera JPEG previews are never corrected twice: edited RAW thumbnails and stock previews decode a small RAW instead.

Sony geometry/CA and vignetting have independent 2–16-point counts. The ZV-1 records 11 geometry/CA points and 16 vignette points; the reader retains both complete tables and the spline builder uses each table's own count in darktable's knot convention. This is an agreed extension to the pinned upstream reader's matching-count requirement. The GPU already carries separate knot arrays and counts, so preview and export share the same model without changing the shader or correction formulas.

The camera's standard colour matrix forms the base rendering, as darktable's input
color profile does by default; Emulsion has no DCP or ICC camera profiles. RAW
sources carry a camera metadata block (payload flag 4, available with or without
flag 2 lens data): make/model, the camera-to-working matrix, as-shot camera
neutral, existing exposure gain, and where the matrix came from (`colour`).
The matrix is chosen as darktable does (`colour_matrix` in `raw.rs`): a DNG's
own, else darktable's for the exact model (rawspeed's `cameras.xml`, generated
into `rawspeed_cameras.rs` by `tools/rawspeed/generate.py`), else LibRaw's table,
which matches models by prefix (an unknown ILCE-7RM6 took the 2013 ILCE-7R's).
With none, camera RGB is treated as Rec.2020 and the Develop panel shows a colour warning at its top.

Where LibRaw has no size for a camera it keeps the whole sensor readout; for a
Sony ARW that includes black padding. The shim's `emu_open` then asks Rust
(`emu_camera_crop`) for rawspeed's crop, set before unpack so every decode path
(preview, full, mosaic, info) agrees: lossless ARWs (compression 7) are cut to
SonyRawImageSize (0x7038) with no further crop, as `ArwDecoder` does; other ARWs
take the `cameras.xml` crop (`RawDecoder::setMetaData`). Cameras LibRaw sizes
are untouched, so their saved edits keep their framing. The neutral sigmoid renders the base print;
the optional film LUT is applied to it. Amount zero returns the same base. New
photos use LUT None and the Straight scanner. Sidecars from before 2026-11-10 may
hold `profile`/`autoProfile` (the retired DCP choice); `normalizeRecipe` drops them.

Each stage is one GLSL file in `src/engine/shaders/stages/`, included into `develop.frag.glsl` in this order. Its parameters come from the recipe through `engine/params.ts`.

| Stage | File | Domain | What it does | Planned replacement |
| --- | --- | --- | --- | --- |
| Capture sharpening | `cs.frag.glsl` (own passes) | scene | Capture (RAWs only): RawTherapee's capture sharpening deconvolves the source's luminance before anything else; the result replaces the source for every later pass. **Ported from RawTherapee** | |
| Retouch | `engine/retouch.ts` (CPU) | scene | Clone and heal spots: darktable's retouch module and heal.c, run on the CPU over the rectangle the spots touch (`Engine.retouched`: a copy of the source, the rectangle read back, retouched, written back), after lens correction and the profile's early pass and before haze removal (darktable runs it after haze removal; agreed deviation). The result replaces the source for every later pass, kept until the spots or the source change. Spots are in source coordinates (`recipe.retouch`, `film/retouch.ts`). Heal solves heal.c's equation to convergence with multigrid-preconditioned conjugate gradients (`engine/heal.ts`, compiled to SIMD WebAssembly as `heal.wasm`) instead of darktable's ≤ 2000 SOR sweeps (agreed deviation, #31). Interactive views retouch in a worker; a zoomed-in region with nothing of its own yet shows the whole photo's retouch scaled into its spots (`retouchstand.frag`) until the worker's full-size result arrives. **Ported from darktable retouch** | |
| Film structure | `engine/filmdevgpu.ts`, `filmdev.frag.glsl` | scene, then the film's input | Film version 2 (new edits): tap 15 writes the light the film stage sees, after every scene adjustment; `FilmDevGpu` (`structure`) makes Film softness and Film edges' change to it (on a stock in darktable's order on the layers: softness scatters their raw exposure, edges change its log, and the result returns to light by inverting lattice A, so its per-pixel couplers develop darktable's spatial result; `filmdev.ts` `filmStructureLight`; the inversion (`exposedFor`) judges its Jacobian singular relative to its size and then steps along grey, since a black and white film's three layers are one and an absolute test let float rounding through as white and black dots, and it moves at most a decade per step (`MAX_STEP`), since at Fit the Lanczos3 source (`fitSource`) undershoots below zero beside hard edges and an unbounded step from no light ran to infinity on the GPU, as white chips along edges), and the develop pass adds the change before the film or profile (unit 5, `uFilmStructure`). Kept per lane by its input and everything before the film (`BEFORE_FILM`); a live drag holds it, and a Film structure drag scales it (its change is close to proportional to the amount). Version 1 (saved edits) keeps the original source replacement below. One slider, 0–100 (100 the film's own), drives Film softness and Film edges together, as they always occur in film (`filmStructureOf`; a pair saved when they were two 0–200 sliders and not expressible as one value is kept in `filmEdges`/`filmSoftness` and renders as saved until the slider moves). Film softness (darktable spektrafilm's in-emulsion scatter, `sf_halation` stage 1, per-channel Gaussians on a 36 mm frame; 0–100 its scatter amount, 100–200 its scatter size to 2×) and Film edges (0–200, 100 the film's own) (the spatial part of its DIR couplers: the correction each pixel releases through a film's LUT A and density curve, minus its 20 µm + 3 % 200 µm spread, as a log exposure change per channel, solved on a film stock so its own per-pixel couplers land on darktable's spatial result) replace a RAW's source after retouch, from the light that exposes the film (white balance and Exposure). A look that is not a film stock takes Portra 400's data (`FILM_REFERENCE`). Kept until the input or settings change; Exposure and white balance drags reuse it and the settle remakes it. The spread's wide components run on a box-downsampled pyramid (`componentPlan`). References `engine/scatter.ts`, `engine/filmdev.ts` (deviations there); probe `?filmdev`. **Ported from darktable spektrafilm** |
| Input | `input.glsl` | scene | Bring any source into scene-linear Rec.2020 | |
| Sharpen | `optics.glsl` | scene | Scanner sharpness, a log-domain unsharp mask | |
| Dehaze | `dehaze.glsl` | scene | darktable's haze removal: (x − A0) / t + A0 with the transmission t from its guided filter (`dehazegf.frag.glsl`) and the ambient light A0 measured per photo; see Haze removal below. **Ported from darktable haze removal** | |
| Exposure | `exposure.glsl` | scene | White balance (CAT16 from the as-shot white to the chosen one, **ported from darktable**), exposure, and legacy black level (Blacks below zero, as darktable's exposure module) | |
| Masks (exposure) | `masks.glsl` | scene | Each mask's exposure and white balance, blended in by its value: darktable's drawn masks (gradient and ellipse evaluated per source pixel at the top of the pass, `computeMasks`; brushes read from layer 0 of the mask stack, a half-float texture array (`maskstack.ts`) that `BrushGpu` draws into with `brush.vert/frag.glsl` and the engine binds to unit 7 just before each masked draw), times darktable's blendif ranges on JzCzhz at this instance's input (`maskAt`). A mask with Refine settings is instead read from its channel in layers 1–2, which `MaskRefineGpu` fills (darktable's blur, guided-filter feathering and mask tone curve, `maskrefine.frag.glsl`) from a tap of this instance's input (`uTap` 6). AI objects (darktable's pixel masks, `film/objectmask.ts`) are resampled by `ObjectGpu` (`object.frag.glsl`) into the stack's layers after all of those (from layer 0 when nothing else needs the stack; `uMaskObjectLayer`), one channel each, at most 8. The value is kept and reused by the mask's later instances (darktable's raster mask). **Ported from darktable masks** (see [masks plan](plans/masks.md)) | |
| Tone equalizer | `toneequalizer.glsl` | scene | Shadows (processing 3): a local lift before the look: darktable's tone equalizer bands read at an edge-aware base of log luminance (darktable's local Laplacian set to remove detail, made on a 768 px map from the tone equalizer map's .b and brought to full size by a guided filter's coefficients below the atlas's tiles), as one gain on the sRGB-encoded channels; the slider scales the bands (`shadowllf.ts`, `shadowmap.ts`). Highlights (processing 3, negative values) pulls bright areas down through the same base and stage (`stageLocalTone`), its bands at and above grey solved with Shadows' as one instance (`highlightllf.ts`). Whites (processing 3, both signs) adds band values on the top stops to the same instance (`whitellf.ts`), read after Highlights' change; raising keeps colour in the neutral print (`whiteKeepColour`). Adaptive global Shadows (processing 2, and negative Shadows)/Highlights and the negative black endpoint, using the whole photo's measured brightness ranges and darktable's edge-aware brightness map. Legacy Highlights retain darktable's compress-preset band mapping. The guided filter is **ported from darktable tone equalizer**; adaptive range selection, curve fitting and negative black offsets are Emulsion policy (`adaptivetone.ts`). Positive Blacks uses the tone stage: legacy adjusts its black target, while adaptive lowers contrast inside encoded 0–60/255, retaining true black. | |
| Masks (tone equalizer) | `masks.glsl` | scene | Each mask's Highlights retains the legacy band mapping: a second tone equalizer instance after the photo's own, with its own brightness map made from its own input (the scene after the photo's instance and the earlier masked ones), blended in by the mask's value. The maps share unit 4 as an atlas, one tile per instance (tile 0 the photo's), built in order by `Engine.toneEqualizerMap` | |
| Texture | `texture.glsl` | scene | Texture: darktable's contrast equalizer (its "sharpen" preset, with darktable's mix as the slider) on CIE L*, from a map the `eq` passes make over the whole photo; keeps Lab a and b. The map is the change in L*: the photo's instance and then each mask's Texture, a masked instance on its own input, blended by the mask (`maskfold.frag.glsl`). **Ported from darktable contrast equalizer** | |
| Colour | `colorequal.glsl` | scene | Colour: hue, saturation and brightness for eight colours, red to magenta, from a map the `ce` passes make over the whole photo (darktable's two guided filters keep the changes even across an area and off greys). A custom look's HSL is a second instance before the photo's own (darktable's multiple instances: the photo's reads the look's output, `ce.frag` mode 7), scaled by the look's Amount like its colour balance instance (`film/creative.ts` `lookColorFor`); its output stays in the lane's sixth colour target while the photo's own HSL changes. Skipped when every value is 0. **Ported from darktable color equalizer** | |
| Grey mixer | `greymix.glsl` | scene | A black and white look's conversion to grey: darktable color calibration's grey tab on the path its monochrome presets take, grey = max(0, w · XYZ) on D50-adapted XYZ with the weights normalised to sum 1 (`ProfileSettings.grey`, darktable's own units), blended by the look's Amount; off without weights. It runs after the colour equalizer, so a look's (and the photo's) HSL brightness bands still act on colour as a filter would; darktable's default order has color calibration before the colour equalizer (agreed deviation). `engine/greymix.ts` is the reference. **Ported from darktable color calibration** | |
| Colour balance | `colorbalance.glsl` | scene | A saved creative profile's hidden instance first (`stageProfileColorBalance`, scaled by the profile's Amount; `film/creative.ts`), then the photo's own: contrast, vibrance, saturation and legacy Shadows plus the recipe's Colour Grading: four hue/chroma/luminance wheels, chroma/saturation/brilliance by tone, hue shift and mask/contrast fulcrums. Shared controls feed one instance; `film/grading.ts` normalises additional recipe fields. **Ported from darktable colour balance rgb** | |
| Masks (colour) | `masks.glsl` | scene | Each mask's colour balance instance (contrast, shadows, vibrance, saturation), after the photo's own, blended in by the value its exposure instance found | |
| Creative vignette | `lens.glsl` | scene | RawTherapee's post-crop vignette: scene-linear falloff to 2^-strength along cos⁴ (or, at a negative Amount, a rise along 1 − sin⁴ that brightens the corners), fitted to the crop (Amount -100 to 100 → -3 to 3 EV, feather and roundness at RawTherapee's 50); separate from embedded lens correction. **Ported from RawTherapee** (`engine/vignette.ts`) | |
| Optics | `optics.glsl` | scene | Halation and glow, added back from blurred highlights | |
| Masks (glow) | `masks.glsl` | scene | Each mask's Glow: a second spektrafilm diffusion instance after the photo's optics, with the photo's mapping and its own Glow size, mixing in its own field (`stageMaskGlow`), blended normally by the mask's value. Fields: see Halation and Glow below | |
| Profile tone | `tone.glsl`, `blacks.glsl` | scene to print | The neutral darktable sigmoid per channel (**ported from darktable sigmoid**), then Blacks (current processing): RawTherapee's Exposure Black on the finished linear print, one gain from 0.299/0.587/0.114 luminance so colours keep their ratios (**ported from RawTherapee**, `blacks.ts`). Earlier Blacks processing: legacy Whites and positive Blacks set display targets. Adaptive positive Blacks reuses the upstream sigmoid and inverse within encoded 0–60/255, reducing sigmoid contrast while anchoring both true black and the upper boundary; higher values stay unchanged. Adaptive positive Whites (processing 2) stretches the bright print around middle grey to a measured clipping point. | |
| Film | `film.glsl` | scene to print | (Scanner sharpening, below the table, adds its change to the scan here.) A film from the Spectral Film collection (`film/looks.ts` pack `film`: every film in darktable's spektrafilm pack, negatives on their own paper, slides scanned directly) renders the print itself in place of Profile tone: scene light through lattice A to the film's log exposure, the DIR coupler correction from the film's density (`sf_sim_develop_corr`, per pixel; their spread is Film edges), the film's density curve, then lattice B to the print (print exposure, paper and scan; a slide's B scans the film directly). Both lattices and the curves are one 3D texture on the look's unit (a film stock has no look LUT; the develop pass reads it through `uLutTex`, as a 17th sampler fails to link), baked from darktable's own engine by `tools/spektrabake` into `public/looks/film/*.film` (`engine/film.ts`, plan in [plans/film-stage.md](plans/film-stage.md)). Adaptive positive Whites processing 2 (its print stretch, `stagePrintWhites`) and Blacks (processing 3) act on the stock's print as they do on the camera profile's (`stageFilmPrint`, `film.ts` `filmPrintBlend`); spektrafilm has no such controls. Negative Whites processing 2 and Whites processing 3 (both signs) act on the scene before the film; legacy Whites and Blacks processing 2's positive toe stay inside the neutral sigmoid and have no effect on a stock. Amount blends with the Profile tone print. **Baked from darktable spektrafilm** |
| Look | `lut.glsl` | print | Optional creative LUT (a bundled pack's, or a custom look's: its own LUT file or the system look it refers to; `library/userlooks.ts`, `src-tauri/src/user_looks.rs`) on the base print, with Blend Normal or Colour (darktable's color blend mode, `engine/blend.ts`: the LUT's hue and saturation, the print's lightness): convert to sRGB, tetrahedral lookup, blend by Amount, return to print encoding. Never supplies the base rendering. **Ported from darktable lut3d** | |
| Clarity | `clarity.glsl` | print | Clarity: darktable's local laplacian filter (its local contrast module's clarity preset) on CIE lightness, from a map the `ll*` passes make over the whole photo; keeps Lab a and b. The map folds in each mask's Clarity the same way as Texture's. **Ported from darktable local contrast** | |
| Sharpening | `usm.glsl` | print | Sharpening and Radius: RawTherapee's unsharp mask; Masking: an edge mask from published methods (darktable's sharpen threshold on `sharpenVersion` 2 edits, RawTherapee's contrast mask before it). On CIE lightness of the finished print, from a map the `usm` passes make over the whole photo; keeps Lab a and b. Runs after Tone and Clarity, before grain. **Ported from RawTherapee sharpening** | |
| Grain | `grain.glsl` | print | Type Standard. Grain, Size (ISO), Mid-tones: darktable's grain on CIE lightness of the finished print, after Sharpening and before output: three octaves of simplex noise fitted to real grain scans, sized by film speed relative to the frame (pushing doubles the speed per stop), through darktable's paper response so it fades in shadows and highlights; away from 1:1 it averages 21 samples per pixel. **Ported from darktable grain** | |
| Film grain | `filmgrain*.frag.glsl` | display | Type Film. Amount (50 typical film's grain at this speed as a lab scans it, 100 twice it), Speed (ISO, with the Film speed menu), Softness: Newson et al.'s Boolean film grain model (IPOL 2017) over the finished frame's display luma, its own passes after the develop pass (see Passes); the frame is rendered from grains, keeping its colour. **Ported from the IPOL reference implementation**, its film baked and its filter evaluated on a grid | |
| Output | `output.glsl` | print to display | Rec.2020 to sRGB | Colour-managed output |
| Scanner | `scanner.glsl` | display | Levels, colour cast, contrast and saturation of the scan | |
| Curve | `curve.glsl` | display | Point curve: master, then red, green and blue, from a 256-step lookup table sampled in `film/curve.ts` (darktable's monotone spline); a saved profile's curve is composed in front of the photo's own into the same table (`composedCurveTable`). The table is a `vec4[256]` uniform read linearly between steps, not a texture, since the develop pass's 16 samplers are all in use | |
| Finish | `finish.glsl` | display | Dither | |

Spectral Film's `Recipe.filmVersion` selects its tables: absent keeps the original files for saved edits; 2 (new selections) reads `public/looks/film/v2` where it exists (`FILM_V2_TABLES` in `film/looks.ts`): five slide scans with darktable's automatic scanner black/white correction, and Vision3 200T/500T at 97³ instead of 65³. Version 2 tables are read at float32. Other stocks use the same file in both versions, and neither retunes upstream film or paper curves. Copy/paste and presets carry the version with the Look. Both versions render per pixel with Film edges and softness on the light (the row above). A film-layer renderer following darktable's spatial order, with scanner sharpening, was measured (2026-11-28: on a 20 MP OM-3 RAW at 100 %, its detail gain was mostly spektrafilm's scanner unsharp mask, for 1.6–1.8 s more per refinement) and is kept on branch `archive/spectral-film-layers`.

**Scanner sharpening** (`Recipe.scanSharpening`, the checkbox under a Spectral Film look; choosing a stock turns it on, as darktable has it on by default; absent in edits saved before it, which keep their rendering) is spektrafilm's scanner unsharp mask, darktable's `sf_unsharp_mask3` at its defaults (σ 0.7 px, amount 0.7; `engine/scanusm.ts`, **ported from darktable spektrafilm**). Tap 16 writes the stock's scan, decoded to linear, after Film structure; the `scanusm` passes blur it (dt_gaussian_kernel_1d, rows then columns, clamped edges) and write 0.7 × (scan − blur), and `stageFilmPrint` adds that change to the decoded scan before Whites, Blacks and Amount, encoding it again linearly below black so overshoots stay unclamped, as upstream leaves them. As in darktable, σ is in full-resolution pixels times the source's scale (never past 1:1), and below 0.3 px the blur is the image itself: at Fit on most photos it does nothing (no passes run), at 100 % and in exports it shows in full. Clarity and Sharpening read the sharpened print, so their keys include it. The develop pass has no seventeenth sampler, so the change is read through `uBlurTex` (unit 1), the legacy scanner sharpness's: `params.ts` turns that off on a stock with scanner sharpening on (only a pasted legacy Scanner finish could have both). Kept per lane like Film structure (`scanUsmMade`); a live drag holds it and the settle remakes it. Its 2 px reach is inside the 12 px the region already reserves for the scanner (`regionReach`). Probe: `?film`'s `engineScanUsm1to1/2/3` (1:1, half and a third of full size, against the reference) and `?region`'s `filmScan*` and `filmScanAlone*` (a zoomed region against the whole photo).

The neutral sigmoid’s maths is mirrored in `engine/tone.ts` so it can be unit-tested; the shader receives its constants from there. Emulsion's neutral curve uses sigmoid contrast 1.15 and skew 0.11 rather than darktable's 1.5 and 0, fitted to the curve the stocks were first tuned on, and a display black of 0 so the inverse is exact. Without a DCP tone curve, the base renders the neutral curve per channel, the exact inverse of the display-referred input stage.

A Fuji recipe's white balance (Auto, Daylight or Kelvin) scales the camera's channels, as the
camera does, when the RAW records the white point: its Camera Auto, or its own Daylight or Kelvin
preset (`film/fujilooks.ts`, `fujiWhiteBalanceMatrix`). The camera-to-working transform and the
white points recover the channel gain ratios with green unchanged. `developUniforms` composes that
matrix with the recipe's R/B shift (`film/fujirecipe.ts`, `fujiShiftMatrix`, also in camera
channels). Explicit photo WB and RAWs without those white points use CAT16 adaptation. Mask WB
remains a relative CAT16 adjustment after the photo's WB.

The recipe's other controls (Highlight, Shadow, Colour, Colour Chrome, FX Blue) are measured maps
in `public/looks/fuji-controls/`, baked with the simulation's LUT and curve into the look's LUT
(`bakeFujiLut`, loaded in `engine/lutstore.ts`). The shared maps serve every simulation. Where a
simulation takes a control differently, its own maps sit in a subfolder
(`FUJI_SIM_CONTROL_FILES`) and replace the shared ones on their side of 0 (`withSimControls`), so
a step never mixes two simulations' measurements.

A recipe can also start from Acros or Monochrome, plain or with a filter (`isFujiMonoSim`; not
Sepia). Their LUT stage runs after the grey mixer and the look's desaturation, so it only sees grey.
The camera has no Colour in these modes, and its Colour Chrome and FX Blue leave them unchanged, so
those are left out (`monoFujiRecipe`, hidden in the Fuji Editor). Highlight and Shadow act through
their effect on grey, as one curve on each channel (`monoPlan`), from maps measured on each family's
own JPEGs (`acros/`, `monochrome/`; a filter variant takes its family's). Monochromatic Colour (the
recipe's `toning`, warm–cool and magenta–green) then tints each grey, from maps measured on both
families (`monochromatic/`, at ±5 and ±9; the two axes add). White balance and its shift
act on the scene before the grey mixer, so they change how colours separate into grey, as in the
camera.

### Haze removal

Dehaze is darktable's haze removal (`hazeremoval.c`, He et al.'s dark channel prior and guided filter), in darktable's place: on the scene-linear input, after lens correction, before exposure (`stageDehaze`, also in the tone equalizer map and highlight extraction passes). `engine/dehaze.ts` is the reference.

- **Ambient light and depth** (`Engine.dehazeAmbient`): the module's input drawn at most 1280 px across, read back, and darktable's `_ambient_light` run on it: the most hazy 5% by dark channel, the brightest 5% of those, their mean colour as A0, and the depth from the haze level at the 95% quantile. darktable's darkroom takes these from its small preview pipe; Emulsion always does, so the preview and an export agree. Kept per source.
- **Transmission** (`dehazegf.frag.glsl`, `Engine.dehazeMap`): the module's input at the source's size (`dehaze.frag.glsl`), darktable's transition map, its box maximum then box minimum, then darktable's colour guided filter (Cramer's rule, eps 0.025). Box windows are separable passes truncated at the edges, scaled by darktable's adaptive w1 = 2 + ⌈4s⌉ and w2 = 3 + ⌈6s⌉, where s is the source's width over the full image's. The guide's means are kept per source. The transition map and filter run for a strength of ±1 and are kept until the sign or A0 changes: with strength s = σk, 1 − s·m = (1 − k) + k(1 − σm), the box maximum and minimum commute with that increasing map and the guided filter is linear and keeps constants, so mode 7 takes t = (1 − k) + k(a · I + b) (`uGfScale`) and a Dehaze drag redoes one pass instead of ten (exact up to float rounding; probe ≤ 9e-7 against `dehaze.ts`, which stays darktable's literal order). Each instance is (x − A0) / max(t, tmin) + A0, with tmin from Distance; that is affine per pixel, so mode 7 folds it into one (β, α) image and the develop pass applies αx + β (unit 12).
- **Masks' Dehaze** (`Engine.dehazeMap`): darktable's second instance after the photo's, one per mask, each on its own input (the source through the instances before it, mode 8), with its own ambient light (measured on that input, mode 9), transition map and guided filter, blended normally by its mask and folded into the same (β, α) image. The mask is evaluated at the instance's input (develop tap 10: drawn × ranges there); a mask with Refine settings is refined there too (tap 9, into mask stack layers 3–4), as darktable refines each instance's mask at its own input. Distance is the photo's.
- An amount-only masked Dehaze edit reuses the unchanged instance input and mask;
  only its fold changes. The mask cache excludes its own amount but includes upstream
  input, geometry and refinement. Transmission rebuilding invalidates the mask because
  the filter reuses its scratch target; source/input changes invalidate the guide too.
- **Memory:** nine 32-bit images per instance at the source's size (six RGBA, three single-channel), about 450 MB per instance at the 2560 px preview, freed with the export buffers.
- **Checks:** probe `out.dehaze` (ambient light and depth equal to the reference, transmission within 1e-6, the stage within 4e-6) and `node tools/browser-tests/treatment-filters.mjs dehaze` (no WebGL errors, cache reuse, cleanup).

### Transform geometry

`recipe.transform` is null for legacy/unaltered geometry, otherwise stores camera
rotation, vertical pitch, horizontal yaw (degrees), 35mm-equivalent focal length
and `autoCrop`. It stays local to each photo when copying settings or applying
presets, and is preserved by Reset sliders. Reset Transform clears it in one
undo step.

`library/perspective.ts` renders a 900px neutral, lens-corrected, uncropped source
preview; `auto_perspective` sends binary RGBA8 through Tauri to a bounded Rust
boundary and RawTherapee's native LSD → RANSAC → Nelder-Mead fitter on a blocking
worker. Requests are discarded if the active frame or recipe changes. RAW and
JPEG 35mm-equivalent focal length is read from camera metadata when available;
missing metadata uses upstream's generic 28mm camera model, editable in the UI.

`engine/perspective.ts` ports the same native homography, re-centers it on the
source center, and optionally scales a centered rectangle to keep every corner
inside the photo. The inverse is composed with the crop affine. The final GPU
pass divides `uGeoU/V` by `uGeoW`; analysis taps explicitly reset all three rows
to identity so masks and detail maps stay in source coordinates. Full sensor
aspect keeps geometry consistent across preview and export sizes. CPU mask
handles and white-balance picking share this projective map. Compare retains
geometry, as it retains crop. See `tools/probe/perspective-reference/README.md`
for independent native, GPU and browser checks, and NOTICE for upstream licences.

### Passes

`engine/engine.ts` runs these passes per render:

```
source ─┬─ tone eq map (1/4 res) ─ down ─ ... ─ blur ── tone equalizer ─┐   (global HDR or masked Highlights)
        ├─ (develop to the scene's L*) ─ wavelet scales ─ texture ─┤   (only with Texture)
        ├─ (develop to the scene after texture, analysed) ─ ce ×7 ─ colour ─┤   (only with Colour)
        ├─ (develop to a stock's scan) ─ scanusm ×2 ─ scanner sharpening ─┤   (only on a stock with Scanner sharpening, σ ≥ 0.3 px)
        ├─ (develop to the print's lightness) ─ local laplacian pyramids ─ clarity ─┤   (only with Clarity)
        ├─ (develop to the finished print's lightness) ─ usm ×3 ─ sharpening ─┤   (only with Sharpening)
        ├─ extract (1/4 res) ─ down ─ down ─ ...      highlight pyramid
        │        └─ blur at ≤256 px wide ──────────── halation ─┐
        │        └─ blur at ≤128 px wide ──────────── glow ─────┤
        ├─ down (1/2 res) ─ blur ───────────────────── sharpen ──┤
        └───────────────────────────────────────────────────── develop ─▶ screen or export
                                  (Film grain: develop ─▶ frame + margin ─ grid (baked film) ─ filter ×2 ─ compose ─▶ screen or export)
```

The tone equalizer's map holds each pixel's brightness and its square (one map per instance: the photo's, then each mask's Highlights, side by side in one atlas texture), so the blur yields the local mean and variance its edge-aware filter needs. It is halved down to the halation level (at most 256 wide) and blurred there with a sigma of 2.5% of the long edge, darktable's default smoothing; it uses 32-bit float targets where the GPU can filter them, because the variance is a small difference of large numbers. Without float targets the stage falls back to a plain per-pixel correction, darktable's "no detail preservation" mode.

Global HDR adjustments share one image analysis (`adaptivetone.ts`, `adaptivetonegpu.ts`, `toneanalysis.frag.glsl`). A fixed 128 × 128 lattice measures log brightness after white balance, exposure and haze removal, before HDR or creative looks. The 0.5th/20th/80th/99.5th percentiles define robust tonal ranges, anchored near scene middle grey with minimum separations for flat or clipped images. The resulting 128-sample exposure curve uses isotonic regression with a positive minimum slope to avoid reversing tonal order at extreme settings. Shadows carries useful lift through lower midtones; Highlights retains its reduction through the brightest tones. Negative Blacks sets a clipped endpoint. Positive Blacks instead reuses the neutral inverse and sigmoid inside a normalized encoded 0–60/255 interval, as requested by Oli: the sigmoid grey anchor maps to 60/255, with identity above it. The slider reduces upstream sigmoid contrast from 1.15 to 0.575 at +100, continuing to 0.2875 at +200 while preserving the original 0…100 mapping, keeping display black at zero. Near-black detail opens while pure black stays black, avoiding the grey floor of the preceding target-lift trial. This is Emulsion range policy around the unchanged upstream curve, before creative LUTs/scanner processing, which can remap the final displayed range. Positive Whites (processing 2) adjusts the print's clipping point while holding middle grey; on a Spectral Film stock the same stretch applies to the stock's print, its clipping point still measured through the neutral sigmoid. Zero is exactly neutral; the analysis never automatically stretches or exposes the photo. `AdaptiveToneGpu` caches analysis by the source and upstream settings; slider amounts, crop, output size and viewport are excluded. A region takes `Products.toneAnalysis` from the whole-photo pipe, and the photo's guided map is reused across HDR drags. Masked maps also depend on the preceding photo correction.

`Recipe.toneVersions` opts each global HDR control into processing version 2 independently. New recipes use it; missing entries retain the original rendering. Shadows version 1 retains legacy extended positive lift on a normalized −100…+100 slider, including old +400 edits; global adaptive controls use −100…+100. Blacks went to +200 in 0.3.3 and 0.3.4; its slider is now −100…+100 (processing 3 is strong enough), and adaptive and legacy Blacks edits saved above +100 keep their value and rendering. Keyboard steps and accessible values remain in recipe units in both standard and personal workspaces. Existing active edits keep their processing until the control is cleared, and a section reset adopts the current processing. Partial copy/paste and presets transfer the matching processing with each value. Shadows processing 3 (new edits, and Shadows once cleared) is a local lift rather than a curve point (`shadowllf.ts`): darktable's local Laplacian, with its curve set to remove detail inside 3 stops and keep larger edges, makes a base of the photo's log luminance; darktable's tone equalizer bands, read at that base, give the lift in stops, applied as one multiplier on the sRGB-encoded channels, so texture inside a lifted area keeps its contrast and lifted colours keep their colour. The base is made once per upstream state on a 768 px map (`ShadowMap`, the Clarity port's shaders on its ten-level log grid) and stored as a guided filter's coefficients, so it follows the photo's own edges at full size; the slider only rescales the bands, so a Shadows drag re-reads one texture. Negative Shadows keeps processing 2's darkening. The deviations from darktable and their evidence are in the file header. Highlights processing 3 (new edits, and Highlights once cleared) is the same instance pointed the other way (`highlightllf.ts`): bands at and above grey, nothing below it, added to Shadows' band values and solved together, so both sliders share one map and one stage, and a drag of either re-solves eight factors. Its pull eases off towards the photo's own white and adds a photo-wide pull (up to 0.5 EV at −100, chosen by eye) for photos with more range than the print shows, both read from the shared analysis's 99.5th percentile, so the engine refits the factors per photo (`Engine.renderSteps`, after `AdaptiveToneGpu.analyze`). Positive Highlights keeps processing 2's curve. Whites processing 3 (new edits, and Whites once cleared) adds its own band values to the same instance, both signs (`whitellf.ts`): two templates over the level, one for raising and one for lowering, fitted to an agreed reference and scaled linearly by the slider, at fixed levels and read after Highlights' change, so with Highlights pulled down Whites starts higher; its lowering falls at most 0.5 EV per band on top of the bands before it, keeping large bright areas in tonal order. One luminance gain moves all three channels, and when raising each channel also keeps its ratio to luminance in the neutral print (darktable's sigmoid and its inverse), handing back to the print's own roll-off as the brightest channel nears white, so bright colours neither gain saturation nor grey. Whites alone needs no image analysis; with Highlights it is refitted with Highlights' per-photo bands. Saved processing 2 Whites keeps its print stretch and curve. Adaptive Shadows saved into a custom look is stored as `ProfileSettings.adaptiveShadows` (with `adaptiveShadowsVersion: 3` for processing 3), faded by Look Amount; existing colour-balance-based looks keep their original settings. Fuji camera Highlight/Shadow settings remain baked into the Fuji recipe LUT and are independent of these photo adjustments.

Blacks processing 3 (current for new recipes and for Blacks once cleared) replaces the adaptive endpoint and toe with RawTherapee's Exposure Black (`engine/blacks.ts`, `stages/blacks.glsl`), run at the end of `stageToneProfile` on the linear print (white at 1), before the look. A Spectral Film stock renders its own print in place of `stageToneProfile`, so `stageFilmPrint` applies the same Blacks to it; before 2026-11-28 Blacks had no effect on film stocks. Deepening is RawTherapee's black-point remap with its Shadow compression toe at upstream's default 50, so the curve reaches zero at a quarter of the black point and joins the straight section smoothly; opening is its anchored lift, so zero stays zero and there is no grey floor. One gain from luminance, as RawTherapee's `shadowToneCurve` does, keeps every colour's RGB ratios. It is not image-adaptive. The slider mapping is ours: Black / 65535 = 0.122·(|amount|/100)^2.5 below zero and −0.103·amount/100 above (inside upstream's −0.25), a least-squares fit of the print to a measured neutral ramp at ±50 and ±100 (RMS ≤ 1.2 of 100 encoded). Running on the print rather than before RawTherapee's own tone curve is a deviation agreed with Oli, since the scene has no white point. The prototype that compared it with darktable colour balance, the tone equalizer and the adaptive Blacks is on branch `research/blacks-prototype`. Verification: `blacks.test.ts` (values from upstream's compiled `simplebasecurve`), the probe's `?tone` cases and the `adaptive-tone` browser check.

Verification: `adaptivetone.test.ts`, recipe/copy/preset/uniform tests, and the `adaptive-tone` browser check cover the GPU reference, cache reuse, saved edits/looks, preview/export agreement and Classic Chrome/Classic Negative recipes with WB shifts.

Clarity runs the develop pass once more over the whole source, stopping at the tone curve to write CIE lightness, then darktable's local laplacian filter: six remapped images in two RGBA pyramids (the second also carries the lightness's own Gaussian pyramid), collapsed coarse to fine into a map of the change in lightness per source pixel, which the develop pass adds after the tone stage. The map is kept until the recipe or the photo changes, so panning, zooming and the split view reuse it. It costs about 70 ms at preview size. Without masked instances the photo's map is not made again when only the Clarity amount moves on the same side of zero: darktable's curve is affine in its shadows, highlights and detail, which the slider moves linearly from the identity at 0, and the pyramids, the interpolation weights (from the input's own Gaussian pyramid) and the collapse are linear, so the change is exactly proportional to the amount (`clarityScale`, tested in `locallaplacian.test.ts`). The whole-photo map is made at ±100 and the develop pass multiplies it by `uClarityScale` (amount / 100), so the half-float map's rounding only shrinks; its key holds the amount's sign only (Sharpening's still holds the amount). The levels kept for region views store their change from the input's Gaussian beside it (`llkeep.frag`), so `llboundary` scales them to the current amount too. A region's own map is not proportional (its preview boundary contributes a change at any amount): it is made at the amount, scaled only during a live drag (`inexact`), and made again at the settle. A Clarity drag at 100% with Texture and Dehaze on went from 35 to 14 ms a frame. Like darktable's, its finest levels are in pixels, so at full resolution (zoomed in, or in an export) clarity reaches finer detail than in the fitted preview.

Texture works the same way one stage earlier: the develop pass writes the scene's L* after the tone equalizer, and darktable's contrast equalizer runs one edge-avoiding à-trous pass per detail size (up to eight, from 5 px at full resolution to about 20% of the frame) in two 32-bit targets, keeping the coarse residue, the boosted detail and the starting L* in one texture. Its sizes are tied to the photo, not to pixels, so the preview shows the same bands as full resolution minus the finest. Its map is kept like clarity's. The Texture amount (darktable's mix) moves the preset's L curve linearly and leaves the flat sharpness curve, and so the edge weights, as they are, so each band's boost is (1 + 2·mix·g)² and the change in L* is exactly mix·A + mix²·B: the passes keep A and B (`equalizer.ts` `amountScales`, `equalizeParts`; `eq.frag` .g and .b), the photo's own decomposition is kept on each lane without its amount (`eqPhoto`), and a Texture drag only folds it again (one pass, `maskfold.frag` `uMix`). A masked instance's input carries the sum so far, so it is made again. An edit before Texture still costs the 6–7 passes. The clarity pass's input includes texture.

A mask's Texture or Clarity is darktable's second instance after the photo's own. Both modules change only Lab L, so a masked instance blended normally adds m · ΔL, and every instance folds into the stage's one map of the change in lightness (`Engine.textureDelta`, `Engine.clarityDelta`, `maskfold.frag.glsl`; two single-channel targets in turn). Each masked instance's input is a develop tap after the stage with the sum so far applied (uTap 7 for Texture, 8 for Clarity), which also writes the mask's value; the mask rides through the filter's passes in a spare channel (`eq.frag` .a, `llcurve.frag` B[0].a) to the fold. Each costs one more filter run when its inputs change. Probe `out.maskDetail`.

Sharpening (RawTherapee's unsharp mask) taps the develop pass after Clarity for the print's lightness at every source pixel, then three passes on two 32-bit targets blur the lightness by the radius and write the change in lightness. With Masking above 0 there are five: they also blur the lightness by 1.2 px, encode it as sRGB brightness, take the largest minus the smallest value in 3 x 3 pixels, turn that into a share to keep with Perona and Malik's edge function, and blur the share by 1.2 px again. The mask comes from the photo, so Radius doesn't change it. In a reduced source the blur shrinks and K grows with the scale (`usmAtScale`), so a preview masks about as the full size does. Edits saved by 0.4.0 (`sharpenVersion` 2) keep darktable's soft threshold over a neighbourhood (four passes) and older ones RawTherapee's contrast mask (three), until Sharpening or Masking is set to 0, where all three are the same. The develop pass adds the change before output and grain, so grain is never sharpened. The radius is in full-resolution pixels and follows RawTherapee's gaussianBlur: under 0.25 px at the source's scale there is no blur and so no sharpening, which means the fitted preview shows little and 100% and exports show it all, as in RawTherapee. Holding ⌥ on the Masking slider makes the develop pass draw the mask instead (white is sharpened). The map is kept like clarity's.

Colour (darktable's color equalizer) taps the develop pass after Texture for darktable UCS U, V, L* and RGB saturation at every source pixel, then seven passes on five 32-bit targets run darktable's chromaticity prefilter and its guided filter of the corrections (Gaussian means as exact 2D kernels of at most 7 × 7; at its default radii darktable never downsamples) and write the finished scene colour, which the develop pass takes in place of its own before colour balance. Each pass rebinds all four of its input units, since a target left bound from an earlier step makes a feedback loop and WebGL silently drops the draw. darktable's curves through eight nodes at rest ripple by about 0.15%, so the stage is skipped entirely when every value is 0. The map is kept like clarity's.

Capture sharpening runs before everything, and only for RAWs. Its metadata arrives asynchronously: attaching or replacing it invalidates any region copied before it and any cached capture result. Regions retain the contrast threshold measured over the whole full-resolution source. The native 0/1 clip mask is expanded to 0/255 with an indexed loop; a callback per pixel stalled a 26 MP zoom for about half a second. Rust reads the raw mosaic once per photo (`capture_info`, cached for the last photo) for RawTherapee's auto radius and its clip mask, which comes to the webview oriented and resampled to the decoded size, with the matrix back to camera RGB. On the GPU, `cs.frag` makes luminance and lightness, the contrast mask (its threshold measured once per source from a read-back of the lightness), and runs the Richardson-Lucy iterations on one-channel 32-bit images, with the early stop checked per 32 px tile in two passes. Each render lane retains its latest sharpened source (half floats, with mipmaps). The active full-resolution source additionally owns one result independent of these lanes, so preview and histogram work cannot overwrite it. The radius is in sensor pixels, so the half-size preview sees half of it and the effect shows at 100% and in exports. About 0.2 s at preview size and 0.65 s at 20 MP when it has to be redone.

The full-resolution capture cache admits sources whose base RGBA16F payload is at most 256 MiB. After the immediate background decode, Develop uploads an eligible active RAW without changing Fit, shares capture metadata requests with foreground zoom, and asks the worker to prepare capture in bounded idle batches. One preparation generator is keyed by source/capture metadata, noise input/amount and capture iterations. Zoom, pan and downstream edits preserve its unfinished output and scratch, pausing its bounded batches while foreground rendering or interaction needs the GPU; navigation or changed capture inputs cancels it and frees scratch. Foreground regional and whole-source fallbacks use their own lanes while it is unfinished, and independent MessageChannel continuations keep either schedule from replacing the other. Source/capture metadata, noise input/amount and capture iterations invalidate the result; zoom, pan and downstream edits retain it. A ready result is copied into regions before lens/profile/creative processing, with a flag preventing capture or noise from being applied twice. Early zoom uses the existing regional path while the cache is unavailable. The original four-source GPU LRU and 512 MiB decoded cache remain bounded; background and foreground uploads share the same full-source entry. The retained result includes mipmaps (~265 MiB for 6246×4170), with additional source and temporary storage. Native timing and logical peak-memory measurements are in [zoom-detail.md](research/zoom-detail.md#whole-photo-capture-cache-2026-11-04). `VITE_CAPTURE_CACHE=0` retains the decode-only preparation and regional capture path for comparison.

Film grain (Grain type Film, `engine/filmgrain.ts`, `filmgraingpu.ts`) is Newson et al.'s Boolean model drawn as the negative and printed: discs whose centres are a Poisson process covering the share of the negative the shown value prints from (a logistic paper curve; a slide is the film itself, with dark grains), seen through a Gaussian filter of a size on the film (Softness, 5.75 µm by default: 0.5 px of a 3,130 px lab scan, as crisp as one; the reference's is 0.8 output pixels), so grain sits in the light midtones and the photo softens slightly with it, as a print does. Each cell's grains appear in order as the value rises, so every point of the film has a threshold, a property of the film alone: `filmgrain-bake.frag.glsl` bakes the thresholds once into a 6144² tile of 16-bit levels in grain radii (one bake per grain spread, for every size and photo; about 1 s, in bands over the settle) and `filmgrain-pyramid.frag.glsl` integrates it: blocks of 8 to 512 texels with their covered share at 32 values (denser near 0 and 1). Every 256-radius block of the frame takes its own random place on the tile. A frame needs the finished frame: the develop pass draws into a target the output's size plus the filter's margin (so a view or an export strip matches the whole frame); per tile of output pixels, large grains are tested point by point (`filmgrain.frag.glsl`, a row's points packed in bits) and grains far smaller than a pixel are integrated over quarter-pixel cells from the pyramid (`filmgrain-cells.frag.glsl`); `filmgrain-blur.frag.glsl` filters one axis at a time with `filterTaps` (the Gaussian at 100% and closer; zoomed out the full size's Gaussian followed by the app's Lanczos3 shrink, so a Fit view or a smaller export shows the full-size grain shrunk, 1:1) and prints the result into the change in luma, split into its softening (the photo's own coverage filtered and printed, from a pixel-level pass, `pixelTaps`) and its grain (the render printed less its expected print, from the model's own variance, `varianceShape`, so the grain never shifts the tone: a printer's exposure correction). `filmgrain-compose.frag.glsl` adds them to the frame by Amount (`filmAmounts`: 50 is the stock's own grain, the softening full from there, 100 twice the grain). The film is typical film (`TYPICAL_FILM`: Kodak UltraMax 400's granularity as a lab scans it, between pro colour and conventional black and white), at one fixed spread of grain sizes (`FILM_SPREAD`, not visible as a control, so one bake serves every photo); there is no stock menu, as a stock only scales the grain: `filmAmountFor` gives each negative stock's Amount (`FILM_STOCKS` published granularity times a scan factor fitted to lab scans, `SCAN_GRANULARITY`, `SCAN_GRANULARITY_BW` for black and white). Size and push scale the one film's grain as its radius would (speed^0.35, 1.15 a pushed stop: `filmSizeGain`, in `filmAmounts`), so like Amount they are exact live and never redraw the grains; a Reshuffle (`grainSeed`) draws them afresh. Zoomed in past 100% the filter grows with the zoom, the full size's grain enlarged. A 24 MP frame settles in about 0.06 s at Retina Fit and 100% (headless, M2), so only exact renders (the settle, `prepareFrame`, which yields after each tile, and exports) make it; a frame that needs the bake (the first Film grain render) is always prepared in steps by the develop loop (`Engine.filmBakeOwed`), so the window keeps the last frame and shows "Refining detail" rather than freezing; a live frame shows the change made before the drag for the same view (rescaled by `filmGrainGain` while Softness is dragged; none after a pan or zoom), and `mapsHeld` asks for the settle. The screen's change is kept with its key (everything the frame depends on but Amount, which only scales it) in one of two targets, so a settle abandoned part way leaves the last one whole; exports and thumbnails make their own. The agreed changes from the reference are in `filmgrain.ts`'s header and the research notes in docs/research/.

Halation and Glow are darktable's spektrafilm optics (film-base reflections; a diffusion filter: Black Pro-Mist by default, or Pro-Mist, Glimmerglass or CineBloom, `recipe.glowFilter`, darktable's four families in `DIFFUSION_FAMILIES`), applied to scene light after the tone equalizer (`stageOpticsScene`), before detail, grading and the look. `OpticsGpu` (`engine/opticsgpu.ts`, one per chain) makes the blurred fields at most 2048 px on the long edge: the extract pass with `uOpticsSource` writes the exposed scene light (scanner sharpness, haze removal, exposure, tone equalizer and their masks), each component is a separable Gaussian on the pyramid level where its sigma is at least 3 texels, and the components accumulate with upstream's per-channel weights. Sigmas are physical (a 36 mm frame across the long edge, times Size), so the halo keeps its relative size at every render size; a region takes the preview's fields. The fields are cached by the source and everything before them (`OPTICS_INPUT`), Glow's by its size and filter (`uGlowFilter`, in `PHOTO_OPTICS` so the maps after it follow) and Halation's by its size and Glow's mix (it blurs the diffused light), so an Amount drag only re-mixes. Measured in headless Chrome at 2048 × 1365: both fields 1.6 ms, Halation 0.6, Glow 1.1 (`tools/browser-tests/optics.ts`, which also compares with the upstream C). A mask's Glow is darktable's masked second instance of the diffusion (`OpticsGpu.renderMasked`): each instance blurs its own input, which the extract pass writes with `uOpticsSource` 2 (the photo's optics and the earlier masks' Glow applied, `uMaskGlowUpTo`), into its own layer of a texture array that the develop pass reads on unit 13 (`MASK_GLOW_UNIT`; a layer per instance, `uMaskGlow` [fraction, layer, size, filter]; masks use the photo's filter). The field is made over the whole photo and the result blended by the mask, so light from outside the mask glows into it and the halo stops at its edge. A layer is kept while its input and size are, so a mask's own Glow amount only re-mixes, while the photo's optics or an earlier mask's Glow remake it (1.6 ms per field at 2048 px). The masks' Glow uniforms key the maps after the optics (`OPTICS_STAGE`), not the masks' refinement or the optics' own input. A region takes the preview's array. Checked by `tools/browser-tests/optics.ts` (the stage against `maskedDiffusionMix`, caching, and a mask over everything equal to the photo's Glow and a mask over part of the frame equal to it inside and to the plain photo outside, both 0/255) and `region-detail` (`maskedGlow`). Edits saved with the original effects active (`halationVersion`/`glowVersion` absent) still use the original renderer: a thresholded highlight extract blurred on small fixed levels of a downsample pyramid (`engine/pyramid.ts`) and added after the tone curve (`stageOptics`). Passes are skipped when their amounts are zero.

### Large local-filter maps

Above eight million source pixels, Colour, Sharpening, Texture and Dehaze run the same filter passes
on padded 1024 px cores (`engine/spatialtiles.ts`). Colour uses darktable's 20 px
support per sequential instance; Sharpening grows by its blur and contrast-mask
support. Texture retains every wavelet band, with their combined support for each
sequential instance. Dehaze keeps full-source ambient measurements and tiles each
instance separately. Only the valid cores are copied into full-density output maps. Colour
stores RGB32F as RG32F plus R32F (blue on texture unit 14), so it retains 32-bit
precision without allocating a full-source RGBA32F resource; Dehaze stores its
four affine coefficients in two RG32F planes. Scratch is released
after preparation; lane invalidation, source-size cleanup and disposal own the
finished maps. This does not replace global analysis with preview approximations.
16-bit export renders and reads its final float target in strips of at most
48 MiB, with each strip's view retaining the whole export's crop, effect scale,
and seed. Its corrected early-stage source is shared across strips, so releasing
earlier denoise/capture buffers does not repeat that work. The still renderer retains
the Remove context until every 16-bit strip has rendered. Per-frame export failures
report their original worker stack to the log.

The develop pass samples its source before the varying off-image return. Implicit
mipmap derivatives need the helper fragments outside the photo too; otherwise an
odd-sized padded Texture tile can read a wrong mip level along the image border.

### Crop and straighten

A recipe's `crop` (`film/crop.ts`) turns the photo about its centre by `angle`, then cuts a rectangle from it, measured in units of the source's width and height (so with no rotation it is the ordinary crop in image coordinates). The develop pass composes crop with perspective and maps each frame pixel to the source with one projective map (`uGeoU`, `uGeoV`, `uGeoW`); every other pass (tone equalizer map, highlight pyramid, sharpening) still works on the whole source, which the develop pass samples at the mapped point. Grain, halation and glow belong to the film, so they stay tied to the uncropped frame and cropping enlarges them, as it would a negative. The vignette is RawTherapee's post-crop one: it is fitted to the crop (`uVigGeoU/V/W`, the inverse of the frame map, so source-space taps place it too). While cropping, the canvas shows the whole straightened photo (`bounds`) with the stage colour around it, and `CropOverlay` edits a draft in the store that is saved as one undo step when cropping ends. Everything that sizes a render (export, thumbnails, stock tiles, histogram) uses `framePixels`. Pasted settings keep each frame's own crop.

### Automatic sky masks

Masks → Select sky (`ui/skyselect.ts`) is an immediate action using the same uncropped,
unmasked sRGB render as object selection (at most 1536 px). It checks a separate optional
model package (`sky_commands.rs`: `sky_mask_status`, `sky_mask_install`, `segment_sky`),
sharing ONNX Runtime with SAM. The 88 MB U²-Net FP16 ONNX model is pinned by revision and
SHA-256, downloaded only after the sized prompt, and run locally on Apple silicon's CPU.
`sky.rs` follows the model author's 320² RGB preprocessing, first output and min/max
normalization. The soft mask is bilinearly resized to the render and saved as `SkyShape`
(`kind: 'sky'`, `raster`) in one undo step, without SAM prompts. Sky and object shapes share
the eight raster slots in `ObjectGpu` and the existing shader path. Brush combinations,
ranges, refinement, geometry, thumbnails and exports therefore use the saved pixels.
Pending selection captures the frame's identity (including virtual-copy id) and destination
mask; navigation, cancellation, changed lens geometry or a removed destination discard the
result. A consented model download can continue in the background and be joined by a new
selection. No inference runs during ordinary edits or export of a saved mask.

### Preview and export

All JPEG, PNG and TIFF exports embed an sRGB ICC profile in the encoder
(`src-tauri/src/export.rs`), matching the GPU's finished pixels. ICC's published sRGB v2 profile
(`src-tauri/data/sRGB2014.icc`, February 2015 revision) is bundled unchanged. JPEG uses ICC APP2
segments, PNG uses iCCP and TIFF uses the ICCProfile tag, across both bit depths and all TIFF
compression choices. Tagging is independent of the metadata Include choice; the later XMP
Toolkit metadata write preserves it. The source photo's ICC profile is not copied to the export.

Settled regional rendering retains full source density for the spatial effects at every zoom.
The earlier display-density settled-map candidate lost fine stone and foliage texture;
`docs/research/continuous-zoom.md` records its rejection and the faithful replacement.
For held drags below 1:1, the current candidate samples preview Dehaze, Texture, Clarity and
Sharpening maps directly at the sharp region's whole-photo coordinates
(`stages/previewmap.glsl`), avoiding a regional copy or reduced-source allocation on activation.
Colour keeps its bounded signed RGB change. Live preview Sharpening derives its radius from
display density when the physical preview kernel would be disabled; settled Sharpening keeps
the original sensor-pixel radius. These interaction approximations await final native timing
and visual review. They are independent of the UI zoom preset list.

Motion uses existing faithful regional maps or the preview when the region must be rebuilt.
Preview re-decode waits for the view to stop, including while its requested size is capped.
`Engine.render` synchronously drains the same generator that `Engine.prepareFrame` advances
between GPU fences for interactive settling. Region copies, capture deconvolution, working
allocations and later spatial filters yield between submissions, including Sharpening.
Develop cancels the generator when a newer input arrives; scratch targets are released and
cache certificates for partly overwritten maps are invalidated. The last finished screen stays
visible while preparation runs. Pending release tracking handles the final input committed
after pointer-up even if the previous live frame was exact. A held pointer waits for release;
pointer-up, blur and cancellation resume preparation. Histograms wait for settling and use
pixel pack buffers/fences; developed thumbnails use the same asynchronous readback approach.
Idle allocation preparation pauses while rendering is pending or a pointer is held.

**Resolution before capture refinement.** A full-resolution RAW view can first present
its decoded pixels with capture sharpening deferred, then refine the unchanged saved
recipe through the same cancellable preparation loop. Capture-ready sources use their
result immediately. Frame statistics distinguish visible resolution from capture-complete
detail; neither moving stand-ins nor drafts count as full detail. Still/export rendering
continues to request the complete recipe. `capturekernel.ts` compiles the checked-in
Wasm contrast search once per realm and reads packed lightness into a temporary instance,
avoiding a second full-image double array. Conservative block-moment rejection accelerates
the overlapping search while possible winners retain the TypeScript reference calculation.
Compilation/allocation failure falls back to that reference.

Large Develop uploads (at least 64 MiB, including a paired denoised plane) cross to the
worker in transferable 8 MiB parts on separate message turns. The original decoded-cache
buffers remain intact. `DevelopLoop` assembles both planes before publishing the source,
retains capture metadata arriving during transfer, and drops unfinished uploads on release
or disposal. This bounds each handoff's copy size, but allocation/GC can still pause a part.
Measurements and remaining latency limits are in [gfx-open-zoom.md](research/gfx-open-zoom.md).

The implementation is WIP: correctness checks pass, while final screen-gap, first-pan memory
and prepared-zoom latency checks remain open. Whole-photo capture-threshold readback and
views outside regional admission still need bounded-work investigation.

The develop view decodes a preview at the size the photo is shown at (`ui/previewsize.ts`): the whole photo's long edge on screen in device pixels, rounded up to 128 px, at least 1536 (the object selector's encode size) and at most 2560. Every slider frame develops all of the preview's pixels and the map filters (Texture's seven à-trous passes, haze removal's guided filter) run over all of them, so a preview larger than the screen only costs time: at fit on a 1552 px wide canvas, the 2560 px preview made a Texture frame 37 ms on the GPU, a 1664 px one 15 ms. darktable's darkroom likewise processes at the scale it displays. A zoom, crop or layout change that leaves the preview too small (or a quarter larger than needed) decodes it again at the new size once the view has been still for 360 ms; past what a 2560 px preview holds, the full resolution loads as before. While it loads, the cached thumbnail is shown through the same pipeline. Once the full resolution is on screen the preview follows the size the whole photo fits at, not the zoom (the full resolution is then what is shown; the preview gives the whole photo's maps, the histogram and a moving pinch's stand-in), since zoomed in every slider frame rebuilds those maps as well as the region's: a 2560 px preview made a Texture frame at 100% cost 65 ms, and Lightcraft's loupe likewise renders the whole frame at canvas size under its zoomed window. While the full resolution loads, the preview grows with the zoom as before. Haze removal's ambient light is measured for each photo shortly after it shows (`Engine.measureAhead`), so the first Dehaze drag doesn't pay the read back. After it, the working targets a first Texture or Dehaze drag would make (16 float targets at preview size, ~320 MB at 1664 × 1111) are made one per idle moment (`Engine.prepareSteps`, `Gpu.reserve`): ANGLE on Metal allocates a large float target at the next sync point and the GPU's first writes to it are slow, so made in the drag's first frame they froze it 100–240 ms. `Gpu.target` hands out a reserved target of the same size and format before making one. Only the whole-photo lane is prepared; the region lane (zoomed in) still makes its own in its first frame. Export decodes at full size (up to the GPU's maximum texture size), develops into an offscreen target, reads the pixels back and hands them to Rust to encode. Grain and blur sizes are relative to the frame, so the export matches the preview.

**View motion reuses finished pixels.** `engine/panpreview.ts` keeps at most two viewport-sized RGBA8 snapshots: the completed whole frame and the latest detailed view. During zoom/pan, DevelopLoop reprojects those pixels in one draw, filling newly exposed edges from the whole frame, without rebuilding image-processing maps. The key includes the photo, source version, recipe, framing and display options; screen-space split comparisons use the ordinary renderer. Snapshots are copied before the worker transfers its canvas bitmap and share the engine's GPU backpressure. They are presentation only: after motion settles, the ordinary pipeline renders exact pixels, and exports never sample them. Once the whole photo's capture sharpening is complete, a region takes its pixels without local capture/denoise padding.

**Fit is developed at the size shown.** With the whole frame in view and the photo shown smaller than its source (the preview is rounded up to 128 px, kept until a quarter too large, and never below 1536), `Engine.fitSource` first shrinks the source, after capture sharpening, denoise, lens correction and retouch, to the size the whole photo is shown at, with darktable's Lanczos3 (`engine/resample.ts`, `resample.frag.glsl`; darktable's default scaling interpolator), and the render develops that, so the develop pass reads it pixel for pixel. Sampling the larger preview through trilinear mipmaps instead kept only 40–47% of the finest detail even at 1.01× (`tools/browser-tests/fit-sharpness.ts`: 89–100% after, against the same scene decoded at the shown size). The size comes from the shown frame (darktable's roi_out), the taps from one scale; the result is kept while its input and size stay the same, so the maps made from it hold. The histogram, other read backs and a zoomed region's whole-photo products reuse it (`fitMade`), and the idle preparation (`measureAhead`, `prepareSteps`) plans at its size. Zoomed in, the preview is developed as before. `Engine.fitResample` ('screen', 'all', 'off') switches it for tests.

While a pointer is held (a slider drag, a brush stroke, any drag) and full-size frames keep missing the display's pace (three in a row over 25 ms), `Develop` asks for a draft (`render`'s `draft`, the scale that would fit a 16 ms frame, at least 1/devicePixelRatio): the frame is developed into a target that size and scaled onto the canvas, as Lightroom drafts while dragging. Every choice that depends on the shown size (preview or full source, the region, retouch's scale) is made for the canvas size (`shown`), so a draft reuses what the full-size render made and leaves it for the full-size render `Develop` draws once nothing has changed for `VIEW_SETTLE_MS`. The same settle follows a zoom gesture's stand-in (`moving`, `stoodIn`).

Zoomed past the preview, the view loads the full size and develops only the region on screen (`engine/region.ts`, plan in [plans/roi.md](plans/roi.md)), as darktable's full pipe processes only its region of interest. The region is the visible rectangle mapped back through crop and perspective, grown by every active stage's reach (darktable's tiling overlaps) and a panning margin, with its origin on capture sharpening's tile grid. It is copied out of the full source and developed exactly as a whole source, on the engine's second `Lane` of caches, so the preview's maps survive. Whole-photo values come from the preview, as darktable's come from its preview pipe: the tone equalizer map, halation and glow, haze removal's ambient light, and the histogram and pickers. The develop pass reads the source and its maps at the region's coordinates (`uRoi`) and places masks, vignette, grain and the whole-photo maps by the whole photo's. Clarity combines four fine regional levels with per-instance reconstructed preview output levels; Texture computes fine bands locally and takes broader changes from per-instance preview maps (the approved approximation is recorded in NOTICE). Refined mask rasters and masked Dehaze ambient estimates come from the whole lane. Ordinary retouch grows the region to include full Heal destinations, remote source patches and their dependencies. Wavelet retouch, the scale viewer, split Compare, or regions covering most of the photo still use the whole source. Broad effects from the preview can differ slightly from a full-resolution export. Region maps and handoff copies are freed with their lane or source-size buffers. The per-edit maps (haze removal, Texture, the colour equalizer, Clarity, Sharpening) are each made only over the view grown by the reach of that stage and the stages after it in the develop pass (`stageReach`), plus a 5% pan margin: Sharpening's input needs a few pixels around the view, Texture's ~200. With Clarity and Sharpening both on, Clarity's tap also writes the print it measured into Sharpening's spare target (`printMade`), and Sharpening's input resumes from it (develop.frag tap 11: the clarity step alone, the same operations on the same values) instead of a second develop pass. Texture's à-trous reads its 25 taps from a one-channel copy of each scale's image (`eq.ia/ib`). On trial (off by default, the Detail section's checkbox, `Engine.detailOrder`): Texture and Clarity measured in log lightness before Exposure (`detaillog.ts`), so Texture's map is keyed only on the stages before Exposure (`BEFORE_TEXTURE_LOG`) and Clarity's on Texture's (`textureKey`), while the colour equalizer and Sharpening still key on everything up to them (`sceneKey`, `ceKey`). Clarity's input is develop.frag tap 12 (13 for a masked instance), its pyramids hold ten levels (`LOG_GAMMAS`, a third image `Ll.C`, the `LL_LOG` build of `llcollapse`), its change is applied in scene light before the camera profile (`stageClarityLog`), and Sharpening's input is the full tap 3 (there is no print tap to resume from). While a slider or brush is dragged (`render`'s `live`), maps already made at this place are remade over the view only, without the reach (as darktable's full pipe, which never pads its region): pixels within the reach of the view's edges may be slightly off (≤ 3/255 measured) until the settle render remakes every map exactly. A live render that would remake the region's Texture or Clarity map instead (an edit before them, such as Dehaze or Exposure in darktable's order, or a masked instance) shows the preview's finished map read at the region's place (`mapFromPreview`, `maskfold.frag` kind 2, Clarity's times its scale; `Products.textureMap`, `clarityMap`), so it lacks the finest detail the preview doesn't hold; `regionFromPreview` makes `inexact` true and the settle remakes everything from Texture on. A Texture drag still folds the region's own decomposition and a Clarity drag still scales the region's map. The fold reads the preview's maps with a bilinear made from four `texelFetch`, exact where the hardware filter's weights are 8-bit. At 100% on a 26 MP RAF with Texture, Dehaze and Clarity on, GPU ms per frame: Dehaze drag 62 → 42, Exposure (darktable order) 55 → 35, Texture 36 → 27 (it no longer remakes Clarity). Checked by `region-detail`'s `previewMaps_*` (both orders, masked too: the region's map equals the preview's there within half-float rounding, the settle equals a fresh build 0/255). Before any of that, a live render (at fit or zoomed) holds Texture's, Clarity's and Sharpening's maps as made before the drag while their own settings are unchanged, though an edit before them moved (`holds` in `Engine.render`; each map's `own` key: its stage's uniforms, its masked instances, and for those the masks' shapes, ranges, opacities, rasters and refinement, not their exposure). The maps hold changes in lightness, so the stages after the dragged one keep their change, as Capture One does while a slider moves; the dragged stage's own map stays live, Colour and the tone equalizer (maps of the picture itself) are never held, and `mapsHeld` makes `inexact` true so the settle remakes them exactly. The preview's stand-ins are used only where the region has no map of its own yet. At 100% on 1OKK6432.RAF with Texture 40, Dehaze 30, Clarity 30, GPU ms per frame: Exposure 35 → 12, Texture 27 → 11, Dehaze 42 → 9, Clarity 15 → 10 (all 52–58 fps); drag against settle on the synthetic ≤ 4/255. Checked by `region-detail`'s `held_*` (region and fit: which maps are held, the settle equals a fresh build 0/255).

A stage turned on from 0 has no map to hold or scale, so its first frame used to build it from scratch (at 100% twice: the preview's and the region's). When the pointer rests 80 ms on the slider of a stage that is off (Dehaze, Texture, Clarity, an HSL colour), `Develop` calls `Engine.warm`: the screen render's own options, with the stage on (`warm.ts`'s `warmRecipe`: Dehaze 50, Texture 50, Clarity +100, one HSL saturation), stopped right after that stage (`render`'s `warm`), so it draws nothing and leaves every map after the stage as it was. What it builds is the part of the map that doesn't depend on the value: Dehaze's guide means, transition map and guided filter for a positive strength (the click redoes the fold), Texture's decomposition (`eqPhoto`; the click folds it), the colour equalizer's scene analysis (`ceScene`; the click runs 3 of 5 passes), Clarity's map at +100 (`llMade`; the click scales it, and at 100% the region's is scaled while the pointer is held and remade at the settle). Nothing is warmed while a pointer is held, when the stage is on, or when a mask has its own instance of it. At 100% a stage turned on can widen the region's clip (its reach), which remakes the region's maps, as the click would. The histogram is not read while a pointer is held (its `readPixels` waits on the GPU); it counts 120 ms after the release. On 1OKK6432.RAF (`inapp.mjs firstclick`), worst screen freeze, ms, from 0 cold / hovered first / already on: at 100% Dehaze 187/61/74, HSL 185/55/59, Texture 107/49/39, Clarity 111/55/43; at fit HSL 85/41/44, Dehaze 40/35/32. Checked by `region-detail`'s `warm_*` (fit and region: the other maps unchanged, the warmed map made, the click draws fewer passes, its settle equals the cold click's 0/255).

During a live regional drag, Colour also borrows the preview's effect. The preview makes its colour equalizer output and a signed RGB change from its input at at most 1024 pixels on the long edge, with the filter radii scaled to that size (`develop` tap 14, `Lane.ceDelta`); the regional develop pass adds that change to its own sharp input at the whole-photo coordinates (`uCeOn` 2, `uCeRoi`). It does not enlarge the preview's finished RGB pixels. An unchanged exact regional colour map can still be reused. Live colour needs no regional filter padding or colour targets, so enabling HSL need not widen the region and invalidate its other maps on the first click. Colour hover warming prepares only the preview lane. The release restores the normal regional reach and exact colour processing, invalidating the preview's colour analysis too because it may have read held Texture maps. The bounded colour working images have their own cache (`Lane.ceDraft`), so a settled preview or histogram does not resize and reallocate them before the next drag. They and the extra bounded RGB target are freed with the lane; no zoom-percentage switch chooses this approximation.

## The develop engine's thread

The develop view's engine runs in a worker (`engine/develop.worker.ts`) on the canvas's
OffscreenCanvas, so the controls keep the display's pace whatever a photo costs (Oli,
2026-11-04: sliders and knobs never below 60 fps even when the photo drops to 30; measurements
in [research/engine-worker.md](research/engine-worker.md)). `engine/developloop.ts` holds what
`Develop` used to do with the engine: its sources (by key), the render loop (frame skipping,
drafts, stand-ins while the view moves, `prepareFrame` stepping, release and settle), idle
preparation, warming and the histogram. `ui/developclient.ts` is the main thread's handle:
`Develop` sends the latest view state and pointer presses and releases, uploads sources
(`SourceRef`s mirror what layout reads), and asks for pickers and the object encoder's pixels
by promise. LUTs and user looks load on the main thread (they need the app's IPC) and the
client sends them to the worker's copies of the stores (`provideLut`, `adoptUserLooks`).

- **Short GPU submissions:** WebKit paints the page through the same GPU, and one long
  submission held the controls' painting for its whole length (Capture Sharpening at 50%: 430 ms
  frames, controls at 2.7 fps). In the worker `Gpu.flushEach` flushes after every draw and draws
  a pass over more than 1 MP in scissored bands of rows (`BAND_PIXELS`), each flushed; each
  fragment writes only its own pixel, so the result is unchanged.
- **Exact-detail preparation:** cancellable message tasks advance at most four passes
  or 4 ms of CPU submission before waiting for the GPU; busy polling uses a timer.
  This avoids a nested timer delay for every pass. Measurements and the remaining
  first-zoom costs are in [zoom-detail.md](research/zoom-detail.md).
- **`localStorage['emulsion.engine'] = 'main'`** (or `VITE_ENGINE=main`) runs the same loop on
  the main thread. The browser-test runners default to it, since those pages patch
  `Engine.prototype`; the perf driver reads frames from the client in worker mode, and its
  draw counts, texture memory and pass timings need main mode.
- **Still renders** (developed thumbnails, look tiles, perspective analysis and
  export) use a second engine in its own worker: `engine/stills.ts` (`StillRenderer`,
  one render or Remove crop at a time), `engine/stills.worker.ts`, and the page's handle
  `library/stillclient.ts` (`stillEngine()`). Export moves each decode into the worker, and
  its Remove spots are planned and inferred from the page (`library/removal.ts`
  `prepareRemovals`, native IPC) while each crop's model input is prepared in the worker
  (`removeInput`). Without OffscreenCanvas WebGL2 the same renderer runs on the page.
- **LUTs in the workers:** only the page loads LUT files (`engine/lutstore.ts`); each worker's
  store mirrors it (`mirrorLuts`), brought up to date before each render by
  `engine/assetsync.ts`. The page keeps the most recently used LUTs up to `LUT_BUDGET_BYTES`
  (64 MiB; a film stock is 6.3 MiB) and loads one again when asked; each sync also names the
  LUTs it let go (by file and id), and the workers let go of them too. The still worker does so
  after the renders already queued. Kept without a bound, browsing every look once held 477 MiB
  in the page and again in the still worker for the rest of the session (issue #3).
- **Thumbnails** (`library/thumbs.ts`): camera thumbnails and developed thumbnails of frames off
  screen are kept up to `ORIGINALS_BYTES` and `DEVELOPED_BYTES`, least recently shown let go
  first; scrolled back into view, they are read again from Rust's disk cache (or developed again).

## RAW files

RAW noise reduction runs locally through RawNIND or NoiseTamer on ONNX Runtime on demand,
before capture sharpening and lens correction. `noise_cache.rs` serializes inference,
retains one full-resolution source/result pair in memory and bounds its disk cache
to 4 GiB and admits sources up to 128 MP. Both are pinned downloads. RawNIND
denoises the demosaiced scene-linear RGB. NoiseTamer (any Bayer camera) is a separate program, not part of Emulsion: `noisetamer.rs` writes the mosaic to a file, black at 0 and white at 1, with
the camera, ISO and the photo's noise (`photo_noise.rs`), runs the program, and puts the clean mosaic it gives back into
the CFA, which a second LibRaw decode demosaics and white-balances. The program stops when Emulsion does. The denoised CFA keeps
fractions of a raw count: `emu_raw_decode_cfa` scales it with the black and white levels to
fill LibRaw's 16-bit input, since whole counts left colour patches in near-black shadows. It is Bayer-only; the
decoder reports the CFA layout and X-Trans files are refused. An OM-3 photo starts with NoiseTamer
and Strand detail 1, Faithful (`noiseDefaultsFor`); other cameras start with RawNIND. Full-resolution payloads
pack borrowed RGB32F planes directly into their final RGBA16F buffer, avoiding
float-plane clones. Identity includes canonical source path, size, nanosecond mtime,
decode version/baseline and the pinned model (or NoiseTamer's version); amount and virtual-copy identity do
not rerun inference. CoreML falls back to CPU on initialization or inference failure.
The runtime session is explicitly released on application exit.

When requested, decoder payload flag 8 appends a second RGBA16F pixel array after
the original pixels. Both arrays derive from the same full-resolution decode and
retain camera/lens/white-point metadata. `Engine.noiseReduced` blends them using
the recipe's `noiseReduction.amount` in a cached source pass; fresh texture identity
invalidates downstream analysis maps. Before bypasses it; Split composites two
finished frames. Develop's preview/full caches distinguish enabled/disabled
sources, while amount changes only render. Thumbnails, look previews and export
request the same pair. Export errors instead of substituting an undenoised source.
The setting is off for legacy/new photos, RAW only, and travels with Detail presets,
copy/paste, undo/redo and sidecars. The enabled amount starts at 100.

**Strand detail** (`noiseReduction.strands`, 0 to 2, only for NoiseTamer) is
added in the same cached pass: `StrandDetailGpu` (`engine/strandsgpu.ts`, reference
`engine/strands.ts`) builds two luminance deltas from the denoised texture once per input, ISO and
scale (a structure tensor, then seven scales of steered second-derivative filters), and the blend
adds `amount × (faithful F + matched M)` along each denoised pixel's colour. The slider and Amount
only redraw that blend; the strand key is part of `noiseMade` and of the capture cache's key. A
whole 20 MP photo holds about 0.7 GiB while the deltas are built and keeps 80 MiB. A shrunken
preview leaves out scales finer than 0.45 of its pixels. See NOTICE.md for the method and its fits.

Assets are resolved from `EMULSION_DENOISE_ASSETS`, the in-app download
(`app_data_dir()/ai-models`: darktable-ai's `rawdenoise-nind` package, `noisetamer-1.0.0`, and the ONNX Runtime
shared with masks and Remove, fetched only from the panel's sized Download button), then
`setup.py` folders: `app_data_dir()/denoise`, `resource_dir()/denoise` or the development
probe assets directory. Turning the setting on without a model offers the download instead;
a finished install reloads a photo that failed for want of it. Runtime/model are never
loaded for ordinary decoding. See [setup and probe](../tools/denoise/README.md)
and [measured findings](research/ai-noise-reduction.md).

LibRaw 0.22.3 is vendored in `src-tauri/vendor/libraw` and compiled into the app by `build.rs`, always optimised and without LCMS or libjpeg. On macOS the build enables LibRaw's existing OpenMP loops when LLVM's runtime is installed (see README), links it statically, and caps each decode at four threads; no extra runtime installation is needed. A missing runtime warns and falls back to serial decoding; `EMULSION_LIBRAW_SERIAL=1` forces that reference build. `native/raw_shim.cpp` is a small C interface over it; `raw.rs` calls it. The `image` dependency is also optimized in development: otherwise preview resizing competes with full-resolution decoding for seconds. Measured zoom-to-detail stages and the remaining latency are in [zoom-detail.md](research/zoom-detail.md).

- **Preparing zoom detail:** as soon as the active Develop preview is available, `prepareFullImage` prepares its exact ordinary decode in the existing 512 MiB payload cache without changing Fit. For an eligible RAW with capture sharpening enabled, its completion also uploads the active full source and starts the independent idle capture cache described above. Only one background decode runs and only the latest photo can wait; foreground zoom shares its keyed request or starts immediately. Pending work is cancelled on navigation/edit/unmount; already-running LibRaw calls finish. Payloads over 256 MiB and noise-reduction decodes are not prepared speculatively. `ImageLoadCache` generations prevent old completions after a clear from repopulating the cache or removing newer requests.
- **Decoding:** LibRaw applies the white balance as shot, demosaics and returns 16-bit linear camera RGB, oriented. Bayer sensors are demosaiced with darktable's RCD (`vendor/darktable-demosaic`, through LibRaw's demosaic hook in `raw_shim.cpp`) instead of LibRaw's AHD: measured against ground truth binned from real OM-3 and ZV-1 mosaics, it had less error on every frame, less false colour and less invented fine detail, and it keeps every measured sample. X-Trans keeps LibRaw's Markesteijn, and 4-colour, irregular and Fuji SuperCCD patterns keep LibRaw's own choice. Previews (2560 px and under) use LibRaw's half-size mode, which skips the demosaic and is several times faster; zoom to detail and export decode at full size.
- **Colour:** `raw.rs` converts camera RGB to Rec.2020 from the camera's XYZ matrix, the same way dcraw converts to sRGB (a test checks it reproduces LibRaw's sRGB matrix). For DNGs the shim takes the file's own matrix (D65 ColorMatrix × CameraCalibration × AnalogBalance, built as LibRaw's `identify` builds its `cmatrix`; presence is read from the values, as LibRaw flags those tags only on its per-IFD copies) rather than LibRaw's camera table, which has no entry for most phones and converters. Cameras LibRaw reads but has no colour data for can borrow a same-sensor camera's matrix from `SAME_SENSOR`; the OM-3 uses the OM-1's.
- **JPEG XL DNGs** (DNG 1.7: Apple ProRAW 48 MP, DxO PureRAW 6): LibRaw's placeholder loader is filled in (`vendor/libraw/src/decoders/dng.cpp`) and decodes each tile with jxl-oxide (`jxl.rs`). The tile's integer range is the codestream's own bit depth: Apple codes 10-bit samples in 16-bit JPEG XL.
- **Resizing** float images uses `decode::resize_rgb32f`, the image crate's triangle filter without its clamp to 0..1, so previews keep RAW highlights (clipping sits at the camera metadata’s total `baselineGain`) and negative out-of-gamut values.
- **Exposure:** LibRaw's output has sensor clipping at 1.0. `BASELINE_GAIN` (1.8) scales it so a RAW lands at about the brightness of the camera's own JPEG; the ignored test `calibrate_baseline_gain` measures this over sample files. Fuji X/GFX RAFs add their recorded highlight-preservation correction: DR200 ×2 (+1 EV), DR400 ×4 (+2 EV), DR100 unchanged. LibRaw supplies `DynamicRangeSetting` (0x1402), selecting `DevelopmentDynamicRange` (0x1403) for Manual or `AutoDynamicRange` (0x140b) for Auto; missing/unsupported metadata, legacy SuperCCD cameras and DNGs keep their previous scale. This restores the extra DR exposure relative to DR100; it does not reproduce Fuji's JPEG highlight curve or Adobe's rendering. The total gain travels in `CameraMetadata.baselineGain`. `working_to_camera`, profiled denoise's domain matrices and AI denoise remove/restore that same total. AI cache IDs are versioned and Remove patch IDs include changed RAW gain; embedded camera JPEG thumbnails need no invalidation. Other decoded/developed caches live only for the session.

Existing saved edits retain their values and use the corrected RAW source. A DR200/400 photo whose saved Exposure already compensates for the darker old decode will brighten further and may need that adjustment reduced. No sidecars or original RAWs are rewritten. A full app restart clears session caches when testing the decoder change.

The ignored `fuji_dr_real_decode_compensates_without_changing_sensor_values` regression uses independent copies of a real RAF, changes only the manual/Auto DR tags, and checks exact ×1/×2/×4 floating pixels and the camera-space inverse. Run with `OMP_THREAD_LIMIT=1 EMULSION_DR_RAW=/path/to/manual.RAF cargo test --lib fuji_dr_real_decode -- --ignored --nocapture` from `src-tauri`; add `EMULSION_DR_FULL=1` for full-resolution/export decoding. Single-thread LibRaw makes the pixel comparison deterministic; production parallel decoding stays unchanged.
- **Thumbnails** come from the camera's embedded preview, so the grid shows the camera's rendering until a frame is developed.

To update LibRaw, replace `src`, `libraw` and `internal` in the vendor folder from a release tarball, check its checksum, reapply the two "Emulsion:" edits (JPEG XL loader in `dng.cpp`, its flags in `decoder_info.cpp`), and rerun the RAW tests (with `EMULSION_JXL_DNG` set) and calibration.

## White balance

Every source carries its as-shot white point (CIE xy): LibRaw's camera multipliers through the camera matrix for RAWs (`raw.rs`, sent in the decode header and read for the whole folder in the background by `white_points`), and D65 for everything else. A recipe's white balance is an absolute temperature and tint; `engine/whitebalance.ts` turns it into a white point (darktable's daylight and blackbody formulas, tint at right angles to the locus) and the exposure stage applies CAT16 from the as-shot white to it, which is the identity when nothing changes. Apple ProRAW records its white balance in AnalogBalance with AsShotNeutral 1, 1, 1, so a DNG's as-shot white depends on the shim including AnalogBalance in the matrix. Thumbnails and stock tiles use the same white point as the develop view, and the developed-thumbnail cache is keyed on it. The eyedropper averages a small patch of scene light before white balance (`Engine.sampleScene`) and solves for the white that makes it neutral.

## Recipes

A recipe (`film/recipe.ts`) is everything about how one frame is developed: stock, push or pull, scanner, and the slider values. `normalizeRecipe` validates anything read from disk: unknown stocks fall back to the default and out-of-range values are clamped, so an old or hand-edited sidecar can never break the app.

## Catalog edit storage

`src-tauri/src/edit_store.rs` owns authoritative edits, their history and optional exports. Saves, scans, embedded-metadata eligibility, global keyword edits and Earlier edits all use this module. The IPC names `write_sidecar` and `sidecar_history` remain compatible with existing callers but now access the catalog. The webview debounces saves, serializes each source family, retains failed payloads and offers a persistent Retry saving action. A failed flush blocks quitting, restarting, folder changes and backups.

Schema 2 adds `edits` (one complete envelope per source path, independent of folder membership) and `edit_recovery` (distinct former cache rows and externally changed portable files). The source's recipe, marks, metadata, copies, timestamps, XMP sync and bounded history live together in the authoritative envelope. Empty/reset records remain present. The `photos` table remains an index, with duplicate listings under nested roots; on load, its editing fields and copy membership are overlaid from `edits`.

Before upgrading an existing schema-1 catalog, a consistent snapshot is published without overwriting an earlier one at `backups/before-catalog-edits/library.db`. SQLite serializes schema upgrades, and older versions refuse schema 2. Before restoring the UI on launch, available legacy sources import individually in transactions: archive former cache rows, insert and verify the complete envelope, and record the original sidecar bytes and digest. Progress is shown during startup. Interrupted work resumes on the next launch; offline sources stay pending and can migrate when their folder is reopened. Corrupt, unsupported or unreadable files are reported and never treated as empty. Originals and legacy files are left untouched.

After migration, catalog records always win over leftover JSON. Optional exports are off by default and independently controlled by `editStorage` preferences in the catalog. A save commits the catalog before writing an optional JSON or XMP sidecar; an export failure states that the catalog save succeeded. Legacy readers remain available for users who skip versions. Conflicting cache families can be restored, including marks, metadata and copies, through Earlier edits with undo. Raw recovery material is kept without history pruning. This migration does not delete old sidecars or implement cleanup.

## Sidecars

The optional portable export uses the same envelope as legacy Emulsion: `<photo file name>.emulsion.json`, next to the photo. For example:

```json
{
  "format": "emulsion",
  "version": 1,
  "updated": 1793302849059,
  "recipe": {
    "v": 1,
    "stock": "cinestill800t",
    "push": 1,
    "scanner": "frontier",
    "exposure": 0,
    "contrast": 0,
    "saturation": 0,
    "warmth": 0,
    "tint": 0,
    "halation": 80,
    "glow": 15,
    "vignette": 20,
    "grain": 46,
    "grainSize": 115
  }
}
```

Version 2 adds an optional `copies` array to this envelope. Each copy has a permanent `id`, a user-visible `name`, and independent `recipe`, `rating`, `label` and `flag` values (`pick`, `reject` or absent; a `heart: true` from before flags reads as a pick and is never written again). The top-level values still describe the original frame; version 1 files read unchanged. An unedited, unrated virtual copy still keeps its entry, and any copies keep the sidecar even if the original is reset. Catalog records and optional exports retain explicit empty states, so old copies cannot reappear after a reset.

`library/copies.ts` separates frame identity (`photoId`: source path plus copy id) from source identity (`Photo.path`). Selection, recipe and mark edits, undo history, crop drafts, histogram ownership, custom-look drafts, React keys and developed thumbnails use frame identity. Decode caches, original thumbnails, EXIF and camera/lens metadata use the shared source path; the grain seed is retained so a new copy initially renders identically. Import choices continue to select source files and bring in all their versions. RAW+JPEG folding ignores copies when finding pairs and keeps a JPEG with virtual copies visible.

Catalog writes atomically replace the complete envelope. Optional JSON exports write a temporary file, sync it and rename it. Every save snapshots the original and its copies together. Reset removes that frame's recipe while retaining an authoritative empty record and saved history.

**Edit history.** The catalog envelope and optional sidecar export keep earlier states of the edits (`history`: recipe and copies, oldest first, at most 20 and 4 MB), as darktable keeps the history stack in its XMP. A state is kept when it is replaced at a checkpoint: a reset, a paste, an edit of several photos, removing a copy, restoring an earlier edit (the webview passes `checkpoint` with the write), or the first change 30 minutes after the last checkpoint (`checkpoint` time in the file). Stars, tags and flags never make history. Reset preserves history in the catalog. The panel's ⋯ menu → Earlier edits lists them (`sidecar_history`).

**XMP sidecars.** Stars, the colour label, keywords and IPTC fields (Lightroom Classic's IPTC set: content, image, copyright, creator contact and status fields; the table is `FIELDS` in `xmp.rs`, mirrored by `META_FIELDS` in `library/meta.ts`) can also be shared with other apps through `<stem>.xmp` when enabled in Settings → Catalog beside the photo, Lightroom Classic's convention (`DSCF0001.RAF` → `DSCF0001.xmp`), read and written with Adobe's XMP Toolkit SDK (`src-tauri/src/xmp.rs`). Keywords and IPTC fields belong to the source file: they are saved as `meta` in the catalog envelope and its virtual copies share them; copies' own stars and labels stay in the catalog, as do picks (no standard field). A reject is written as `xmp:Rating` -1, as Bridge and darktable write it and Lightroom reads it; the stars stay in the catalog meanwhile and go back into the XMP when the reject is cleared. On a scan, a newer XMP with -1 rejects the photo and keeps its stars; a newer XMP without it un-rejects it.

- *Ownership:* one `<stem>.xmp` serves a whole stem, so a RAW owns it over a DNG over anything else (RAW+JPEG pairs), and a tie (two RAWs of one name) means nobody. A file that doesn't own it neither reads nor writes it.
- *Writing:* optional and off by default. When sharing is enabled, the catalog is committed first, then the XMP is updated with only Emulsion's changed metadata fields; existing Lightroom develop settings and other unrelated fields remain. The observed XMP timestamp is stored in the catalog. An unreadable/non-XMP file is never replaced; the catalog save remains committed and the export error is shown. Nothing is written into original photos.
- *Reading (newer wins):* `scan` takes the XMP's stars, label, keywords and fields over the catalog's when the XMP changed since Emulsion's recorded write, or (no record) is newer than its last save. darktable's `<name>.<ext>.xmp` is read when there is no `<stem>.xmp`, never written. The scan doesn't write; the next save of that photo uses the updated catalog state.
- *Embedded XMP:* after a folder opens, `embedded_metadata` reads the XMP inside photos that have no stars, label, keywords or fields of their own and no XMP sidecar (in-camera ratings), in the background (~1 ms a JPEG, ~20 ms a RAF, in parallel). It is shown, not saved, until the photo is next edited or marked.

The Keywords and Metadata tab of the control panel edits them for the selected photos (`ui/MetadataControls.tsx`, `library/meta.ts`): one undo step per change (`editMeta`, a `meta` history change per source), mixed values shown as "Mixed", keywords on only some photos dashed (click to add to all). Smart collections have a Keyword rule.

**Camera filter.** The Library bar's Metadata toggle docks a row of pickers under it (`ui/MetadataFilters.tsx`): Camera lists the cameras of the shown source with their photo counts (`library/cameras.ts`), Keyword the keywords. Elsewhere (Develop's Images pane, the filmstrip) a set camera or keyword shows only as a chip that clears it. A photo's camera is the EXIF Make and Model its capture metadata read joined, or LibRaw's when the EXIF can't be read, and the two name one camera differently (`FUJIFILM X-T30 II` and `Fujifilm X-T30 II`, `OM Digital Solutions OM-3` and `Olympus OM-3`), so a camera is known by its model with the make and a repeated brand removed, and shown as brand and model. Photos whose capture metadata hasn't been read yet match no camera until it has.

**Keyword hierarchy.** A keyword is its path from the top, levels separated by `|` as in `lr:hierarchicalSubject` (`Places|UK|Kent`); a top-level keyword is just its name. Typing `Places > UK > Kent` (or `Kent < UK < Places`) makes one, and a name alone that names exactly one keyword in the library is that keyword. In the XMP, `dc:subject` gets each keyword's name and its parents' names (Lightroom's default, Include on Export, on every level) and `lr:hierarchicalSubject` the paths whenever any keyword has a parent; reading takes Lightroom's paths, then any `dc:subject` no path names. The **Keyword List** (`ui/KeywordList.tsx`, `library/keywords.ts`) shows the hierarchy of every photo in the library (the open photos and the catalog's cached folders) with counts and keywords made there that no photo has yet (`emulsion.keywordList` in settings.json, with the keywords marked Person). Its box assigns a keyword to the selected photos; its arrow sets the filter bar's keyword filter, which shows photos with that keyword or one inside it. Renaming, moving (drag onto another keyword) and deleting change every photo that has it: the open photos as one undoable step, the rest through `retag_keywords` (`src-tauri/src/keywords.rs`), which reads each photo through `edit_store` (a newer XMP wins), changes it and saves in the catalog, plus optional exports. A smart-collection Keyword rule matches a name at any level.

**Metadata presets** (`library/metapresets.ts`, `emulsion.metadataPresets` in settings.json): a named set of fields and keywords, applied to the selection as one undo step (fields replaced, keywords added). One preset may be chosen for new photos: when a folder opens, photos the catalog had not seen get it in their empty fields only, after their embedded metadata has been read, without an undo step.

**Export metadata** (`src-tauri/src/export_meta.rs`): the Export dialog's Metadata section follows Lightroom Classic's (Include: copyright only, copyright and contact, all except camera info, all; remove person info, i.e. keywords marked Person; remove location info, i.e. GPS and the place fields; write keywords as Lightroom hierarchy). One XMP packet is built per frame and embedded in the finished temporary file before it takes its name, through the XMP Toolkit, whose JPEG and TIFF handlers also write native EXIF/TIFF tags and IPTC-IIM; PNG gets the XMP. Camera EXIF comes from the original through the toolkit (JPEG, TIFF, DNG, TIFF-based RAWs), else from a RAW's embedded JPEG preview (RAF, CR3), else LibRaw's make, model and exposure; what describes the original file (pixel size, orientation, compression, colour space) is dropped or set for the export (upright, sRGB).

## Camera defaults

Settings › RAW defaults chooses the preset an unedited RAW develops with, for all cameras or for one (`library/cameradefaults.ts`, `emulsion.cameraDefaults` in settings.json; cameras are matched by `cameras.ts`'s key, so LibRaw's and EXIF's names for one camera agree). It is read live: `uneditedRecipe` (`film/recipe.ts`) applies the preset on top of Emulsion Standard or the film simulation's look, through the function `setRawDefault` registers. Nothing is written into the photo, which stays unedited until it is changed; its first edit then saves the whole recipe. So anything that develops, decodes or exports a photo must read `photo.recipe ?? uneditedRecipe(photo)`, never `photo.recipe` alone (a default can turn AI Noise Reduction on, which changes the decode), and a memo over it must depend on `useCameraDefaultsVersion()`. A model that turns out not to be for a photo's sensor (NoiseTamer on X-Trans, from a default for all cameras) is left out for that photo and it decodes again (`defaultNoiseRefused`, called where a decode fails). Thumbnails of unedited RAWs are developed only when a default applies, without AI Noise Reduction or hot pixel repair; the import grid always shows the camera's previews. Reset photo returns to the default; Reset sliders goes to Emulsion's own values.

## App data and backups

The app data folder holds `looks/`, `presets/`, `settings.json` and `library.db`. `settings.json` holds what the webview used to keep in localStorage and matters beyond one window: preset and look favourites, preset collections, export defaults and presets, catalog backup settings (`library/appsettings.ts`, keys in `APP_SETTING_KEYS`; moved from localStorage once). Interface preferences stay in localStorage.

**The library catalog** is `library.db`, SQLite through rusqlite (`src-tauri/src/catalog.rs`, schema version in `PRAGMA user_version`; a newer catalog is refused, never downgraded). Tables: `roots` (folders in the library), `photos` (one row per photo per folder, nested folders listing a photo under each, keyed by folder, path and virtual-copy id, with its position and the interface's `Photo` JSON), `folder_imports` (which files of each folder were imported) and `kv` (`imports`, `collections`, `targetCollectionId`). `library/catalogdb.ts` reads it in `main.tsx` after the settings, before the app is imported, so `useCatalog` and `folders.ts` start from it synchronously; the first time, it moves the old folder index and import choices from localStorage and the imports and collections from `settings.json` into it, then removes them there. The interface keeps the catalog in memory; `CatalogDiff` compares it with what was last written (by reference, then JSON) and `catalog_write` applies only the change in one transaction. If the catalog can't be opened, the app says so, starts with an empty library and writes nothing. Outside the app (tests, the probe) everything stays in localStorage. The `edits` table is authoritative for migrated photos; sidecar import is used only for sources without an edit record.

**Catalog backups** follow Lightroom Classic. Quitting by any route (⌘Q, the Dock, logging out, the close button) runs `requestQuit` (`ui/CatalogBackupDialog.tsx`): flush edit saves and the catalog index, offer a backup when due (every quit, daily, weekly by default, monthly or never), then `quit_now`. On macOS, tao's app delegate doesn't answer `applicationShouldTerminate:`, so `src-tauri/src/quit.rs` adds that method: until the page approves, it cancels termination and emits `quit-requested` (a logout is cancelled and must be repeated); if the page doesn't acknowledge within 4 s, Rust quits anyway. A backup (`catalog::backup`) optionally runs `PRAGMA integrity_check`, copies with `VACUUM INTO`, zips it as `Emulsion Catalog <YYYY-MM-DD HHMM>.zip` in the chosen folder (default `~/Pictures/Emulsion/Backups`), keeps the newest 10 there, then optionally optimises (`PRAGMA optimize; VACUUM`). Restore checks a zip (ours, not newer, intact), keeps the current catalog as a backup in `backups/catalog/` in the data folder, swaps the file and reloads. Emulsion › Back Up Catalog…, Restore Catalog from Backup… and Settings › Catalog run the same code.

`src-tauri/src/app_data.rs` snapshots those (the catalog through `VACUUM INTO`) into `backups/<local date>/` on the first launch of each day (15 kept) and into `backups/before-<new>-from-<old>/` on a version change (5 kept), as darktable snapshots `data.db`. LUTs are hard-linked, so every writer in those folders must replace files by rename, never rewrite in place. The app menu has Export Settings (a zip, `.emulsion-settings`), Import Settings, Restore Settings from Backup and Show Backups in Finder (`library/backups.ts`). Import and restore merge (files added or replaced, never deleted; settings key by key), snapshot what was there first (`before-restore-…`), then reload the window. Choosing LUT None only disables the creative LUT and retains the adjustments.

## Adding or replacing a stage

1. Write a TypeScript reference of the maths with unit tests, like `engine/tone.ts`.
2. Add or edit the GLSL file in `shaders/stages/` and its call in `develop.frag.glsl`.
3. Map recipe values to uniforms in `engine/params.ts` and test them in `params.test.ts`.
4. If the stage needs new recipe fields, add them to `Recipe`, `defaultRecipe` and `SLIDERS`. Bump `RECIPE_VERSION` only if old sidecars need migrating.
5. Check the result numerically with the engine probe (below).

## Testing

- `npm test`: unit tests for the tone curve, colour balance, colour matrices, uniforms, recipes, shader assembly, blur geometry and the image payload.
- `cargo test` in `src-tauri`: scanning, sidecars, decoding (8 and 16-bit), RAW colour conversion, thumbnail caching and export.
- **Engine probe** (`tools/probe`): renders a synthetic frame through the real engine in any browser and reports pixel values for the original, a look with effects off, halation and glow. Build it with `npm run probe`, serve `tools/probe/dist` over HTTP and open it; results are on `window.result`. Use it to check that a ported module matches its reference numerically. It also runs single stages over test colours at 32-bit float precision and reports their largest relative error against the TypeScript references: colour balance (`result.colorBalance`, under 0.03% at the port), tone (`result.tone`, under 0.001%), tone equalizer per pixel and edge-aware (`result.toneEqualizer`) and the input-to-original round trip (`result.roundTrip`). Without a server, run `chrome --headless --allow-file-access-from-files --virtual-time-budget=20000 --dump-dom tools/probe/dist/index.html` and read the JSON in `<pre id="result">`.


## Workspace presentation

`View` is Library/Develop. Library owns an independent `libraryView` (Grid/Loupe)
and optional `loupeFullscreen` presentation state. `ui/Library.tsx` keeps source
navigation, collection/folder controls and filters available around `ui/LibraryLoupe.tsx`.
A virtualized `ui/LibraryImageRail.tsx` beside Loupe reuses Develop's `ImageFrame` tiles
with original thumbnails (including edited RAWs), so it never starts RAW development.
Equal-height rows reserve room for marks; fractional row measurements and inner-list
spacers keep long carousels accurate. Active navigation reveals the current tile,
including after returning from fullscreen; manual scrolling preserves the active photo.
Source context and photo details use compact rows; Fit/100% lives in the photo toolbar
so the image stage has no control overlay or reserved zoom row. The Grid stays mounted but hidden to retain scroll
and layout state. Its original batch marking controls and Auto Advance are also available.
Double-click/E/Enter opens the Grid photo in Loupe; G returns to Grid; D opens Develop.
Enter in Loupe opens Develop unless a focused native control owns activation.

F or the Loupe's fullscreen button explicitly expands the existing preview. CSS hides
Library chrome without remounting the preview or losing zoom/pan. Escape/F restores
embedded Loupe; Escape again returns to Grid. Native fullscreen changes are serialized
and preserve a previously fullscreen window. Browser fixtures use the full window.
Opening Loupe itself never changes native fullscreen. Choosing another workspace/source
clears the explicit fullscreen presentation.

`cull_preview` returns an oriented JPEG: LibRaw's embedded camera image for a RAW,
otherwise the tagged raster converted to sRGB by the existing decoder. It never
falls back to developing a RAW. Previews are encoded at JPEG quality 95, without
upscaling, with an 8192 px long-edge ceiling. 100% means one returned preview pixel
per device pixel, not one sensor pixel. Camera/original previews deliberately exclude
Develop edits and a virtual copy's crop. Missing previews offer retry/skip.
`ui/cullpreviews.ts` serializes reads and prioritizes the active source, then its next
and previous neighbours; navigation replaces queued work. File size/mtime invalidate
entries and virtual copies share source bytes. At most three entries and approximately
96 MiB of retained decoded pixels are cached (one oversized active image is allowed);
URLs are revoked on eviction, exit and late completion. Native decode/transient browser
allocations are additional to that cache estimate.

Loupe navigation and ordinary carousel clicks move active focus without altering the
Library's batch selection. `targets` returns only the shown active frame in Loupe, so
buttons, keys and menu marks cannot affect a previous grid selection. Grid keeps batch
marking. Filters/source/selected-only navigation, undo and saved marks use the existing
store. A filter with no matches hides the prior active preview and marking controls;
Clear filters restores browsing. Shift/Cmd carousel clicks still explicitly change
selection. Returning to Grid retains its selection.

`ui/workspace.ts` owns application preferences for one/two image columns and the selected control stage. Workflow is the only layout; older Classic preferences normalize to Workflow while retaining columns and stage. These preferences are outside photo recipes and sidecars. The control tabs use stable section IDs; a keyed registry follows their membership/order while keeping module view state mounted. They change presentation rather than image-processing order. White balance, Exposure and HDR have independent reset field sets.


The workspace menu offers **Standard workspace** and **Minimal** as built-in choices,
plus editable personal workspaces. Minimal is a bundled snapshot of the saved
Develop / Color / Masks layout (`ui/minimal-workspace.json`), rendered through the
same control catalogue as personal workspaces. Its tab selection is independent
(`emulsion.minimal-tab` in localStorage); using it never overwrites a saved personal
layout. `getControlLayout`, `useControlLayout` and `setControlWorkspaceTab` route
panels and mask-tool navigation to the selected layout.

Develop owns zoom, before/split and crop state; its toolbar sits over the photo column. Masks are edited on the photo (`MaskOverlay`) while the Masks tab is open; which mask is selected and the armed tool live in `ui/maskui.ts`, outside the recipe. A fixed bar below the photo holds frame/file details and flag/stars/colour tags; the right pane is reserved for editing controls. The Images browser shares the existing thumbnail, filtering, marking, RAW+JPEG folding and selection operations. Its header search icon, and the same icon in the Library bar (`ui/ImageSearch.tsx`), opens a compact filename-search popover. A case-insensitive partial filename narrows the current source, combining with the existing filters and navigation. The session-only `imageSearch` query is one search shared by the Library grid, the filmstrip and the Images pane, like the filters; it never changes the active edit as it is typed. Enter opens the first match, Escape clears and closes, and dismissal retains a visibly active search icon. The Library bar scrolls sideways, so its field is placed with fixed positioning under the icon. Changing columns affects the sidebar grid and up/down navigation stride, not recipes or selection.


### Library membership, disk discovery and Import mode

The Library's folder tree and photo grid contain imported entries. `library/membership.ts`
keeps membership independent of disk contents: explicit imports add paths to a saved snapshot,
and old automatic-sync memberships migrate to snapshots. Missing entries retain their cached
edits until Sync explicitly removes them; removal only clears library references, never source
files or sidecars. Collections and import-session references are cleaned at the same time.

**Remove from Library and Delete from Disk** (`ui/RemovePhotosDialog.tsx`, opened by ⌫/Delete,
the photo's right-click menu and the Photo menu) act on the targeted originals, each with the
JPEG folded into it and all its virtual copies; targeted virtual copies whose original isn't
targeted are only removed as copies (undoably, and without the dialog when they are all there
is). Both go through `forgetSources` in `store.ts`, the same clean-up Sync uses, and choose the
next photo. Remove leaves original files, sidecars and catalog edit records intact, so re-importing in the same catalog restores the edits.
Delete flushes pending saves, then `trash_photos` (`src-tauri/src/trash.rs`) moves each photo
to the macOS Trash through `NSFileManager` (Finder's Put Back works; nothing is deleted outright)
with its `.emulsion.json`, darktable's `<name>.<ext>.xmp`, and `<stem>.xmp` only when no other
photo of that stem stays. A photo that couldn't be moved stays in the library. Neither is on
Emulsion's undo stack. ⌫ is deferred until every listener has seen it, so a tool that takes the
key (a selected Remove spot, a curve point) prevents the dialog.

`list_folder_photos` in `src-tauri/src/library.rs` lists supported files and modified times
without sidecar, EXIF or preview reads. `library/disks.ts` deduplicates pending scans and compares
listings with the imported index. Scans run on folder selection, visible folder mounting and
window focus; Sync rechecks before applying changes. An unavailable root is an error, and a
partial scan cannot mark entries as missing. There is no filesystem watcher.

`ui/TopBar.tsx` owns the compact source breadcrumb and Sync dialog. On macOS the top bar
is also the window's title bar (`ui/windowchrome.ts` leaves room for the window buttons, except in
fullscreen). The Library has 40 px of header, 40 px of filters and a single 32 px bottom bar. Import is a full-window mode with a disk
sidebar and a virtualized checkbox grid. `library/importer.ts` holds its temporary selection and
presentation options. Cancel/Escape restores the prior Library source, selection and undo
history; completion records only new additions and returns to the imported folder. Originals
are referenced in place. File > Import uses Cmd/Ctrl-I (Cmd/Ctrl-O remains a keyboard alias), and
File > Sync Folder opens the same reconciliation dialog as the header and folder context menu.

Browser verification: `node tools/browser-tests/cdp-timing.mjs library-handoff`; set
`VIEWPORT=1440x900` and `SHOT=.scratch/library-handoff.png` to capture a fixed viewport, or pass
`screen=library`, `screen=sync`, or `screen=import` as the second argument to stop on that screen.


### Film grain colour

Film grain adds independent channel draws from the same Boolean model (IPOL section 5.2),
with different seeded block offsets on its existing bake. Their tone-corrected print residuals
contribute only chroma: the existing luma grain, softening, scanner calibration and zoom behavior
remain. Amount and Speed scale brightness and colour grain together. This chroma-only composition
is an agreed Emulsion extension, with no separate colour strength or channel-specific sizing.

The output delta is RG for monochrome softening/grain; colour uses RGBA16F, BA storing the red
and blue coordinates of the zero-luma chroma residual (green reconstructed using Rec.709 weights).
Scalar RGB draws accumulate only BA, with blend state restored before every yield. A finished
delta is published only after mono and all three colour draws complete. The cache includes effective
colour mode, so a live view cannot reuse coloured grain for a monochrome look. Chroma contracts
into gamut around the clamped mono result, preserving its display luma at RGB boundaries.

Known B&W stocks, active grey mixers and monochrome colour-balance looks, and full photo
desaturation select monochrome grain automatically. Colour is otherwise built into Film grain,
with no separate recipe setting or checkbox. Standard rendering is unchanged.
