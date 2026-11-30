# Frontier Scan, next: Auto levelling on the negative, then Hypertone

Plan of 30 November 2026. It builds on Film Scan (branch `film-scan`, `f206e29`; [film-scan.md](film-scan.md)) and follows the action plan [sp500-scanner.md](../research/sp500-scanner.md). The patent values are in [film-scanning.md §8](../research/film-scanning.md); `film-scan.md` and `film-scanning.md` are on the `film-scan` branch, so start this work from that branch once it merges, or rebase onto it.

**Sourcing.** Everything here comes from Fujifilm's published patents (implemented from their text), darktable's negadoctor, spektrafilm's data, and our own reference scenes. No vendor software, binaries, decompiled code or extracted tables are used. Where a patent gives no value, this plan proposes a grounded default and marks it **our choice**. Those defaults need Oli's OK before they ship (see the questions at the end).

## Status (30 November)

**Part 1 built** on branch `feat/scan-auto` (from `film-scan`). Oli's answers to the questions at the end: the label **Auto levels** as an Off/On toggle; measuring at Exposure 0 and as-shot white balance; the our-choice defaults as proposed.

What the patents' text changed (read in full while building; Oli chose both options on 30 November):

- **US6665434 has two corrections, not one.** Its grey-axis fit (steps 160–192) is pooled over the roll and corrects the film and its processing, which Film Scan's per-stock grey balance already does. The per-frame correction is the light-source correction C = α·HL (steps 102–126, 216), applied after the grey balance and gated by T and H. So Auto applies C as a per-channel offset (a = 1) and does not fit slopes; the slope clamp is not needed. A light source's colour is a log-exposure shift per channel, which after the grey balance is a density offset.
- **Small casts stay.** Below the gate (H < 0.15 D on the plane, about 0.18 D in one channel) a frame is left alone, as the patent leaves daylight frames. The plan's check of a +0.1 D cast became two checks: a +0.4 D cast is removed within 0.01 D, and a +0.1 D cast is kept.
- **The highlight and shadow points** of US6160634 (and its k1:k2:k3 weights, which combine its roll-accumulated, per-frame and standardised detectors) were only needed for the grey-axis fit, so they are not used. The highlight pixels of US6665434's step 106 are the top 5 % of the grey candidates in 0.05 D bins.
- **Mid grey across a bracket** stays within 2.8 8-bit steps from −2 to +2 stops (Gold 200), not one: the patent levels the frame's mean density, and the film's toe and shoulder bend the relation between mean density and mid grey. Without Auto the same bracket moves mid grey by 20 to 60 steps.

Every our-choice value and the deviations are in the `scanauto.ts` header and `NOTICE.md`.

Results:

- **Split lattice.** The engine renders today's Scan unchanged: the split against the old lattice differs by at most 1 code value (rounding). The lattice is now within 0.016 of an 8-bit step of the scan computed directly (0.37 before), as density interpolates better than the finished scan. `engineFilmScan` is 1.52 against the exact reference, for the old lattice as well; the remaining error is in the output stage on one saturated magenta. The shader's finish matches the reference to 1.7e-5 relative.
- **negadoctor in the shader is analytic.** `develop-cost.ts ?scan`, the finish chained 8 times: analytic 58.4–60.6 ms, lattice alone 58.1–60.1 ms, a baked 256-point curve 62.9–64.6 ms (its texel fetches depend on each other). The curve would also only approximate the formula.
- **Stock constants** (11 films): Lth 10.5–13.1 on the 0–100 scale, the neutral floor 3.6–8.5, hue tolerance 7.4–10°, Dpr 0.75–0.85 D.
- **Probe `?scanauto`:** GPU prescan within 7e-7 D of the reference, levels within 3e-7; the engine with Auto on within 1.4–2.1 8-bit steps of film.ts (1.2–1.5 with Auto off; the worst are dark values, from the output stage); 0 measurements across Exposure and white balance changes.
- **`npm run check`** passes (1325 tests, 177 Rust).
- **In-app timing** (`tools/perf/inapp.mjs`, `CATALOG=real FILL=22000`, X-T30 II RAF 1OKK6594 on Gold 200 Scan, sliders and combo). Auto on: Exposure 49.4 fps (controls 57.1, worst frame 107 ms), Texture 47.2 (56.8, 137 ms), Dehaze 45.8 (53.5, 80 ms), comboExposure 50.7 (56.3, 65 ms) fail; comboTexture 54 (60, 18 ms) and comboDehaze 55.9 (59.9, 19 ms) pass. Auto off on the same photo fails the same four by the same margins (51.9, 49.4, 44.6, 50.3 fps; worst frames 91, 120, 98, 80 ms), so they are not Auto's: the controls' misses are main-thread long tasks of 70–100 ms in the first drags while the engine (in its worker) takes 0 ms of that thread. With the engine on the page (`VITE_ENGINE=main`) no drag drew the prescan (`scanAutoP@128x128` absent from every drag's draws): Exposure, white balance and the other sliders never measure again.

**Part 2 built** on branch `feat/scan-hypertone` (from `feat/scan-auto`), as the Part 2 build plan below describes, with one change: tap 15 renders at the map's size (512 px on the long edge), where the source's mipmaps average it, instead of twice the size averaged 2 × 2.

- **Probe `?hypertone`** (1024 × 682 scene on Gold 200 scanned, Hypertone 100):
  - The GPU map is within 0.002 D of the reference.
  - Zoomed regions match the whole render within 1 step, from the full source and from a half-size preview, with Film structure and with a crop.
  - Slider 0 renders identically to off.
  - The map is remade on Exposure, not on Hypertone's own slider or Film structure.
- **Engine against `film.ts`:** within 1.5 steps everywhere except 25 of 5,034 samples on the ColorChecker orange-yellow, up to 4.2 steps (1.5 with Hypertone off), from the output stage on a saturated colour. At 100, Hypertone moves values by up to 138 steps.
- **In-app timing** (`CATALOG=real FILL=22000`, 1OKK6594.RAF, Gold 200 Scan, Auto on): the Exposure drag runs at about 47 fps (GPU 36–37 ms per frame) with Hypertone 100, against 53 fps (33 ms) with it off in the same session. The other drags are within noise of off. The map adds five small draws per frame. Oli accepted the cost (30 November).
- **Label:** Oli kept the name Hypertone (30 November).
- **`npm run check`** passes (1334 tests, 177 Rust).

## Decisions (Oli, 30 November)

1. **Auto acts on the negative**, as a lab does: it corrects the scanned negative's density, between the grey balance and the inversion. Emulsion's Exposure and white balance stay as they are, on the scene before the film.
2. **Hypertone ships as a control, off by default**, with the patent's values. It comes second, after Auto.
3. **No measurements for now.** The defaults come from the patents and our reference scenes, and they stay adjustable. Fitting to real Frontier scans waits for paired data (action plan §5, milestone 3).

## Part 1: Auto

### What the user sees

- **Control:** a toggle under Development in the Look section, shown only when Development is Scan. Proposed label: **Auto levels**. Off by default. Proposed recipe field: `scanAuto?: true`. It travels with the Look in presets and Copy settings, as `filmOutput` does, and has its own history step.
- **Effect:** with Auto on, each photo is levelled the way a lab levels a frame. An under- or overexposed negative comes out at a normal brightness, and a colour cast from the light is reduced. The film's latitude, grain and colour still show the exposure.
- **Exposure and white balance still work:** Auto measures the negative as the camera exposed it (Exposure 0, as-shot white balance). Moving Exposure or white balance then changes the result as it does now, and doesn't trigger a new measurement during a drag. This is **our choice**. A lab would re-level after any exposure change, which would make the Exposure slider appear to do almost nothing.

### Engine: split the Scan lattice

Today the Scan lattice B bakes everything: read → grey balance → negadoctor → 3×3 → sRGB encode (`src/engine/filmscan.ts` `scanLattice`). Only the read is truly three-dimensional (spectral crosstalk between dyes). Everything after it is per channel, then the 3×3. So:

1. **Lattice B for Scan stores the balanced scanner density** above the base, per channel. That is `balanceDensity`'s output, the `d` in `scanOf`. Make its encoding linear in density over the lattice's range.
2. **The shader finishes the scan.** In `filmcore.glsl`, when `uFilmScan` is set, `filmDevelop` takes the density from the lattice, then:
   - applies Auto's per-channel correction: `d' = a·d + b` (two `vec3` uniforms; a = 1, b = 0 when Auto is off);
   - applies negadoctor and the 3×3 (a `mat3` uniform);
   - encodes as lattice B does (`scanEncode`).
3. **negadoctor in the shader:** either analytic (the `scanOf` formula: `exp2`, `pow` and `exp` per channel) or baked as a third 256-point curve in the film texture's curves slice. The curve needs n² ≥ 768, i.e. n ≥ 28. Choose by measured cost (`tools/browser-tests/develop-cost.ts`, the `only` and `stub` queries) and by error against the analytic form. No new texture unit is needed either way.
4. **Mirror in TypeScript:** `film.ts` and `filmscan.ts` follow the same split, so the reference and the GLSL keep one shape. With Auto off, the result must equal today's Scan within lattice precision (probe `scanLatticeWorst8bit`, currently 0.37 of an 8-bit step).

Film edges and Film softness (`filmdev.frag.glsl`) use lattice A and the couplers only, so they are unaffected.

### Engine: the measurement

Follow `AdaptiveToneGpu` (`src/engine/adaptivetonegpu.ts`): one small cached whole-photo analysis.

- **New `ScanAutoGpu`:** render the whole, uncropped photo at 128 × 128 through the input stage at Exposure 0 and as-shot white balance, then lattice A, development and the Scan lattice. Output the balanced density in float and read it back. This is the lab's prescan. Crop, zoom, output size and slider drags are not inputs, so a drag never re-measures.
- **Cache key:** photo texture, stock, film version, Auto on.
- **Export and thumbnails:** run the same analysis, so preview and export agree.
- **The maths:** in a new TypeScript reference, `src/engine/scanauto.ts`, which turns the samples into `a` and `b`.

### The maths (`scanauto.ts`)

Inputs: the 128 × 128 balanced densities (green-equivalent, from Film Scan's per-film grey balance, so a correctly lit grey is already neutral), plus the stock's grey ramp and its 18 % grey density.

1. **Find the grey candidates** (US6665434, steps 164–172):
   - Normalise each channel per frame: Dj′ = 100·(Dj − Djmin)/(Djmax − Djmin).
   - Saturation is the distance from the grey axis on the plane R + G + B = 0. Pixels above the threshold Lth are saturated. Lth has no published value. **Our choice:** set it per stock at bake time from the reference ColorChecker exposed on the film, as Film Scan sets negadoctor's pickers: halfway between the most saturated neutral patch and the least saturated colour patch.
   - Grow saturated regions into 8-neighbours of similar hue until nothing changes. The patent gives no hue tolerance. **Our choice:** the hue spread of the ColorChecker's colour patches, measured the same way. If that can't be made stable at 128², ship without growing and record it.
2. **Find the highlight and shadow points** (US6160634): the 5 % and 95 % points of the grey candidates' density histogram, in 0.05 D bins. Combine the detectors with Eq. (1)/(2), weights k = 0.2 : 0.5 : 0.3. For an underexposed negative, weight the low-density reference less, as the patent says, because the minimum density "is equal to or affected by the base density".
3. **Fit the colour correction** (US6665434, steps 174–192):
   - Weighted least squares of R on G and B on G over the grey candidates, with weights falling with distance from the highlight–shadow axis (the patent's 100 : 1 example).
   - Green stays fixed: Dr = αrg·Dr + βrg, Db = αbg·Db + βbg.
   - The slope range limit has no published value. **Our choice:** clamp α so the correction never moves a neutral by more than the stock's own grey-balance spread across its ramp.
4. **Light-source gate** (US6665434, Fig. 12): apply the colour part only when the hue-angle correlation T ≥ 0.2 and the highlight vector size H ≥ 0.15, ramping up above those values. This keeps sunsets, tungsten interiors and single-colour scenes from being neutralised. The patent pools frames across a roll; Emulsion corrects one photo at a time, so there is no pooling. Record that as a deviation.
5. **Level the exposure** (US6160634, subject density mapping):
   - Dp0 is the frame's mean green density, which the patent allows when no face or subject detector is used.
   - Dpr has no published value. **Our choice** (film-scanning §8.7): the density of the stock's own 18 % grey at normal exposure, so a correctly exposed average frame is left alone and other frames move to it.
   - Add the shift Dpr − Dp0 to every channel's b.
6. **Output:** `a` and `b` per channel, as uniforms. With Auto off, a = (1, 1, 1) and b = (0, 0, 0).

Record every **our choice** item and the no-pooling deviation in the `scanauto.ts` header and in `NOTICE.md` alongside the patents.

### Checks

1. **`scanauto.test.ts`:**
   - A grey-only scene at any exposure from −2 to +2 stops gives a = 1, and b equal to the exposure shift. Rendered mid grey lands within one 8-bit step across the bracket.
   - A frame with a red density cast of +0.1 is corrected back within 0.01 D.
   - A frame that is mostly one saturated colour (the gate) gets no colour correction.
   - With Auto off, the result equals the fixed Scan exactly.
   - Tone stays monotonic, with no new clipping in the ColorChecker black-to-white range.
2. **Split lattice:** the TypeScript reference equals today's `scanPixel` with Auto off. Probe `?film`: the GPU matches the reference for both negadoctor forms, and `engineFilmScan` stays within 1.4 steps.
3. **Probe `?scanauto`:** the GPU analysis's samples match the TypeScript reference on test photos, and `a` and `b` match.
4. **Performance:** `node tools/perf/inapp.mjs` with `CATALOG=real FILL=22000` on a Scan photo with Auto on, sliders and combo. It must pass 58 fps and 25 ms. Exposure and white balance drags must not re-run the analysis (count analyses, as `AdaptiveToneGpu.analyses` does).
5. **`npm run check`.**
6. **By hand (Oli):**
   - Toggle Auto on a bracketed or badly exposed frame.
   - Drag Exposure and white balance with Auto on.
   - Undo and redo; Copy settings and presets with Look.
   - Export and compare with the preview.
   - Try sunsets and tungsten interiors.

## Part 2: Hypertone (after Auto ships)

A spatial pass, so it can't go in the lattice.

- **Source:** US6101273 and US6987589 (film-scanning §8.3):
  - luminance Y = 0.3R + 0.59G + 0.11B of the colour-corrected signal;
  - a low-pass with a half-width of 0.5–2 mm on 135 film (**default 1 mm**), scaled with the film format;
  - compression f(Y) = α·(Y − Y0) around Y0 = 0.6, added back;
  - the patent's example rate is 1/4, i.e. α = −0.75 at full strength.
- **Control:** **Hypertone** 0–100 under Development, shown for Scan only, default 0. 100 = rate 1/4.
- **Unknowns:**
  - The patent doesn't state Y0's units. **Our choice:** express it in the scan's density so that 0.6 sits at the stock's skin-tone patch from the reference ColorChecker.
  - DRth, DRmax and αmax are unpublished, so the control sets α directly. With measurements, the default and the thresholds can be fitted later.
- **Engine:**
  - The compression belongs in the density domain, before the final encode. That is a second use of the split lattice: the scan's density exists in the shader.
  - The develop pass already uses all 16 sampler units, so the blurred luminance has to come from somewhere that exists. The options are to share the tone equalizer's luminance mask unit when Hypertone is on (the two would then be exclusive, or composed into one mask), or to make the luminance blur in its own pass from the glow or highlight pyramid (`pyramid.ts`) and sample it on a unit freed the same way.
  - Decide with a cost measurement, and write that choice into a short Part 2 plan before building.
- **Checks:**
  - TypeScript reference and GLSL twin; probe.
  - Crop and zoom don't change the result: the blur is in film millimetres, so it scales with the full frame, not the viewport.
  - Preview matches export.
  - The perf bars.

### Part 2 build plan (30 November)

Branch `feat/scan-hypertone` from `feat/scan-auto` (1581703). **Oli's answers (30 November):** the alpha of Film structure's texture (unit 5); one Hypertone slider, with no fl/fd segments; Y0 at the stock's light-skin patch.

**What the patents say, read in full.** Both read in full from Google Patents.

- **US6101273, order and signal.** LUT 12 is transmittance to image density, then LUT 15 (grey balance, brightness, gradation), then MTX 16 (colour). MTX 17 makes the luminance, Y = 0.3R + 0.59G + 0.11B (Eq. 2), or the mean of R, G and B.
- **US6101273, the blur.** LPF 18 blurs Y "in two-dimensional directions"; its type is not named. Its mask's "diameter of the half-width" is 0.5–2 mm on 135 film (0.3–3 mm acceptable), larger for larger film.
- **US6101273, the compression.** LUT 19 gives ft = f(α) + fl(αl) + fd(αd) (Eq. 1). f is a straight line of slope α < 0 through Y0, which is "within the range of 0.50 to 0.70 and corresponds to approximately the same image density as the flesh color, preferably 0.6". The scale of Y is never stated.
  - fl and fd are lines ending at Y0, with a continuous slope there. αl keeps the bright end at or below Ymax′, and αd keeps the dark end at or above Ymin′, where Ymax′ and Ymin′ bound range G of LUT 21. No values are given.
  - α(DR) is 0 below DRth and clipped at αmax above DRmax (Fig. 8). DR is Ymax − Ymin from the prescan's histogram. No values are given.
- **US6101273, recombination and rate.** Adder 20 adds LUT 19's output to the colour-corrected signal; one luminance-derived value is implied for R, G and B. The "rate of dynamic range compression" is the slope 1 + α, so rate 1/4 is α = −0.75.
- **US6987589.** Same chain (LUT 70, MTX 72, luminance from MTX 74). Its blur is an IIR low-pass with no size given. The compressed unsharp signal is subtracted, which is the same operation under its sign convention. Its table keeps the unsharp signal's extremes "within the range between the minimum image density and the maximum image density of an image to be reproduced". No numbers are given.

**The maths (`src/engine/hypertone.ts`, reference and tests).**

1. **Signal.** The levelled negative density d′ = a·d + b (lattice B's balanced density after Auto levels): grey-balanced and levelled like the output of LUT 15, and large where the scene is bright, as the patent's "large signal value, i.e. the bright portion".
2. **Luminance.** Y = 0.3·d′R + 0.59·d′G + 0.11·d′B (Eq. 2).
3. **Blur.** A Gaussian whose full width at half maximum is 1 mm on a 36 mm frame (σ = 0.425 mm), over the uncropped photo (`pixelUmFor`, as Film structure uses). The Gaussian is **our choice**, since US6101273 names no filter type.
4. **Compression.** d″ = d′ + α·(Yblur − Y0), added equally to R, G and B, before negadoctor. Slider 0–100 sets α = −0.75·s/100 (100 = the patent's rate 1/4).
5. **Y0 (our choice).** The Y of the stock's ColorChecker light-skin patch exposed normally on the film, in the same density, computed at bake time beside Auto's constants. The patent fixes Y0 at flesh density but gives no units, so 0.6 itself can't be used.
6. **Not used:** fl, fd and the DR gate, because Ymax′, Ymin′, DRth, DRmax and αmax are all unpublished. The slider sets α directly, so the user does the patent's DR gate by eye.
7. **Deviation, to record in the header.** The patent takes Y after its colour matrix MTX 16. Our 3×3 acts on linear light after negadoctor's paper curve, so it can't precede the blur, and Y comes from the balanced density instead.

**Engine.**

- **Where it lives.** In `filmcore.glsl`, `filmDevelop` gains the blurred Y and adds the compression between lattice B and `scanFinish`. Auto is folded into negadoctor's uniforms, so the term enters as `corrected −= uScanHtGain·(yb − uScanHtY0)`, with the gain = negadoctor's slope × α.
- **Sampler: the alpha of Film structure's texture (unit 5).** Today the develop pass reads only its .rgb. Both are film-only spatial maps, and when Film structure is on (Spectral Film sets 100) the develop pass already fetches that texel, so Hypertone adds no fetch. With Film structure off, a full-size texture takes unit 5 with .rgb = 0.
  - **Cost** (`develop-cost.ts ?ht`, 1800 × 1200, 2 runs × 3 interleaved repeats): the shipped finish 57.8–62.3 ms, with the alpha read and compression 57.6–60.6 ms, with a read from unit 4 instead 57.3–59.3 ms. The read is lost in the noise either way, so cost doesn't decide the unit.
  - **Why not unit 4.** Sharing the tone equalizer's unit would tie Hypertone to an unrelated tool: its map is an atlas when masks use the tone equalizer, and it would have to exist whenever Hypertone does.
- **Making the map** (`HypertoneGpu`, modelled on `ScanAutoGpu`):
  1. Tap 15 (the light the film sees, after every scene adjustment) renders the whole uncropped photo at 1024 px on the long side.
  2. A small pass runs the film to d′ and Y, and box-downsamples to 512 px.
  3. A separable Gaussian blurs it (σ ≈ 6 px at 512).
  4. A full-size draw writes the result into unit 5's alpha (`colorMask`), every time Film structure's map or Hypertone's map changes.
- **Region renders** (zoomed in) take the whole photo's blurred map (`Products`, as `scanLevels` does) and sample it through the region's rectangle, so crop and zoom don't change the result. That also keeps it clear of #81's Fit-versus-100 % scale problem, since the map's resolution is fixed by the frame.
- **Drags.** Exposure and the scene sliders change Y, so the map is remade during drags. It is about 1/12 of a 1800 × 1200 pass, so it should stay within the bars; checked in the app. Hypertone's own slider only changes the uniform.
- **Export and thumbnails** run the same map at the export's size, so preview and export agree.

**Recipe and UI.** `scanHypertone?: number` (0–100, absent = 0), a slider under Development shown for Scan only, beside Auto levels. It travels with the Look in presets and Copy settings, and gets the history label "Hypertone".

**Checks.**

- `hypertone.test.ts`: a flat frame is unchanged at Y = Y0 and shifts by α·(Y − Y0) elsewhere; a step edge compresses large areas by the rate 1 + α and leaves fine detail; 0 equals today's Scan exactly; the Gaussian's FWHM is 1 mm at any resolution.
- Probe `?hypertone`: the GPU map matches the reference; the engine at 0 equals Scan; the same photo at Fit, at 100 % and cropped agrees where it overlaps.
- In-app timing on a Scan photo with Hypertone 100, sliders and combo, against the bars, and `npm run check`.

## Questions for Oli

1. Is the **Auto levels** label OK, and is a toggle (not a strength slider) right?
2. Is measuring at Exposure 0 and as-shot white balance OK, so the sliders keep working with Auto on?
3. Are the **our choice** defaults OK: Lth and hue tolerance from the reference ColorChecker, the slope clamp, Dpr = the stock's 18 % grey, and no roll pooling?
