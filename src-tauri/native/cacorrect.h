// SPDX-License-Identifier: GPL-3.0-or-later
// Automatic correction of lateral chromatic aberration on a Bayer mosaic (cacorrect.cpp).
#pragma once

// darktable's default: measure and correct twice.
#define EMU_CA_PASSES 2
// Upstream's "avoid colour shift": keep local colour as it was, away from edges.
#define EMU_CA_AVOID_SHIFT 1

// The measured shifts of red and blue against green: for every pass, a cubic in block row and column per colour and direction.
typedef struct {
  int passes;  // 0: nothing measured
  double shift[EMU_CA_PASSES][2][2][16];
  int use[2];  // red, blue: whether the correction lined the colour up better, so is applied
} EmuCaFit;

// Correct `cfa` (width × height, black subtracted, white = 1) in place. `pattern` holds the colour of each cell of the 2 × 2 pattern
// (0 red, 1 green, 2 blue) and `mul` the as-shot white balance, green = 1. `given` 0 measures the shifts into `fit`; 1 applies `fit`.
// Returns 1 when the mosaic was corrected.
#ifdef __cplusplus
extern "C"
#endif
int emu_ca_correct(float *cfa, int width, int height, const unsigned char (*pattern)[6], const float *mul, int avoid_shift, EmuCaFit *fit,
                   int given);
