# Film Scan: what it does against a real lab scan, and what comes next

Handoff of 30 November 2026 for [film-scan.md](film-scan.md). Research: [film-scanning.md](../research/film-scanning.md).

## Against a real lab scan

Scan does the physical steps of scanning a negative, but none of a lab scanner's per-frame automatic decisions and none of Fujifilm's or Noritsu's own tables.

| What a real lab scan does | Emulsion's Scan | How close |
| --- | --- | --- |
| Reads the negative through its own red, green and blue LEDs and sensor | Reads it through Status M, the standard response for negatives, from the film's real dye spectra | Stand-in: the physics is right, the real LED spectra are not published |
| Converts light to density | The same | Yes |
| Removes the orange mask (base subtraction) | The same, from the film's own unexposed base | Yes |
| Reads the whole density range, with no paper window | The same: the ColorChecker black to its white (about 7.5 stops) maps onto the range, and highlights beyond roll off softly | Yes: the main way a scan differs from a print |
| Per-film-type grey balance curves | The same idea: the film's own curves, so greys stay neutral at every exposure | Yes in method; the curves come from spektrafilm's data, not Fujifilm's tables |
| Straightens the film's toe and shoulder (JP2000347321A) | Not done; keeps the film's curve shape, as US6160634 does | Partly: the patents disagree |
| Colour matrix from scanner channels to output | A 3×3 per film, fitted to the film's print colours | Yes in kind; the real coefficients are unknown |
| Tone table to the output, aiming at a print | negadoctor's paper curve | Stand-in: Fujifilm's tables are not published |
| Auto exposure per frame (subject density, or 5 %/95 % histogram points) | Not done: fixed per film from a reference scene; the user sets Exposure | No |
| Auto colour balance per frame, pooled across the roll | Not done: fixed per film; the user sets white balance | No |
| Hypertone (large-area contrast compression) | Not done | No |
| Scanner sharpening | Not done; Emulsion's Sharpening is separate | No |
| Scanner optics and resolution, dust removal (ICE) | Not done | No (dust removal does not apply) |
| Grain as the scanner sees it | Separate: Film grain is already modelled as a lab scans it | Separate feature |
| 8-bit JPEG in sRGB | Not done: Scan stays in Emulsion's floating-point pipeline | Deliberately not |

In short, it behaves like a negative scanned on a scanner locked to fixed settings for each film: neutral, correctly balanced, with a scan's latitude rather than a print's. What a typical lab JPEG adds is, in order of visible effect: per-frame auto exposure and balance (a lab levels every frame, so an over- or under-exposed negative still looks "right", where Scan shows the exposure until it is corrected), hypertone (lifted shadows and held skies in contrasty scenes), and each lab's own tone and colour tables (the Frontier or Noritsu character).

## Next steps

1. **Auto exposure and balance per photo, an "Auto" option on Scan, off by default.** Grounded in Fujifilm's US6160634 (the main subject's density mapped to a fixed level; highlight and shadow reference points from the 5 %/95 % histogram points) and US6665434 (per-channel grey-axis fit in density, with its light-source gate T 0.2, H 0.15). Emulsion already measures each photo's histogram percentiles for its HDR controls (`adaptivetone.ts`), which this could reuse. Research §8.2 and §8.4 have the values.
2. **Hypertone.** Fujifilm's US6101273: a low-pass of luminance 0.5–2 mm on 35 mm film, compressed in density around a pivot of 0.6 (skin tone), zero below a dynamic-range threshold. The blur size and pivot are published; the strength and thresholds are not, so it needs either measured scans or a control. It is spatial, so it is a pass of its own, not part of the lattice. Research §8.3.
3. **Cinema negatives (Vision3, Verita 200D).** Scan them through printing density: SMPTE ST 2065-2 (APD) and ST 2065-3 (ADX), whose tables are free from SMPTE. Research §2.
4. **Double-X.** negadoctor's black-and-white preset on a mono read.
5. **Measure against real scans.** Oli's Gold 200 negatives from August (lab frames on a Frontier: `/Volumes/Oli External/Photos/2026/August/985000*.TIF`), photographed with his X-T30 II on a light source, would pair every pixel's negative density with the lab's output. That would test the read and tone, and is what a named Frontier rendering would need. Fit to the lab's output; never use tables extracted from Fujifilm's or Noritsu's software (`negative-universal`'s vendor data is off limits).
6. **The exact ISO 5-3 Status M table** (paid) in place of the digitised one, if it is ever bought.

## To check by hand

Headless tests can't click the interface. In the app: pick Spectral Film › Gold 200 or Portra 400 and switch Development between Print and Scan; the choice should not appear on Provia, Vision3, Double-X or Emulsion's own looks; undo and redo; Copy settings with Look ticked and a preset with Look should carry it; export a Scan photo.

The Scanner finish removal (branch `remove-scanner-finish`) touches the same `recipe.ts`, `presets.ts` and `copysettings.ts`; whichever merges second needs a small rebase.
