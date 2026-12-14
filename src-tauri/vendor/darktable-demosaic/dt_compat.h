/*
    The darktable macros and helpers that ppg.c and rcd.c use, so they build outside darktable unchanged.
    FC and FCNxtrans are copied from darktable src/develop/imageop_math.h, CLIP, sqrf and mixf from
    src/common/math.h, at commit 1c31bf32c665a26a3f92757c36a80e4e5cf44a6d:
    Copyright (C) 2009-2026 darktable developers.
    The OpenMP macros expand to plain OpenMP (darktable's add SIMD hints only), the aligned allocators
    use aligned_alloc, and pre_median (PPG's optional median, which RCD never asks for) is a stub.
    SPDX-License-Identifier: GPL-3.0-or-later
*/
#pragma once
#include <assert.h>
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef _OPENMP
#include <omp.h>
#endif

typedef int gboolean;
typedef float dt_aligned_pixel_t[4] __attribute__((aligned(16)));
#define DT_ALIGNED_PIXEL __attribute__((aligned(16)))
#define DT_PRAGMA_STR(x) _Pragma(#x)
#define DT_OMP_DECLARE_SIMD(...)
#define DT_OMP_FOR(...) DT_PRAGMA_STR(omp parallel for schedule(static))
#define DT_OMP_PRAGMA(...) DT_PRAGMA_STR(omp __VA_ARGS__)
#define for_each_channel(c, ...) for(int c = 0; c < 4; c++)
#ifndef MIN
#define MIN(a, b) ((a) < (b) ? (a) : (b))
#endif
#ifndef MAX
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#endif
#define CLIP(x) (((x) >= 0) ? ((x) <= 1 ? (x) : 1) : 0)
#ifndef DT_RCD_TILESIZE
#define DT_RCD_TILESIZE 112 // darktable's default (src/common/darktable.h)
#endif

typedef struct dt_compat_globals { int num_openmp_threads; } dt_compat_globals;
extern dt_compat_globals darktable;

static inline int FC(const size_t row, const size_t col, const uint32_t filters)
{
  return filters >> (((row << 1 & 14) + (col & 1)) << 1) & 3;
}

static inline int FCNxtrans(const int row, const int col, const uint8_t (*const xtrans)[6])
{
  const int irow = row + 600;
  const int icol = col + 600;
  assert(irow >= 0 && icol >= 0);

  return xtrans[irow % 6][icol % 6];
}

static inline float sqrf(const float a)
{
  return a * a;
}

static inline float mixf(const float x, const float y, const float a)
{
  if(a == 0.0f) return x;
  if(a == 1.0f) return y;
  return fmaf(y - x, a, x);
}

static inline float *dt_alloc_align_float(const size_t n)
{
  return (float *)aligned_alloc(64, (n * sizeof(float) + 63) / 64 * 64);
}

static inline float *dt_calloc_align_float(const size_t n)
{
  float *p = dt_alloc_align_float(n);
  if(p) memset(p, 0, n * sizeof(float));
  return p;
}

static inline void dt_free_align(void *p)
{
  free(p);
}

// demosaic_ppg calls this only for a median threshold above 0; rcd_demosaic passes 0.
static inline void pre_median(float *out, const float *in, const int width, const int height,
                              const uint32_t filters, const int num_passes, const float threshold)
{
  (void)out; (void)in; (void)width; (void)height; (void)filters; (void)num_passes; (void)threshold;
}

void emu_rcd_demosaic(float *out, const float *in, int width, int height, uint32_t filters, float scaler);
