# Spectral Film scan data

One file per colour negative that Spectral Film prints on photographic paper. Each holds what
Emulsion needs to scan the film instead of printing it (`src/engine/filmscan.ts`):

- the film's dye and base density spectra, copied from Andrea Volpato's spektrafilm profiles in
  darktable's data pack 0.3.3 (`b15cfe18fb35ec15084f78c986b0ebc730338e6e`);
- the ISO 5-3 Status M responsivities as digitised in spektrafilm's initial public commit
  (`63e0b34ae30775266e8482ff05d7f6dc6758e34c`, from Giorgianni, Madden & Kriss, *Digital Color
  Management*, Wiley 2009, p. 335);
- the film's neutral grey ramp as Status M reads it, negadoctor's parameters for the film, and a
  3×3 colour matrix, computed by Emulsion from the film's development in darktable's engine at
  `c247126f9a7a2c3cdfc0f675a7698c24710438ca`.

Film modeling powered by spektrafilm, © Andrea Volpato:
https://github.com/andreavolpato/spektrafilm.
These files contain spektrafilm profile data and remain **CC BY-SA 4.0 with the spektrafilm
preamble**; the complete, unchanged licence is [../LICENSE](../LICENSE). No film curves or spectra
were changed.

Reproduce with `tools/spektrabake/build.sh`, then `node tools/spektrabake/bake-scan.ts` from the
repository root. Method: [docs/plans/film-scan.md](../../../../docs/plans/film-scan.md).
