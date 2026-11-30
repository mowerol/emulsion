# Frontier scanning in Emulsion: action plan (SP-500 / SP-3000)

Action plan, 30 November 2026. Goal: make Emulsion's scanned colour negatives look like a good Frontier lab scan, by building a virtual negative scanner on top of Spektrafilm's film development. This is a rendering route inside Emulsion, not a driver for a physical scanner. It follows the earlier `research/film-scanning` work, which became Film Scan (branch `film-scan`, `f206e29`: a Status M read, per-film grey balance, a negadoctor inversion and a fitted 3×3).

## How this plan is sourced

This plan is built entirely from public material and our own measurements:

- open-source code: Spektrafilm and darktable's negadoctor, ported with credit;
- published standards: SMPTE ST 2065-2 and ISO 5-3 Status M;
- Fujifilm's public product specifications and patents, implemented independently from the text;
- public open-source projects and their documentation, read as prior art;
- scans and negatives Oli owns, for fitting and validation.

It does **not** use vendor binaries, firmware, installers, decompiled or disassembled code, or tables, model weights or calibration data extracted from Fujifilm's or Noritsu's software. None were acquired, run or read for this plan. Third-party claims about vendor internals are noted below as unverified and nothing is built on them. Every step here can be followed as written.

**Recommendation:** build a spectral negative-read and inversion route, with stock calibration kept separate from optional scene correction. Ship a generic Scan baseline first; an SP-500-inspired mode can follow. Claiming an exact match to a specific device needs reference measurements, which step 3 of the plan collects.

## Plan at a glance

1. **Reference experiment.** Read stock ramps and colour patches from developed Spektrafilm densities through a spectral scanner read, and invert them with the open-source baseline (§4 A–C).
2. **Generic Scan route.** Bake the fixed per-pixel stages into a per-stock lattice, and add optional scene correction, local tone and detail outside it (§4 D–E).
3. **Frontier comparison.** Fit and validate against paired scans of the same negatives (§5).

Film Scan already covers much of steps 1 and 2 for the 11 colour negatives printed on paper. The work left is in §4 D–E and §5. The build plan for it is [frontier-scan-next.md](../plans/frontier-scan-next.md): Auto levelling on the negative first, then Hypertone as a control. Oli decided on 30 November that Auto acts on the negative, that Hypertone ships off by default, and that there are no measurements for now.

**Where the numbers are.** Fujifilm's published values for every stage are in [film-scanning.md §8](film-scanning.md) (on the `film-scan` branch), with a stage-by-stage table of what is documented, what is unknown and a grounded default (§8.7). The ones this plan uses:

| Stage | Values from the patents | Unpublished, so ours or fitted later |
| --- | --- | --- |
| Grey balance (US6160634) | 0.05 D bins; 5 %/95 % histogram points; detector weights 0.2 : 0.5 : 0.3 | Standardising curve values |
| Per-frame colour fit (US6665434) | Per-channel normalisation; grey-axis saturation; weighted least squares, green fixed; light-source gate T 0.2, H 0.15 | Saturation threshold Lth, hue tolerance, slope limits |
| Subject density (US6160634) | Whole-frame or area mean as Dp0 when no face detector | Target Dpr |
| Hypertone (US6101273, US6987589) | Y = 0.3R + 0.59G + 0.11B; low-pass half-width 0.5–2 mm on 135; pivot Y0 = 0.6 (0.50–0.70); example rate 1/4 | DRth, DRmax, αmax; Y0's units |
| Film-type table (JP2000347321A vs US6160634) | Straighten toe/shoulder vs keep the film's curve | Which one a Frontier uses; target gamma |

## 1. Prior art to track

There is public SP-3000 work, but each project solves a different part of the problem. None of it is used as a source of tables or code here.

| Project | Publicly established scope | What it means for our plan |
| --- | --- | --- |
| [torarin/fujirawconvert](https://github.com/torarin/fujirawconvert/tree/368e9924305cc7eea23e63bff6cc76c26e1a0702) | Decodes diagnostic BIN/TAG data, reconstructs pixel-shift fields, exports TIFF, optionally IR. Its density encoding is explicitly assumed and its gains are hardcoded. | A way for a lab owner to obtain measurements; it does not reproduce Fuji's automatic rendering. |
| [brtrombin/open-frontier](https://github.com/brtrombin/open-frontier/tree/26fd4beb3c6f5af26e41e2d90290555916ce72f1) | Created November 25, 2026 (commit of November 26 read). README says Phase 0, no scanner communication; initial work converts finished RAW/INF spool orders, with real-file validation pending. | A preservation/driver effort to watch. Rendered spool files are not CCD measurements. |
| [Karmir ProScan](https://karmir.film/film-development/) | Lab describes its own extraction of SP-3000 raw data and processing into TIFF. | A proprietary alternative workflow, not a published method to reuse. Quality comparisons are the lab's claims. |
| [Sprocket](https://sprocket.boutiquefilmlab.com/) | Commercial delivery replacement; its own description keeps Fuji's scanner software and says the Frontier rendering is already baked into spool RAW. | Preserves an existing Fuji rendering; it does not reconstruct one from CCD data. |

Older public spool readers include [isakarvid/fujisan](https://github.com/isakarvid/fujisan/blob/a4deba4baf139f2db0396b66ee9e8d4d126055a9/fujirawimage.py) and [photolaundry/frontier-hot-previewer](https://github.com/photolaundry/frontier-hot-previewer/blob/3cfb7e3d2d8c48d26c2e36cc4674dad594b154df/src/frontier_hot_previewer/__init__.py). They read finished RGB payloads, not the diagnostic CCD format. [fujirawconvert issue 2](https://github.com/torarin/fujirawconvert/issues/2) still has unanswered questions about calibration and paired outputs, so a diagnostic dump should not be assumed to be an untouched, radiometrically calibrated sensor measurement.

No complete, publicly validated reconstruction of Fuji's stock, automatic scene and final rendering pipeline was found in public repositories, issues or service descriptions. That leaves the field open for an independent, documented approach like this one.

Shared Frontier software names are a lead, not evidence that the SP-500 and SP-3000 share measurement scales, spectral responses, calibration or output. A decoder for one model is not enough to calibrate the other.

## 2. What to take from Negative Universal

Public source at [9c9298644c21baa0f086778ff64e0515c9207c63](https://github.com/rohanpandula/negative-universal/tree/9c9298644c21baa0f086778ff64e0515c9207c63), version 0.2.0. Its [CLI](https://github.com/rohanpandula/negative-universal/blob/9c9298644c21baa0f086778ff64e0515c9207c63/src/negative_universal/cli.py#L1007) offers capture, normalisation, undemosaiced RAW decoding and clear-base exposure recommendation. These are tools for acquiring and calibrating real negatives. It has no finished SP-500 inversion or render command, and its Noritsu replay results are separate from Frontier validation.

**Take this idea:** keep device, stock/roll and frame corrections separate. A virtual scanner generates the negative numerically, so physical dark/flat capture and camera control are unnecessary. The useful boundary is the calibrated negative measurement and everything after it.

**Don't build on:** the project's [RGB scope document](https://github.com/rohanpandula/negative-universal/blob/9c9298644c21baa0f086778ff64e0515c9207c63/docs/RGB-LIGHT-SCOPE.md) describes SP-500 film-channel controls (base balance, under/over/super-over slopes) and a learned automatic grey-balance estimator. Those descriptions come from the project's own study of vendor software. We treat them as unverified claims: they support the general idea of separating stock settings from per-image decisions, and nothing more. Its linked evidence ledger (`git.roflix.club/rohan/frontier-sp500-research`) returned HTTP 404.

**Don't plan on a reference renderer:** the README says the vendor pipeline can be simulated without hardware, but the project's own [detailed simulator notes](https://github.com/rohanpandula/negative-universal/blob/9c9298644c21baa0f086778ff64e0515c9207c63/docs/MS11-SIMULATOR-HARNESS.md) say a full simulation omits the real ScanMain, that starting both gives conflicting IPC owners, and that a complete fine-scan render is unverified. In any case, running vendor software is outside this plan's sourcing.

## 3. Where Scan fits in Spektrafilm

At [Spektrafilm 3bb2c2d](https://github.com/andreavolpato/spektrafilm/tree/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc), [development](https://github.com/andreavolpato/spektrafilm/blob/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc/src/spektrafilm/model/develop.py) produces normalised dye amounts with DIR couplers and grain. `compute_density_spectral` combines them with the dye spectra and adds the base spectrum. That is the input to a virtual scanner.

Its existing [scan stage](https://github.com/andreavolpato/spektrafilm/blob/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc/src/spektrafilm/runtime/stages/scanning.py) integrates light against standard-observer colour matching functions, then converts XYZ to output RGB. Scanning a negative that way gives a view of the negative, not a Frontier positive inversion.

**Action:** add a Scan branch beside Print, as independent stages that can each be inspected. Start with C-41 colour negatives. Slides stay on their existing path; black-and-white negatives need their own sensitometry and balance.

```text
scene → Spektrafilm exposure/development → developed dye amounts
    ├─ Print → enlarger → paper development → viewing conversion
    └─ Scan  → spectral device read → stock/base normalisation
             → density inversion and output colour rendering
             → optional scene exposure/colour correction and local tone work
             → optional scanner optical/detail response → display encoding
```

This is our interface design, not a claim about Fuji's exact stage order. Keep the order explicit in code so it can be changed if measurements call for it.

Emulsion's `src/film/scanners.ts` presets are eye-tuned, display-referred approximations, and changing their constants cannot make them a spectral scanner. `tools/spektrabake/main.c` separates lattice A (scene to film exposure) from lattice B (developed density to print/view). Scan replaces B's function and keeps A and film development; Film Scan does exactly this.

## 4. Actions for a good scan

### A. Read the negative spectrally

Use the upstream reconstruction, counting the base density exactly once:

```text
D(λ) = Dbase(λ) + Σ dye_amount[k] × dye_spectrum[k](λ)
T[c] = Σ W[c,λ] × 10^(-D(λ)) / Σ W[c,λ]
d[c] = -log10(T[c])
```

W includes illumination, optical transmission and detector response. This is the general spectral-density construction in [SMPTE ST 2065-2:2020 §4.1.3](https://pub.smpte.org/latest/st2065-2/st2065-2-2020.pdf); with device weights substituted, the result is not Academy Printing Density. Compute the clear-base reference through the same integral, then normalise in that measurement domain.

[Fujifilm's SP-500 specification](https://www.fujifilm.com/us/en/business/photofinishing/digital-lab-solutions/frontier-sp500/specifications) gives an LED source and an area CCD with pixel shifting, but no spectral response. **Use Status M** as the read, labelled as a stand-in, until paired scans (§5) allow an effective response to be fitted. Don't assign guessed LED wavelengths and call them Fuji data. Treat missing spectral samples as upstream documents, and track them as a coverage limit.

The dye coordinates are not display RGB and need not equal scanner density. Averaging spectral density before exponentiation differs from integrating transmitted light and taking its log; integrate first. A scanner RGB-to-XYZ conversion needs characterisation; standard sRGB/Rec.2020 primaries can't simply be assigned to raw device channels.

### B. Use the known stock as a stable baseline

The virtual stock already supplies its base and characteristic curves. Derive neutral references from that model at its reference illuminant and development, rather than guessing the orange mask from image percentiles. Keep upstream couplers, grain, exposure and other film behaviour before the scanner.

Calibrate stock balance against a neutral exposure ramp, not one grey point. Diagnose base offsets, channel slopes and tonal crossovers separately. Film identity is useful metadata; there is no need to simulate DX hardware.

Don't invert every stock's whole characteristic curve back to the scene by default: that removes the toe, shoulder and other behaviour the simulation exists to show. Offer a document-based linearisation as a separate, testable variant. Which one a Frontier does by default is for the paired scans in §5 to decide.

### C. Use a transparent inversion as the baseline

Port [darktable negadoctor](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/negadoctor.c) as the reproducible open-source baseline. It includes inversion, density adjustments and a print-like tonal rendering; its defaults are not an SP-500 profile.

Mind its input contract: `Dmin` holds base **transmission**, despite its name, and the module takes the log of base transmission over input transmission. It is documented to run after input colour profiling, so raw scanner-density triplets can't be fed to the unmodified module. Define and document the measurement-to-colour interface, keep the original formula and units for the faithful baseline, and compare any density-domain alternative separately. Don't encode gamma or apply a final tone mapping twice.

Fuji's [US6160634](https://patents.google.com/patent/US6160634A/en) describes per-medium gradation data, neutral balance estimated from image populations, and scene-dependent output placement. Implement experiments from it independently; a patent embodiment is not proof of what the SP-500's software does.

### D. Make scene correction explicit and optional

A fixed transform is the right base for comparing stocks; a lab render is also scene dependent. Start with the fixed path, then add separately stored estimates for exposure and colour balance. Strength zero must give the fixed result. Use a confidence gate so strongly coloured scenes and intentional lighting aren't forced to neutral.

Build the automatic estimator from a public method implemented independently (US6160634 above), or train one on reference data Oli owns. A Frontier's own learned estimator is not available to us and is not reconstructed. Set the default strength from the paired scans in §5; there is no evidence for an SP-500-equivalent number yet.

Fuji's [US6101273](https://patents.google.com/patent/US6101273A/en) describes compressing large-scale luminance while keeping detail, with a mask size relative to the film. Implement it as a separate optional local-tone pass. A 3D LUT can't do it, and its shipping SP-500 settings are unknown, so expose a control and fit the default later.

### E. Keep the output target and detail response honest

Choose one explicit digital output rendering. Fuji's older patents describe photographic recording targets, which supports print-oriented output design, but doesn't show that every SP-500 file passes through Crystal Archive paper, physically or mathematically. Don't keep the optical-paper rendering and then add a second full paper-like inversion on top.

Keep scanner blur and sharpening separate from colour. Pixel shifting and bit depth explain acquisition; imitating their limits is optional for a virtual look and shouldn't become arbitrary downsampling or banding. Digital ICE corrects defects on real film and adds nothing to a clean simulated negative. Don't stack the old eye-tuned Frontier finish on top during validation.

## 5. Implementation and validation milestones

1. **Reference experiment:** produce stock ramps and colour patches from developed Spektrafilm densities; add the spectral read, clear-base reference and the faithful open-source inversion. Keep paper and the old scanner finish out of the comparison. Record every approximation and keep float intermediates.
2. **Generic Scan route:** bake only fixed per-pixel stages into a per-stock lattice; keep image statistics and spatial processing outside it. Test CPU/GPU agreement and lattice interpolation across dense colours and exposure extremes. For dynamic corrections, keep the calibrated measurement stage, or regenerate the composed transform when its parameters change.
3. **Frontier comparison** (waiting for data: none is available as of 30 November, so the defaults come from the patents and stay adjustable). When it starts, two traps to plan around: lab scans made with per-frame corrections on mix those corrections into the stock's rendering, so use frames scanned on a fixed channel or fit the frame corrections at the same time; and a camera photo of a negative gives density in the camera's channels, not Status M, so fit end to end from camera density to the lab output rather than reading the camera as the scanner. Set pass/fail by visible error: worst-region p95 ΔE and worst-scene regression, not the mean. Then fit the measurement, stock and frame stages independently against scans Oli owns, such as the August Gold 200 roll scanned on a Frontier (`/Volumes/Oli External/Photos/2026/August/985000*.TIF`) paired with captures of the same negatives on a light source. Use the same physical negatives for the negative captures and the finished references, and fix the lab's software version, stock channel, operator settings, export colour profile and optional corrections where possible. Start with a chart, a neutral wedge and several distinct scenes, then hold out whole frames, rolls and stocks. Separate registration errors from colour errors.

Checks: neutral-ramp chroma, skin/foliage/sky patch error, clipping and tone monotonicity, bracketed-exposure consistency, strongly coloured scenes, preview/export agreement, and crop/zoom invariance. Patch errors need correctly interpreted output profiles. Image correlation alone doesn't show the colour is right, and a close fit on one frame doesn't show the stock is right.

Milestones 1 and 2 give a useful, testable generic Scan mode without new data. Milestone 3 is what turns it into a quantitatively Frontier-like one. What remains open is fidelity, not whether a spectral negative-scan route can be built.

## Open questions

| Question | Status | Next action |
| --- | --- | --- |
| Public SP-3000 prior art | No full public reconstruction found | Watch open-frontier; nothing to adopt yet. |
| Negative Universal's usable scope | Acquisition/calibration tools and an architectural idea | Adopt the device/stock/frame separation only. |
| A reference renderer to compare against | Not available within this plan's sourcing | Compare against Oli's own lab scans instead (milestone 3). |
| Spektrafilm compatibility | Supported by its source and the equations above | Built in Film Scan; extend with §4 D–E. |
| Exact SP-500 appearance | Open | Needs the paired scans of milestone 3. |
