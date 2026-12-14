# darktable RCD demosaic

From darktable at `1c31bf32c665a26a3f92757c36a80e4e5cf44a6d` (GPL-3.0-or-later), unchanged:

- `rcd.c` (`src/iop/demosaicing/rcd.c`): Ratio Corrected Demosaicing by Luis Sanz Rodríguez, with Ingo
  Weyrich's tiling and Hanno Schwalm's optimisation. darktable's default demosaic for Bayer sensors.
- `ppg.c` (`src/iop/demosaicing/ppg.c`): PPG, which `rcd_demosaic` uses to fill the image border.

`dt_compat.h` and `demosaic.c` are Emulsion's: the few darktable macros and helpers the two files use (FC,
FCNxtrans, CLIP, sqrf and mixf copied from darktable), and the entry point `emu_rcd_demosaic`, which
includes them as darktable's `src/iop/demosaic.c` does. Only the CPU path is built; `demosaic_box3` and
the OpenCL code are unused. `build.rs` compiles it; `native/raw_shim.cpp` calls it from LibRaw's demosaic
hook for 3-colour Bayer data at full size.

To update, copy the two files from a newer darktable, rerun `cargo test` (`rcd_keeps_measured_samples_and_grey`),
and check a full decode against the previous build.
