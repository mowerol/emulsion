// Copyright (C) 2010-2026 darktable developers.
// The entry point for darktable's RCD demosaic, built from its own source files (ppg.c and rcd.c here,
// unchanged, darktable commit 1c31bf32c665a26a3f92757c36a80e4e5cf44a6d), which darktable's
// src/iop/demosaic.c includes the same way. dt_compat.h supplies the darktable macros and helpers they use.
// SPDX-License-Identifier: GPL-3.0-or-later
#include "dt_compat.h"

dt_compat_globals darktable = { 1 };

#include "ppg.c"
#include "rcd.c"

void emu_rcd_demosaic(float *out, const float *in, int width, int height, uint32_t filters, float scaler)
{
#ifdef _OPENMP
  darktable.num_openmp_threads = omp_get_max_threads();
#endif
  rcd_demosaic(out, in, width, height, filters, scaler);
}
