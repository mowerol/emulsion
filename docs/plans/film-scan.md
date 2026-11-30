# Film Scan: a negative scanned instead of printed

Plan of 30 November 2026, approved by Oli the same day ("use your best option on the others"). Research: [film-scanning.md](../research/film-scanning.md) (sections 1–8). Builds on [film-stage.md](film-stage.md). How it compares with a real lab scan, and next steps: [film-scan-handoff.md](film-scan-handoff.md).

## Status

**Built (30 November).** `src/engine/filmscan.ts` (reference and lattice, 9 tests in `filmscan.test.ts`), `tools/spektrabake/bake-scan.ts` and `scanfit` in `main.c` (data for 11 films in `public/looks/film/scan`), the virtual film in `engine/lutstore.ts`, the recipe field and the Print/Scan control in the Look section. Probe `?film`: Gold 200 scanned through the whole engine within 1.4 8-bit steps of the reference (6 of 16 patches skipped as outside sRGB), the lattice within 0.37 of a step of the scan computed directly. Building a film's Scan lattice takes about 110 ms once, when it is first chosen.

## What changes

Spectral Film stocks keep spektrafilm's film development exactly as now: lattice A (scene light to log exposure), the density curves and DIR couplers per pixel, Film edges and Film softness. Only lattice B changes, for colour negatives printed on photographic paper, when the Look section's **Development** choice is set to Scan:

| | Print (unchanged, the default) | Scan |
| --- | --- | --- |
| Lattice B | film density → enlarger → paper → viewed (`sf_sim_print_expose`, `print_develop`, `scan`) | film density → scanner read → grey balance → inversion → colour |
| Source | darktable's spektrafilm, pinned `c247126` | spektrafilm's spectra, ISO 5-3 Status M, Fujifilm's grey balance, darktable's negadoctor (`c247126`) |

`Recipe.filmOutput` is `'scan'` or absent (Print), so saved edits don't change. It travels with the Look in presets and Copy settings. A Scan recipe resolves to `film/scan/<film>.film`, which `lutstore.ts` builds from the printed film's file (lattice A and curves) and `film/scan/<film>.json`; everything after (textures, the worker, thumbnails, export) treats it as any film.

## The Scan lattice

1. **Read the negative as a scanner does.** Status M transmittance per channel from the film's own spectra, T_c = Σ S_c(λ)·10^−(base(λ) + Σ_k cmy_k·dye_k(λ)) / Σ S_c(λ): ST 2065-2 Eq. (1)'s scanner density with Status M as S_c. Status M is the scale of spektrafilm's negative curves and Kodak's data sheets, and the narrowband standard for reading negatives (research §2, §7). The table is spektrafilm's digitised ISO 5-3 (initial commit `63e0b34`), resampled as spektrafilm does. Wavelengths without data give no light, as in darktable's engine.
2. **Grey balance.** Each channel's density above the base is mapped to the green density of the film's own neutral grey at that exposure, from a grey ramp exposed on the film (−12 to +10 stops, quarter stops): the per-film-type balance curves of Fujifilm's US6160634. Greys then scan neutral at every exposure.
3. **Invert with negadoctor**, darktable `src/iop/negadoctor.c` (`c247126`, L238–324), its maths unchanged. Its parameters come from negadoctor's own setup, in its order, applied to a reference scene exposed on the film instead of a photo:
   - **Dmin**: the unexposed film (the picker on the film's clear edge).
   - **D max** (`apply_auto_Dmax`): the densest area, a ColorChecker white (90 %).
   - **Offset** (`apply_auto_offset`): the clearest area, a ColorChecker black (3.1 %).
   - **Shadow and highlight balance**: solved so that black and white stay neutral; after step 2 they are 1. negadoctor's own pickers left the shadows tinted on these films (up to 5× between channels 2 stops under on C200).
   - **Paper black** (`apply_auto_black`) on the black, **print exposure** (`apply_auto_exposure`) on the white.
   - **Paper grade and gloss**: the "color film" preset (4 and 0.75).
4. **Colour.** A 3×3 per film from the scanner's channels to linear Rec.2020, rows summing to 1 so greys stay neutral, fitted by least squares on chromaticity to the film's own print (darktable's engine) over scene colours ±2 stops per channel. Fujifilm's patents set a lab scanner's colour matrix "from the spectral characteristics of the film and of the photosensitive material" (US6101273, US6987589); the fit is ours. What remains different from the print is the scanner's read itself (Status M against the paper's sensitivities): greens come out greener and less orange than the print, the direction of Oli's Frontier scans.
5. **Output** encoded as lattice B (sRGB curve on linear Rec.2020), then Emulsion's Whites and Blacks as on the print.

Middle grey scans 0.5–0.9 stops brighter than the film's print (negadoctor puts the white near the top of the range, as a lab scan does); Exposure still acts on the scene before the film.

Not in this version: per-photo automatic balance (Emulsion's white balance does that job), Fujifilm's hypertone compression (spatial, constants unpublished), any named Frontier or Noritsu rendering.

## Decisions (Oli, 30 November: "use your best option on the others")

1. **Colour of the scan:** the film's own print colours, through the matrix.
2. **Scanner finish:** removed from the interface (separate pull request); saved finishes keep rendering.
3. **Cinema negatives (Vision3, Verita 200D, printed on 2383):** no Scan yet. Their scans use printing density (ADX, SMPTE ST 2065-2/3), not Status M.
4. **Black-and-white negatives** (Double-X): not in this version.
5. **Name:** Development, Print / Scan, in the Look section under Amount.

## Checks

1. `filmscan.test.ts`: the data (11 films, Status M normalised, matrix rows), the unexposed film read as an orange mask, negadoctor against its C formula term by term, the grey balance exact along the ramp, greys neutral within one 8-bit step from the ColorChecker black to its white on every film, middle grey brighter than the print by less than a stop, the lattice equal to the direct scan, and recipe resolution.
2. Probe `?film` (`engineFilmScan`, `scanLatticeWorst8bit`).
3. Side by side on Oli's Gold 200 roll (lab frames 29 and 32 against X-T30 II 1OKK6594/6595), by eye: the pairs are loose.
4. `npm run check`.
