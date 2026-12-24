// Copyright (C) 2010-2026 darktable developers.
// Chromatic Aberration correction on raw bayer cfa data
// copyright (c) 2008-2010 Emil Martinec <ejmartin@uchicago.edu>
// copyright (c) for improvements (speedups, iterated correction and avoid colour shift) 2018 Ingo Weyrich <heckflosse67@gmx.de>
// Linear equation solver: Henry Guennadi Levkin
// Copyright (C) 2012-2026 darktable developers (Gaussian blur).
// Ported from darktable src/iop/cacorrect.c (process, _LinEqSolve) and src/common/gaussian.c (dt_gaussian_blur) at
// 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2). darktable's version of RawTherapee's rtengine/CA_correct_RT.cc.
// The algorithm is upstream's, kept in its own words so it can be compared. Changed:
// - The shifts of every pass can be kept and applied to a second frame of the same photo (EmuCaFit), as RawTherapee's
//   fitParamsTransfer does for pixel shift frames (one pass there): the original and its denoised twin must move alike.
// - Below 32 usable blocks the photo is left alone (see the note there); upstream's linear fit reads the wrong matrix.
// - "Avoid colour shift" also runs when a later pass finds nothing left to do. The app always uses it (upstream's default is off):
//   it removes the same shift and moves local colour less.
// - It runs after the Bayer denoiser, where darktable runs before raw denoise: the shifts are read better on the clean mosaic, and the
//   denoiser needs the sensor's own noise.
// - Upstream's fit can run off near the corners and add fringes to a photo that had none. Each colour's correction is kept only when
//   red or blue ends clearly nearer to green there (misalignment); a radial fit to the same blocks (radial_fit) is tried when it
//   doesn't, and otherwise that colour stays as it was. Measured on 66 photos from 12 cameras; see NOTICE.md.
// SPDX-License-Identifier: GPL-3.0-or-later
#include "cacorrect.h"

#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <algorithm>
#include <vector>

#define MIN(a, b) ((a) < (b) ? (a) : (b))
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define CLAMP(a, lo, hi) CLAMPF(a, lo, hi)
#define CLAMPF(a, lo, hi) ((a) >= (lo) ? ((a) <= (hi) ? (a) : (hi)) : (lo))
#define EMU_PRAGMA(x) _Pragma(#x)
#ifdef _OPENMP
#define DT_OMP_PRAGMA(...) EMU_PRAGMA(omp __VA_ARGS__)
#define DT_OMP_FOR(...) EMU_PRAGMA(omp parallel for schedule(static) __VA_ARGS__)
#else
#define DT_OMP_PRAGMA(...)
#define DT_OMP_FOR(...)
#endif
#define DT_CACHELINE_FLOATS 16

static size_t dt_round_size(const size_t size, const size_t alignment) { return (size + alignment - 1) / alignment * alignment; }
static float *dt_alloc_align_float(const size_t n)
{
  void *p = NULL;
  return posix_memalign(&p, 64, dt_round_size(n * sizeof(float), 64)) ? NULL : (float *)p;
}
static float *dt_calloc_align_float(const size_t n)
{
  float *p = dt_alloc_align_float(n);
  if(p) memset(p, 0, n * sizeof(float));
  return p;
}
static inline int FC(const size_t row, const size_t col, const uint32_t filters) { return filters >> (((row << 1 & 14) + (col & 1)) << 1) & 3; }
static inline float sqrf(const float a) { return a * a; }
static inline float interpolatef(const float a, const float b, const float c) { return a * (b - c) + c; }
static float median9f(const float *p)
{
  float a[9];
  memcpy(a, p, sizeof(a));
  for(int i = 1; i < 9; i++)
  {
    const float v = a[i];
    int j = i;
    for(; j && a[j - 1] > v; j--) a[j] = a[j - 1];
    a[j] = v;
  }
  return a[4];
}

static bool _LinEqSolve(long nDim, double *pfMatr, double *pfVect, double *pfSolution)
{
  //==============================================================================
  // return 1 if system not solving, 0 if system solved
  // nDim - system dimension
  // pfMatr - matrix with coefficients
  // pfVect - vector with free members
  // pfSolution - vector with system solution
  // pfMatr becomes triangular after function call
  // pfVect changes after function call
  //
  // Developer: Henry Guennadi Levkin
  //
  //==============================================================================

  double fMaxElem;
  double fAcc;

  long i, j, k, m;

  for(k = 0; k < (nDim - 1); k++)
  { // base row of matrix
    // search of line with max element
    fMaxElem = fabs(pfMatr[k * nDim + k]);
    m = k;

    for(i = k + 1; i < nDim; i++)
    {
      if(fMaxElem < fabs(pfMatr[i * nDim + k]))
      {
        fMaxElem = pfMatr[i * nDim + k];
        m = i;
      }
    }

    // permutation of base line (index k) and max element line(index m)
    if(m != k)
    {
      for(i = k; i < nDim; i++)
      {
        fAcc = pfMatr[k * nDim + i];
        pfMatr[k * nDim + i] = pfMatr[m * nDim + i];
        pfMatr[m * nDim + i] = fAcc;
      }

      fAcc = pfVect[k];
      pfVect[k] = pfVect[m];
      pfVect[m] = fAcc;
    }

    if(pfMatr[k * nDim + k] == 0.)
    {
      // linear system has no solution
      return false; // needs improvement !!!
    }

    // triangulation of matrix with coefficients
    for(j = (k + 1); j < nDim; j++)
    { // current row of matrix
      fAcc = -pfMatr[j * nDim + k] / pfMatr[k * nDim + k];

      for(i = k; i < nDim; i++)
      {
        pfMatr[j * nDim + i] = pfMatr[j * nDim + i] + fAcc * pfMatr[k * nDim + i];
      }

      pfVect[j] = pfVect[j] + fAcc * pfVect[k]; // free member recalculation
    }
  }

  for(k = (nDim - 1); k >= 0; k--)
  {
    pfSolution[k] = pfVect[k];

    for(i = (k + 1); i < nDim; i++)
    {
      pfSolution[k] -= (pfMatr[k * nDim + i] * pfSolution[i]);
    }

    pfSolution[k] = pfSolution[k] / pfMatr[k * nDim + k];
  }

  return true;
}
// end of linear equation solver
//%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%

// common/gaussian.c: dt_gaussian_blur (zero order), for one channel and in place.
static bool gaussian_blur(float *const buf, const int width, const int height, const float sigma, const float lo, const float hi)
{
  float *temp = dt_alloc_align_float((size_t)width * height);
  if(!temp) return false;
  const float alpha = 1.695f / sigma;
  const float ema = expf(-alpha);
  const float ema2 = expf(-2.0f * alpha);
  const float b1 = -2.0f * ema;
  const float b2 = ema2;
  const float k = (1.0f - ema) * (1.0f - ema) / (1.0f + (2.0f * alpha * ema) - ema2);
  const float a0 = k;
  const float a1 = k * (alpha - 1.0f) * ema;
  const float a2 = k * (alpha + 1.0f) * ema;
  const float a3 = -k * ema2;
  const float coefp = (a0 + a1) / (1.0f + b1 + b2);
  const float coefn = (a2 + a3) / (1.0f + b1 + b2);
  // One line of `n` values, `step` apart: a forward and a backward recursion, added.
  const auto line = [=](const float *from, float *to, const int n, const size_t step)
  {
    float xp = CLAMPF(from[0], lo, hi), yb = xp * coefp, yp = yb;
    for(int i = 0; i < n; i++)
    {
      const float xc = CLAMPF(from[i * step], lo, hi);
      const float yc = (a0 * xc) + (a1 * xp) - (b1 * yp) - (b2 * yb);
      to[i * step] = yc;
      xp = xc;
      yb = yp;
      yp = yc;
    }
    float xn = CLAMPF(from[(n - 1) * step], lo, hi), xa = xn, yn = xn * coefn, ya = yn;
    for(int i = n - 1; i > -1; i--)
    {
      const float xc = CLAMPF(from[i * step], lo, hi);
      const float yc = (a2 * xn) + (a3 * xa) - (b1 * yn) - (b2 * ya);
      xa = xn;
      xn = xc;
      ya = yn;
      yn = yc;
      to[i * step] += yc;
    }
  };
  DT_OMP_FOR()
  for(int i = 0; i < width; i++) line(buf + i, temp + i, height, width);
  DT_OMP_FOR()
  for(int j = 0; j < height; j++) line(temp + (size_t)j * width, buf + (size_t)j * width, width, 1);
  free(temp);
  return true;
}

// Emulsion's fallback for upstream's cubic, whose 16 free coefficients run off where few blocks were measured near the corners.
// Lateral chromatic aberration grows with the distance from the centre: shift = t + (p - centre) (a1 + a3 r^2), fitted to the same
// blocks over both directions by weighted least squares, reweighted (Tukey) so stray blocks drop out. Written as the same cubic.
static bool radial_fit(const float (*const shifts)[2][2], const float *const weight, const float var[2][2], const int rows, const int cols,
                       const double cv, const double ch, double fitparams[2][2][16])
{
  struct Block { double v, h, shift[2], w; };
  const double edge = sqrt(cv * cv + ch * ch);
  for(int c = 0; c < 2; c++)
  {
    std::vector<Block> blocks;
    for(int v = 1; v < rows - 1; v++)
      for(int h = 1; h < cols - 1; h++)
      {
        float m[2];
        for(int dir = 0; dir < 2; dir++)
        {
          float p[9];
          for(int k = 0; k < 9; k++) p[k] = shifts[(v + k / 3 - 1) * cols + h + k % 3 - 1][c][dir];
          m[dir] = median9f(p);
        }
        if(sqrf(m[0]) > 4.f * var[0][c] || sqrf(m[1]) > 4.f * var[1][c] || !(weight[v * cols + h] > 0.f)) continue;
        blocks.push_back({ (v - cv) / edge, (h - ch) / edge, { m[0], m[1] }, weight[v * cols + h] });
      }
    if(blocks.size() < 32) return false;
    double q[4] = { 0 }, scale = 0;
    std::vector<double> error(blocks.size());
    for(int round = 0; round < 8; round++)
    {
      double m[4][5] = { { 0 } };
      for(size_t n = 0; n < blocks.size(); n++)
      {
        const Block &b = blocks[n];
        const double r2 = b.v * b.v + b.h * b.h;
        const double x[2][4] = { { 1, 0, b.v, b.v * r2 }, { 0, 1, b.h, b.h * r2 } };
        double e[2];
        for(int dir = 0; dir < 2; dir++)
          e[dir] = b.shift[dir] - (q[0] * x[dir][0] + q[1] * x[dir][1] + q[2] * x[dir][2] + q[3] * x[dir][3]);
        error[n] = sqrt(e[0] * e[0] + e[1] * e[1]);
        const double u = round ? error[n] / scale : 0, w = u < 1 ? b.w * (1 - u * u) * (1 - u * u) : 0;
        for(int dir = 0; dir < 2; dir++)
          for(int i = 0; i < 4; i++)
          {
            for(int j = 0; j < 4; j++) m[i][j] += w * x[dir][i] * x[dir][j];
            m[i][4] += w * x[dir][i] * b.shift[dir];
          }
      }
      for(int i = 0; i < 4; i++)
      {
        if(!(m[i][i] > 1e-9)) return false;
        for(int k = 0; k < 4; k++)
        {
          if(k == i) continue;
          const double f = m[k][i] / m[i][i];
          for(int j = i; j < 5; j++) m[k][j] -= f * m[i][j];
        }
      }
      for(int i = 0; i < 4; i++) q[i] = m[i][4] / m[i][i];
      std::nth_element(error.begin(), error.begin() + error.size() / 2, error.end());
      scale = MAX(4.685 * 1.4826 * error[error.size() / 2], .02);
    }
    const double a1 = q[2] / edge, a3 = q[3] / (edge * edge * edge);
    for(int dir = 0; dir < 2; dir++)
    {
      const double a = dir ? ch : cv, b = dir ? cv : ch;  // centre along this direction, and across it
      const double u[4] = { -a, 1, 0, 0 }, u3[4] = { -a * a * a, 3 * a * a, -3 * a, 1 }, o2[4] = { b * b, -2 * b, 1, 0 };
      for(int i = 0; i < 4; i++)
        for(int j = 0; j < 4; j++)
          fitparams[c][dir][dir ? 4 * j + i : 4 * i + j] = (i || j ? 0 : q[dir]) + (j ? 0 : a1 * u[i] + a3 * u3[i]) + a3 * u[i] * o2[j];
    }
  }
  return true;
}

// How far red (0) and blue (1) sit from green towards the corners, px: the mean over 512 px tiles of the outer picture whose
// detail pins the shift down (least squares on green's gradient). `tiles` is chosen on the first call and reused after it.
static bool misalignment(const float *const in, const int width, const int height, const unsigned char (*pattern)[6],
                         std::vector<unsigned char> tiles[2], double result[2])
{
  const int size = 512, n = size / 2, rows = height / size, cols = width / size;
  const bool first = tiles[0].empty();
  bool ok = true;
  for(int c = 0; c < 2; c++)
  {
    int oy = 0, ox = 0;
    for(int k = 0; k < 4; k++) if(pattern[k >> 1][k & 1] == 2 * c) { oy = k >> 1; ox = k & 1; }
    if(first) tiles[c].assign((size_t)rows * cols, 0);
    double sum = 0;
    int count = 0;
    DT_OMP_PRAGMA(parallel for schedule(dynamic) reduction(+ : sum, count))
    for(int t = 0; t < rows * cols; t++)
    {
      if(!first && !tiles[c][t]) continue;
      const int top = (height - rows * size) / 4 * 2 + t / cols * size, left = (width - cols * size) / 4 * 2 + t % cols * size;
      const double dy = top + size / 2 - height / 2.0, dx = left + size / 2 - width / 2.0, d = sqrt(dy * dy + dx * dx);
      if(d < .33 * sqrt((double)height * height + (double)width * width)) continue;
      std::vector<float> plane((size_t)4 * n * n);
      float *g = plane.data(), *k = g + n * n, *gs = k + n * n, *ks = gs + n * n;
      for(int y = 0; y < n; y++)
        for(int x = 0; x < n; x++)
        {
          const int Y = CLAMP(top + 2 * y + oy, 1, height - 2), X = CLAMP(left + 2 * x + ox, 1, width - 2);
          const float *p = in + (size_t)Y * width + X;
          // Not at the outermost row or column, where the neighbours would be other colours: those cells are trimmed below.
          g[y * n + x] = .25f * (p[-1] + p[1] + p[-width] + p[width]);
          k[y * n + x] = *p;
        }
      // Compare fine detail only: colour differences vary slowly.
      const int R = 4;
      for(int y = R; y < n - R; y++)
        for(int x = R; x < n - R; x++)
        {
          float a = 0, b = 0;
          for(int i = -R; i <= R; i += 2)
            for(int j = -R; j <= R; j += 2) { a += g[(y + i) * n + x + j]; b += k[(y + i) * n + x + j]; }
          gs[y * n + x] = g[y * n + x] - a / 25;
          ks[y * n + x] = k[y * n + x] - b / 25;
        }
      double m[3][3] = { { 0 } }, v[3] = { 0 }, kk = 0;
      long used = 0;
      for(int y = R + 1; y < n - R - 1; y++)
        for(int x = R + 1; x < n - R - 1; x++)
        {
          if(MAX(g[y * n + x], k[y * n + x]) > .8f) continue;  // clipped, or nearly
          // Shifts in sensor pixels: a cell is 2 px.
          const double f[3] = { gs[y * n + x], -(gs[(y + 1) * n + x] - gs[(y - 1) * n + x]) / 4, -(gs[y * n + x + 1] - gs[y * n + x - 1]) / 4 }, z = ks[y * n + x];
          for(int i = 0; i < 3; i++) { for(int j = 0; j < 3; j++) m[i][j] += f[i] * f[j]; v[i] += f[i] * z; }
          kk += z * z;
          used++;
        }
      if(used < n * n / 4) continue;
      // Green's own detail is uncorrelated with its gradient up to noise, so solve the full 3 x 3.
      const double c00 = m[1][1] * m[2][2] - m[1][2] * m[2][1], c01 = m[1][2] * m[2][0] - m[1][0] * m[2][2], c02 = m[1][0] * m[2][1] - m[1][1] * m[2][0];
      const double det = m[0][0] * c00 + m[0][1] * c01 + m[0][2] * c02;
      if(!(det > 0)) continue;
      const double inv[3][3] = { { c00, m[0][2] * m[2][1] - m[0][1] * m[2][2], m[0][1] * m[1][2] - m[0][2] * m[1][1] },
                                 { c01, m[0][0] * m[2][2] - m[0][2] * m[2][0], m[0][2] * m[1][0] - m[0][0] * m[1][2] },
                                 { c02, m[0][1] * m[2][0] - m[0][0] * m[2][1], m[0][0] * m[1][1] - m[0][1] * m[1][0] } };
      double q[3];
      for(int i = 0; i < 3; i++) q[i] = (inv[i][0] * v[0] + inv[i][1] * v[1] + inv[i][2] * v[2]) / det;
      if(!(q[0] > 1e-3)) continue;
      const double uy = dy / d, ux = dx / d, shift = (q[1] * uy + q[2] * ux) / q[0];
      const double rest = MAX(kk - q[0] * v[0] - q[1] * v[1] - q[2] * v[2], 0) / used;
      const double se = sqrt(rest * (uy * uy * inv[1][1] + 2 * uy * ux * inv[1][2] + ux * ux * inv[2][2]) / det) / q[0];
      if(first && !(se < .03)) continue;
      tiles[c][t] = 1;
      sum += MIN(fabs(shift), 4.0);
      count++;
    }
    result[c] = count ? sum / count : 0;
    if(count < 4) ok = false;
  }
  return ok;
}

// Corrects `out` in place (width × height, white-balanced and scaled so that the brightest channel's white is 1).
// `given` false measures the shifts, pass after pass, and leaves them in `fit`; `given` true applies those of `fit`.
// Returns false, with `out` untouched, when nothing could be measured or memory ran out.
static bool cacorrect(float *out, const int width, const int height, const uint32_t filters, const int iterations,
                      const bool avoidshift, EmuCaFit *fit, const bool given, const bool radial)
{
  // Because we can't break parallel processing, we need a switch do handle the errors
  bool processpasstwo = true;

  float *redfactor = NULL;
  float *bluefactor = NULL;
  float *oldraw = NULL;
  float *blockwt = NULL;
  float *RawDataTmp = NULL;
  float *Gtmp = NULL;

  const size_t ibsize = dt_round_size(width, DT_CACHELINE_FLOATS) * (size_t)(height + 2);

  const int h_width = (width + 1) / 2;
  const int h_height = (height + 1) / 2;
  const size_t h_bsize = dt_round_size(h_width, DT_CACHELINE_FLOATS) * (size_t)(h_height + 2);

  const float *const in = out;

  #define caautostrength 4.0f
  #define ts 128    // multiple of 16 for aligned buffers
  #define tsh (ts / 2)
  #define v1 (ts)
  #define v2 (2 * ts)
  #define v3 (3 * ts)
  #define v4 (4 * ts)
  #define border 8
  #define border2 (2 * border)
  #define borderh (border / 2)

  // multithreaded and partly vectorized by Ingo Weyrich

  if(avoidshift)
  {
    redfactor = dt_calloc_align_float(h_bsize);
    bluefactor = dt_calloc_align_float(h_bsize);
    oldraw = dt_calloc_align_float(h_bsize * 2);
    if(!redfactor || !bluefactor || !oldraw)
    {
      free(redfactor); free(bluefactor); free(oldraw);
      return false;
    }
    // copy raw values before ca correction
    DT_OMP_FOR()
    for(int row = 0; row < height; row++)
    {
      for(int col = (FC(row, 0, filters) & 1); col < width; col += 2)
      {
        oldraw[(size_t)row * h_width + col / 2] = in[(size_t)row * width + col];
      }
    }
  }

  double fitparams[2][2][16];

  // temporary array to store simple interpolation of G
  Gtmp = dt_calloc_align_float(ibsize);

  // temporary array to avoid race conflicts, only every second pixel needs to be saved here
  RawDataTmp = dt_alloc_align_float(ibsize / 2);


  const int vz1 = (height + border2) % (ts - border2) == 0 ? 1 : 0;
  const int hz1 = (width + border2) % (ts - border2) == 0 ? 1 : 0;
  const int vert_tiles = ceilf((float)(height + border2) / (ts - border2) + 2 + vz1);
  const int horiz_tiles = ceilf((float)(width + border2) / (ts - border2) + 2 + hz1);

  // block CA shift values and weight assigned to block
  blockwt = dt_calloc_align_float((size_t)5 * vert_tiles * horiz_tiles);
  if(!Gtmp || !RawDataTmp || !blockwt)
  {
    free(redfactor); free(bluefactor); free(oldraw); free(Gtmp); free(RawDataTmp); free(blockwt);
    return false;
  }
  float (*blockshifts)[2][2] = (float(*)[2][2])(blockwt + vert_tiles * horiz_tiles);

  float blockave[2][2] = { { 0, 0 }, { 0, 0 } };
  float blocksqave[2][2] = { { 0, 0 }, { 0, 0 } };
  float blockdenom[2][2] = { { 0, 0 }, { 0, 0 } };
  float blockvar[2][2];
  // order of 2d polynomial fit (polyord), and numpar=polyord^2
  const int polyord = 4;
  const int numpar = 16;

  const float eps = 1e-5f;
  const float eps2 = 1e-10f; // tolerance to avoid dividing by zero

  const int passes = given ? fit->passes : MIN(iterations, EMU_CA_PASSES);
  if(!given) fit->passes = 0;
  for(int it = 0; it < passes && processpasstwo; it++)
  {
    // A reminder, be very careful if you try to optimize the parallel processing loop
    // for not breaking multipass mode and clang/gcc differences.
    // See darktable file history and related problems before doing so.
    DT_OMP_PRAGMA(parallel)
    {
      // direction of the CA shift in a tile
      int GRBdir[2][3];

      int shifthfloor[3];
      int shiftvfloor[3];
      int shifthceil[3];
      int shiftvceil[3];

      // local quadratic fit to shift data within a tile
      float coeff[2][3][2];
      // measured CA shift parameters for a tile
      float CAshift[2][2];
      // polynomial fit coefficients
      // residual CA shift amount within a plaquette
      float shifthfrac[3];
      float shiftvfrac[3];
      // per thread data for evaluation of block CA shift variance
      float blockavethr[2][2] = { { 0, 0 }, { 0, 0 } };
      float blocksqavethr[2][2] = { { 0, 0 }, { 0, 0 } };
      float blockdenomthr[2][2] = { { 0, 0 }, { 0, 0 } };

      // assign working space
      // allocate all buffers in one bunch but make sure they are all aligned-64 by proper tilesize ts
      const int tilebuf_size = ts * ts;
      const int tilebuf_half_size = ts * tsh;

      const size_t buffersize = 3 * (size_t)tilebuf_size + 6 * tilebuf_half_size;
      float *data = dt_alloc_align_float(buffersize);

      // rgb data in a tile
      float *rgb[3];
      rgb[0] = (float(*))data;
      rgb[1] = (float(*))(data + tilebuf_size);
      rgb[2] = (float(*))(data + 2 * tilebuf_size);

      // high pass filter for R/B in vertical direction
      float *rbhpfh = data + 3 * tilebuf_size;
      // high pass filter for R/B in horizontal direction
      float *rbhpfv = data + 3 * tilebuf_size + 1 * tilebuf_half_size;
      // low pass filter for R/B in horizontal direction
      float *rblpfh = data + 3 * tilebuf_size + 2 * tilebuf_half_size;
      // low pass filter for R/B in vertical direction
      float *rblpfv = data + 3 * tilebuf_size + 3 * tilebuf_half_size;
      // low pass filter for colour differences in horizontal direction
      float *grblpfh = data + 3 * tilebuf_size + 4 * tilebuf_half_size;
      // low pass filter for colour differences in vertical direction
      float *grblpfv = data + 3 * tilebuf_size + 5 * tilebuf_half_size;
      // colour differences
      float *grbdiff = rbhpfh; // there is no overlap in buffer usage => share
      // green interpolated to optical sample points for R/B
      float *gshift = rbhpfv; // there is no overlap in buffer usage => share

// Main algorithm: Tile loop calculating correction parameters per tile
      DT_OMP_PRAGMA(for collapse(2) schedule(static) nowait)
      for(int top = -border; top < height; top += ts - border2)
      {
        for(int left = -border; left < width; left += ts - border2)
        {
          memset(data, 0, buffersize * sizeof(float));
          const int vblock = ((top + border) / (ts - border2)) + 1;
          const int hblock = ((left + border) / (ts - border2)) + 1;
          const int bottom = MIN(top + ts, height + border);
          const int right = MIN(left + ts, width + border);
          const int rr1 = bottom - top;
          const int cc1 = right - left;
          const int rrmin = top < 0 ? border : 0;
          const int rrmax = bottom > height ? height - top : rr1;
          const int ccmin = left < 0 ? border : 0;
          const int ccmax = right > width ? width - left : cc1;

          // rgb from input CFA data
          // rgb values should be floating point numbers between 0 and 1
          // after white balance multipliers are applied

          for(int rr = rrmin; rr < rrmax; rr++)
          {
            int row = rr + top;
            int c = FC(rr, ccmin, filters);
            const int c_diff = c ^ FC(rr, ccmin+1, filters);
            for(int cc = ccmin; cc < ccmax; cc++)
            {
              const int col = cc + left;
              const size_t indx = (size_t)row * width + col;
              const size_t indx1 = (size_t)rr * ts + cc;
              rgb[c][indx1] = in[indx];
              c ^= c_diff;
            }
          }
          // fill borders
          if(rrmin > 0)
          {
            for(int rr = 0; rr < border; rr++)
              for(int cc = ccmin; cc < ccmax; cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][rr * ts + cc] = rgb[c][(border2 - rr) * ts + cc];
             }
          }
          if(rrmax < rr1)
          {
            for(int rr = 0; rr < MIN(border, rr1 - rrmax); rr++)
              for(int cc = ccmin; cc < ccmax; cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][(rrmax + rr) * ts + cc] = in[(height - rr - 2) * (size_t)width + left + cc];
              }
          }
          if(ccmin > 0)
          {
            for(int rr = rrmin; rr < rrmax; rr++)
              for(int cc = 0; cc < border; cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][rr * ts + cc] = rgb[c][rr * ts + border2 - cc];
              }
          }
          if(ccmax < cc1)
          {
            for(int rr = rrmin; rr < rrmax; rr++)
              for(int cc = 0; cc < MIN(border, cc1 - ccmax); cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][rr * ts + ccmax + cc] = in[(top + rr) * width + (width - cc - 2)];
              }
          }
          // also, fill the image corners
          if(rrmin > 0 && ccmin > 0)
          {
            for(int rr = 0; rr < border; rr++)
              for(int cc = 0; cc < border; cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][(rr)*ts + cc] = in[(border2 - rr) * width + border2 - cc];
              }
          }
          if(rrmax < rr1 && ccmax < cc1)
          {
            for(int rr = 0; rr < MIN(border, rr1 - rrmax); rr++)
              for(int cc = 0; cc < MIN(border, cc1 - ccmax); cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][(rrmax + rr) * ts + ccmax + cc] = in[(height - rr - 2) * width + (width - cc - 2)];
              }
          }
          if(rrmin > 0 && ccmax < cc1)
          {
            for(int rr = 0; rr < border; rr++)
              for(int cc = 0; cc < MIN(border, cc1 - ccmax); cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][(rr)*ts + ccmax + cc] = in[(border2 - rr) * width + (width - cc - 2)];
              }
          }
          if(rrmax < rr1 && ccmin > 0)
          {
            for(int rr = 0; rr < MIN(border, rr1 - rrmax); rr++)
              for(int cc = 0; cc < border; cc++)
              {
                const int c = FC(rr, cc, filters);
                rgb[c][(rrmax + rr) * ts + cc] = in[(height - rr - 2) * width + (border2 - cc)];
              }
          }
          // end of border fill
          // end of initialization
            for(int rr = 3; rr < rr1 - 3; rr++)
          {
            int row = rr + top;
            for(int cc = 3 + (FC(rr, 3, filters) & 1), indx = rr * ts + cc, c = FC(rr, cc, filters);
                  cc < cc1 - 3;
                  cc += 2, indx += 2)
            {
              // compute directional weights using image gradients
              const float wtu = 1.f / sqrf(eps+ fabsf(rgb[1][indx + v1] - rgb[1][indx - v1])
                                              + fabsf(rgb[c][indx]      - rgb[c][indx - v2])
                                              + fabsf(rgb[1][indx - v1] - rgb[1][indx - v3]));
              const float wtd = 1.f / sqrf(eps+ fabsf(rgb[1][indx - v1] - rgb[1][indx + v1])
                                              + fabsf(rgb[c][indx]      - rgb[c][indx + v2])
                                              + fabsf(rgb[1][indx + v1] - rgb[1][indx + v3]));
              const float wtl = 1.f / sqrf(eps+ fabsf(rgb[1][indx + 1]  - rgb[1][indx - 1])
                                              + fabsf(rgb[c][indx]      - rgb[c][indx - 2])
                                              + fabsf(rgb[1][indx - 1]  - rgb[1][indx - 3]));
              const float wtr = 1.f / sqrf(eps+ fabsf(rgb[1][indx - 1]  - rgb[1][indx + 1])
                                              + fabsf(rgb[c][indx]      - rgb[c][indx + 2])
                                              + fabsf(rgb[1][indx + 1]  - rgb[1][indx + 3]));
              // store in rgb array the interpolated G value at R/B grid points using directional weighted average
              rgb[1][indx] = (wtu * rgb[1][indx - v1] + wtd * rgb[1][indx + v1] + wtl * rgb[1][indx - 1] + wtr * rgb[1][indx + 1])
                              / (wtu + wtd + wtl + wtr);
            }
            if(row > -1 && row < height)
            {
              for(int col = MAX(left + 3, 0), indx = rr * ts + 3 - (left < 0 ? (left + 3) : 0);
                    col < MIN(cc1 + left - 3, width);
                    col++, indx++)
              {
                Gtmp[row * width + col] = rgb[1][indx];
              }
            }
          }
          if(given) continue;  // the shifts are known: only green at the red and blue sites was needed
          for(int rr = borderh; rr < rr1 - borderh; rr++)
          {
            for(int cc = borderh + (FC(rr, 2, filters) & 1), indx = rr * ts + cc, c = FC(rr, cc, filters);
                  cc < cc1 - borderh;
                  cc += 2, indx += 2)
            {
              rbhpfv[indx >> 1] = fabsf(fabsf((rgb[1][indx] - rgb[c][indx])           - (rgb[1][indx + v4] - rgb[c][indx + v4]))
                                      + fabsf((rgb[1][indx - v4] - rgb[c][indx - v4]) - (rgb[1][indx] - rgb[c][indx]))
                                      - fabsf((rgb[1][indx - v4] - rgb[c][indx - v4]) - (rgb[1][indx + v4] - rgb[c][indx + v4])));
              rbhpfh[indx >> 1] = fabsf(fabsf((rgb[1][indx] - rgb[c][indx])           - (rgb[1][indx + 4] - rgb[c][indx + 4]))
                                      + fabsf((rgb[1][indx - 4] - rgb[c][indx - 4])   - (rgb[1][indx] - rgb[c][indx]))
                                      - fabsf((rgb[1][indx - 4] - rgb[c][indx - 4])   - (rgb[1][indx + 4] - rgb[c][indx + 4])));
                // low and high pass 1D filters of G in vertical/horizontal directions
              const float glpfv = 0.25f * (2.f * rgb[1][indx] + rgb[1][indx + v2] + rgb[1][indx - v2]);
              const float glpfh = 0.25f * (2.f * rgb[1][indx] + rgb[1][indx + 2] + rgb[1][indx - 2]);
              rblpfv[indx >> 1] = eps + fabsf(glpfv - 0.25f * (2.f * rgb[c][indx] + rgb[c][indx + v2] + rgb[c][indx - v2]));
              rblpfh[indx >> 1] = eps + fabsf(glpfh - 0.25f * (2.f * rgb[c][indx] + rgb[c][indx + 2] + rgb[c][indx - 2]));
              grblpfv[indx >> 1]= glpfv + 0.25f * (2.f * rgb[c][indx] + rgb[c][indx + v2] + rgb[c][indx - v2]);
              grblpfh[indx >> 1] = glpfh + 0.25f * (2.f * rgb[c][indx] + rgb[c][indx + 2] + rgb[c][indx - 2]);
            }
          }
          for(int dir = 0; dir < 2; dir++)
          {
            for(int k = 0; k < 3; k++)
            {
              for(int c = 0; c < 2; c++)
                coeff[dir][k][c] = 0;
            }
          }

          // along line segments, find the point along each segment that minimizes the colour variance
          // averaged over the tile; evaluate for up/down and left/right away from R/B grid point
          for(int rr = border; rr < rr1 - border; rr++)
          {
            for(int cc = border + (FC(rr, 2, filters) & 1), indx = rr * ts + cc, c = FC(rr, cc, filters);
                  cc < cc1 - border;
                  cc += 2, indx += 2)
            {
              // in linear interpolation, colour differences are a quadratic function of interpolation
              // position; solve for the interpolation position that minimizes colour difference variance over the tile
                // vertical
              float gdiff = 0.3125f * (rgb[1][indx + ts] - rgb[1][indx - ts])
                         + 0.09375f * (rgb[1][indx + ts + 1] - rgb[1][indx - ts + 1] + rgb[1][indx + ts - 1] - rgb[1][indx - ts - 1]);
              float deltgrb = (rgb[c][indx] - rgb[1][indx]);
              float gradwt = fabsf(0.25f *  rbhpfv[indx >> 1] + 0.125f * (rbhpfv[(indx >> 1) + 1] + rbhpfv[(indx >> 1) - 1]))
                             * (grblpfv[(indx >> 1) - v1] + grblpfv[(indx >> 1) + v1])
                             / (eps + 0.1f * (grblpfv[(indx >> 1) - v1] + grblpfv[(indx >> 1) + v1]) + rblpfv[(indx >> 1) - v1] + rblpfv[(indx >> 1) + v1]);
              coeff[0][0][c >> 1] += gradwt * deltgrb * deltgrb;
              coeff[0][1][c >> 1] += gradwt * gdiff * deltgrb;
              coeff[0][2][c >> 1] += gradwt * gdiff * gdiff;
                // horizontal
              gdiff = 0.3125f * (rgb[1][indx + 1] - rgb[1][indx - 1])
                   + 0.09375f * (rgb[1][indx + 1 + ts] - rgb[1][indx - 1 + ts] + rgb[1][indx + 1 - ts] - rgb[1][indx - 1 - ts]);
              gradwt = fabsf(0.25f * rbhpfh[indx >> 1] + 0.125f * (rbhpfh[(indx >> 1) + v1] + rbhpfh[(indx >> 1) - v1]))
                       * (grblpfh[(indx >> 1) - 1] + grblpfh[(indx >> 1) + 1])
                       / (eps + 0.1f * (grblpfh[(indx >> 1) - 1] + grblpfh[(indx >> 1) + 1]) + rblpfh[(indx >> 1) - 1] + rblpfh[(indx >> 1) + 1]);
              coeff[1][0][c >> 1] += gradwt * deltgrb * deltgrb;
              coeff[1][1][c >> 1] += gradwt * gdiff * deltgrb;
              coeff[1][2][c >> 1] += gradwt * gdiff * gdiff;
              //  In Mathematica,
              //  f[x_]=Expand[Total[Flatten[
              //  ((1-x) RotateLeft[Gint,shift1]+x
              //  RotateLeft[Gint,shift2]-cfapad)^2[[dv;;-1;;2,dh;;-1;;2]]]]];
              //  extremum = -.5Coefficient[f[x],x]/Coefficient[f[x],x^2]
            }
          }

          for(int c = 0; c < 2; c++)
          {
            for(int dir = 0; dir < 2; dir++)
            { // vert/hor
              // CAshift[dir][c] are the locations
              // that minimize colour difference variances;
              // This is the approximate _optical_ location of the R/B pixels
              if(coeff[dir][2][c] > eps2)
              {
                CAshift[dir][c] = coeff[dir][1][c] / coeff[dir][2][c];
                blockwt[vblock * horiz_tiles + hblock] = coeff[dir][2][c] / (eps + coeff[dir][0][c]);
              }
              else
              {
                CAshift[dir][c] = 17.0f;
                blockwt[vblock * horiz_tiles + hblock] = 0;
              }
              // data structure = CAshift[vert/hor][colour]
              // dir : 0=vert, 1=hor
              // offset gives NW corner of square containing the min; dir : 0=vert, 1=hor
              if(fabsf(CAshift[dir][c]) < 2.0f)
              {
                blockavethr[dir][c] += CAshift[dir][c];
                blocksqavethr[dir][c] += sqrf(CAshift[dir][c]);
                blockdenomthr[dir][c] += 1;
              }
              // evaluate the shifts to the location that minimizes CA within the tile
              blockshifts[vblock * horiz_tiles + hblock][c][dir] = CAshift[dir][c]; // vert/hor CA shift for R/B
            } // vert/hor
          }   // colour
        }
      }
      // end of diagnostic pass per tile

      DT_OMP_PRAGMA(critical(cadetectpass2))
      {
        for(int dir = 0; dir < 2; dir++)
          for(int c = 0; c < 2; c++)
          {
            blockdenom[dir][c] += blockdenomthr[dir][c];
            blocksqave[dir][c] += blocksqavethr[dir][c];
            blockave[dir][c] += blockavethr[dir][c];
          }
      }

      DT_OMP_PRAGMA(barrier)

      DT_OMP_PRAGMA(single)
      {
        if(given) memcpy(fitparams, fit->shift[it], sizeof(fitparams));
        else for(int dir = 0; dir < 2; dir++)
        {
          for(int c = 0; c < 2; c++)
          {
            if(blockdenom[dir][c])
              blockvar[dir][c] = blocksqave[dir][c] / blockdenom[dir][c] - sqrf(blockave[dir][c] / blockdenom[dir][c]);
            else
            {
              processpasstwo = false;
              break;
            }
          }
        }
        // now prepare for CA correction pass
        // first, fill border blocks of blockshift array
        if(processpasstwo && !given)
        {
          for(int vblock = 1; vblock < vert_tiles - 1; vblock++)
          { // left and right sides
            for(int c = 0; c < 2; c++)
            {
              for(int i = 0; i < 2; i++)
              {
                blockshifts[vblock * horiz_tiles][c][i] = blockshifts[(vblock)*horiz_tiles + 2][c][i];
                blockshifts[vblock * horiz_tiles + horiz_tiles - 1][c][i] = blockshifts[(vblock)*horiz_tiles + horiz_tiles - 3][c][i];
              }
            }
          }
          for(int hblock = 0; hblock < horiz_tiles; hblock++)
          { // top and bottom sides
            for(int c = 0; c < 2; c++)
            {
              for(int i = 0; i < 2; i++)
              {
                blockshifts[hblock][c][i] = blockshifts[2 * horiz_tiles + hblock][c][i];
                blockshifts[(vert_tiles - 1) * horiz_tiles + hblock][c][i] = blockshifts[(vert_tiles - 3) * horiz_tiles + hblock][c][i];
              }
            }
          }
          // end of filling border pixels of blockshift array
          // initialize fit arrays
          double polymat[2][2][256];
          double shiftmat[2][2][16];

          for(int i = 0; i < 256; i++)
            polymat[0][0][i] = polymat[0][1][i] = polymat[1][0][i] = polymat[1][1][i] = 0;

          for(int i = 0; i < 16; i++)
            shiftmat[0][0][i] = shiftmat[0][1][i] = shiftmat[1][0][i] = shiftmat[1][1][i] = 0;

          int numblox[2] = { 0, 0 };

          for(int vblock = 1; vblock < vert_tiles - 1; vblock++)
          {
            for(int hblock = 1; hblock < horiz_tiles - 1; hblock++)
            {
              // block 3x3 median of blockshifts for robustness
              for(int c = 0; c < 2; c++)
              {
                float bstemp[2];
                for(int dir = 0; dir < 2; dir++)
                {
                  const float p[9] =
                        { blockshifts[(vblock - 1) * horiz_tiles + hblock - 1][c][dir],
                          blockshifts[(vblock - 1) * horiz_tiles + hblock    ][c][dir],
                          blockshifts[(vblock - 1) * horiz_tiles + hblock + 1][c][dir],
                          blockshifts[(vblock)     * horiz_tiles + hblock - 1][c][dir],
                          blockshifts[(vblock)     * horiz_tiles + hblock    ][c][dir],
                          blockshifts[(vblock)     * horiz_tiles + hblock + 1][c][dir],
                          blockshifts[(vblock + 1) * horiz_tiles + hblock - 1][c][dir],
                          blockshifts[(vblock + 1) * horiz_tiles + hblock    ][c][dir],
                          blockshifts[(vblock + 1) * horiz_tiles + hblock + 1][c][dir] };
                  bstemp[dir] = median9f(p);
                }
                  // now prepare coefficient matrix; use only data points within caautostrength/2 std devs of zero
                if(sqrf(bstemp[0]) > caautostrength * blockvar[0][c] || sqrf(bstemp[1]) > caautostrength * blockvar[1][c])
                  continue;

                numblox[c]++;
                double powVblockInit = 1.0;
                for(int i = 0; i < polyord; i++)
                {
                  double powHblockInit = 1.0;
                  for(int j = 0; j < polyord; j++)
                  {
                    double powVblock = powVblockInit;
                    for(int m = 0; m < polyord; m++)
                    {
                      double powHblock = powHblockInit;
                      for(int n = 0; n < polyord; n++)
                      {
                        double inc = powVblock * powHblock * blockwt[vblock * horiz_tiles + hblock];
                        size_t idx = numpar * (polyord * i + j) + (polyord * m + n);
                        polymat[c][0][idx] += inc;
                        polymat[c][1][idx] += inc;
                        powHblock *= hblock;
                      }
                      powVblock *= vblock;
                    }
                    double blkinc = powVblockInit * powHblockInit * blockwt[vblock * horiz_tiles + hblock];
                    shiftmat[c][0][(polyord * i + j)] += blkinc * bstemp[0];
                    shiftmat[c][1][(polyord * i + j)] += blkinc * bstemp[1];
                    powHblockInit *= hblock;
                  }
                  powVblockInit *= vblock;
                }   // monomials
              }     // c
            }       // blocks
          }

          numblox[1] = MIN(numblox[0], numblox[1]);
          // Upstream drops to a linear fit below 32 blocks, but solves it from the cubic fit's matrix
          // (rows 16 apart, read as 4 apart), so its shifts mean nothing. Leave the photo alone instead.
          if(numblox[1] < 32) processpasstwo = false;

          if(processpasstwo)
          {
            // fit parameters to blockshifts
            if(radial)
              processpasstwo = radial_fit(blockshifts, blockwt, blockvar, vert_tiles, horiz_tiles, (height / 2.0 - ts / 2.0 + border) / (ts - border2) + 1,
                                          (width / 2.0 - ts / 2.0 + border) / (ts - border2) + 1, fitparams);
            else for(int c = 0; c < 2; c++)
              for(int dir = 0; dir < 2; dir++)
              {
                if(!_LinEqSolve(numpar, polymat[c][dir], shiftmat[c][dir], fitparams[c][dir]))
                {
                  processpasstwo = false;
                }
              }
          }
        }
        if(processpasstwo && !given)
        {
          memcpy(fit->shift[it], fitparams, sizeof(fitparams));
          fit->passes = it + 1;
        }
        // fitparams[polyord*i+j] gives the coefficients of (vblock^i hblock^j) in a polynomial fit for i,j<=4
      }
      // end of initialization for CA correction pass
      // only executed if cared and cablue are zero

      // Main algorithm: Tile loop
      if(processpasstwo)
      {
        DT_OMP_PRAGMA(for schedule(static) collapse(2) nowait)
        for(int top = -border; top < height; top += ts - border2)
        {
          for(int left = -border; left < width; left += ts - border2)
          {
            memset(data, 0, buffersize * sizeof(float));
            float lblockshifts[2][2];
            const int vblock = ((top + border) / (ts - border2)) + 1;
            const int hblock = ((left + border) / (ts - border2)) + 1;
            const int bottom = MIN(top + ts, height + border);
            const int right = MIN(left + ts, width + border);
            const int rr1 = bottom - top;
            const int cc1 = right - left;

            const int rrmin = top < 0 ? border : 0;
            const int rrmax = bottom > height ? height - top : rr1;
            const int ccmin = left < 0 ? border : 0;
            const int ccmax = right > width ? width - left : cc1;

            // rgb from input CFA data
            // rgb values should be floating point number between 0 and 1
            // after white balance multipliers are applied

            for(int rr = rrmin; rr < rrmax; rr++)
            {
              int row = rr + top;
              int c = FC(rr, ccmin, filters);
              const int c_diff = c ^ FC(rr, ccmin+1, filters);
              for(int cc = ccmin; cc < ccmax; cc++)
              {
                const int col = cc + left;
                const size_t indx = (size_t)row * width + col;
                const size_t indx1 = (size_t)rr * ts + cc;
                rgb[c][indx1] = in[indx];

                if((c & 1) == 0)
                  rgb[1][indx1] = Gtmp[indx];
                c ^= c_diff;
              }
            }

            // fill borders
            if(rrmin > 0)
            {
              for(int rr = 0; rr < border; rr++)
                for(int cc = ccmin; cc < ccmax; cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][rr * ts + cc] = rgb[c][(border2 - rr) * ts + cc];
                  rgb[1][rr * ts + cc] = rgb[1][(border2 - rr) * ts + cc];
                }
            }
            if(rrmax < rr1)
            {
              for(int rr = 0; rr < MIN(border, rr1 - rrmax); rr++)
                for(int cc = ccmin; cc < ccmax; cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][(rrmax + rr) * ts + cc] = in[(height - rr - 2) * (size_t)width + left + cc];
                  rgb[1][(rrmax + rr) * ts + cc] = Gtmp[(height - rr - 2) * (size_t)width + left + cc];
                }
            }
            if(ccmin > 0)
            {
              for(int rr = rrmin; rr < rrmax; rr++)
                for(int cc = 0; cc < border; cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][rr * ts + cc] = rgb[c][rr * ts + border2 - cc];
                  rgb[1][rr * ts + cc] = rgb[1][rr * ts + border2 - cc];
                }
            }
            if(ccmax < cc1)
            {
              for(int rr = rrmin; rr < rrmax; rr++)
                for(int cc = 0; cc < MIN(border, cc1 - ccmax); cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][rr * ts + ccmax + cc] = in[(top + rr) * width + (width - cc - 2)];
                  rgb[1][rr * ts + ccmax + cc] = Gtmp[(top + rr) * width + (width - cc - 2)];
                }
            }
            // also, fill the image corners
            if(rrmin > 0 && ccmin > 0)
            {
              for(int rr = 0; rr < border; rr++)
                for(int cc = 0; cc < border; cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][(rr)*ts + cc] = in[(border2 - rr) * width + border2 - cc];
                  rgb[1][(rr)*ts + cc] = Gtmp[(border2 - rr) * width + border2 - cc];
                }
            }
            if(rrmax < rr1 && ccmax < cc1)
            {
              for(int rr = 0; rr < MIN(border, rr1 - rrmax); rr++)
                for(int cc = 0; cc < MIN(border, cc1 - ccmax); cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][(rrmax + rr) * ts + ccmax + cc] = in[(height - rr - 2) * width + (width - cc - 2)];
                  rgb[1][(rrmax + rr) * ts + ccmax + cc] = Gtmp[(height - rr - 2) * width + (width - cc - 2)];
                }
            }
            if(rrmin > 0 && ccmax < cc1)
            {
              for(int rr = 0; rr < border; rr++)
                for(int cc = 0; cc < MIN(border, cc1 - ccmax); cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][(rr)*ts + ccmax + cc] = in[(border2 - rr) * width + (width - cc - 2)];
                  rgb[1][(rr)*ts + ccmax + cc] = Gtmp[(border2 - rr) * width + (width - cc - 2)];
                }
            }
           if(rrmax < rr1 && ccmin > 0)
            {
              for(int rr = 0; rr < MIN(border, rr1 - rrmax); rr++)
                for(int cc = 0; cc < border; cc++)
                {
                  const int c = FC(rr, cc, filters);
                  rgb[c][(rrmax + rr) * ts + cc] = in[(height - rr - 2) * width + (border2 - cc)];
                  rgb[1][(rrmax + rr) * ts + cc] = Gtmp[(height - rr - 2) * width + (border2 - cc)];
                }
            }
            // end of border fill
            {
              // CA auto correction; use CA diagnostic pass to set shift parameters
              lblockshifts[0][0] = lblockshifts[0][1] = 0;
              lblockshifts[1][0] = lblockshifts[1][1] = 0;
              float powVblock = 1.0f;
              for(int i = 0; i < polyord; i++)
              {
                float powHblock = powVblock;
                for(int j = 0; j < polyord; j++)
                {
                  lblockshifts[0][0] += powHblock * fitparams[0][0][polyord * i + j];
                  lblockshifts[0][1] += powHblock * fitparams[0][1][polyord * i + j];
                  lblockshifts[1][0] += powHblock * fitparams[1][0][polyord * i + j];
                  lblockshifts[1][1] += powHblock * fitparams[1][1][polyord * i + j];
                  powHblock *= hblock;
                }
                powVblock *= vblock;
              }
              const float bslim = 3.99f; // max allowed CA shift
              lblockshifts[0][0] = CLAMPF(lblockshifts[0][0], -bslim, bslim);
              lblockshifts[0][1] = CLAMPF(lblockshifts[0][1], -bslim, bslim);
              lblockshifts[1][0] = CLAMPF(lblockshifts[1][0], -bslim, bslim);
              lblockshifts[1][1] = CLAMPF(lblockshifts[1][1], -bslim, bslim);
            } // end of setting CA shift parameters

            for(int c = 0; c < 3; c += 2)
            {
              // some parameters for the bilinear interpolation
              shiftvfloor[c] = floorf(lblockshifts[c >> 1][0]);
              shiftvceil[c] = ceilf(lblockshifts[c >> 1][0]);
              if(lblockshifts[c>>1][0] < 0.f)
              {
                const int tmp = shiftvfloor[c];
                shiftvfloor[c] = shiftvceil[c];
                shiftvceil[c] = tmp;
              }
              shiftvfrac[c] = fabsf(lblockshifts[c>>1][0] - shiftvfloor[c]);
              shifthfloor[c] = floorf(lblockshifts[c >> 1][1]);
              shifthceil[c] = ceilf(lblockshifts[c >> 1][1]);
              if(lblockshifts[c>>1][1] < 0.f)
              {
                const int tmp = shifthfloor[c];
                shifthfloor[c] = shifthceil[c];
                shifthceil[c] = tmp;
              }
              shifthfrac[c] = fabsf(lblockshifts[c>>1][1] - shifthfloor[c]);

              GRBdir[0][c] = lblockshifts[c >> 1][0] > 0 ? 2 : -2;
              GRBdir[1][c] = lblockshifts[c >> 1][1] > 0 ? 2 : -2;
            }


            for(int rr = borderh; rr < rr1 - borderh; rr++)
            {
              for(int cc = borderh + (FC(rr, 2, filters) & 1), c = FC(rr, cc, filters); cc < cc1 - borderh; cc += 2)
              {
                // perform CA correction using colour ratios or colour differences
                const float Ginthfloor = interpolatef(shifthfrac[c],
                                                      rgb[1][(rr + shiftvfloor[c]) * ts + cc + shifthceil[c]],
                                                      rgb[1][(rr + shiftvfloor[c]) * ts + cc + shifthfloor[c]]);
                const float Ginthceil = interpolatef(shifthfrac[c],
                                                      rgb[1][(rr + shiftvceil[c]) * ts + cc + shifthceil[c]],
                                                      rgb[1][(rr + shiftvceil[c]) * ts + cc + shifthfloor[c]]);
                // Gint is bilinear interpolation of G at CA shift point
                const float Gint = interpolatef(shiftvfrac[c], Ginthceil, Ginthfloor);

                // determine R/B at grid points using colour differences at shift point plus interpolated G value at grid point
                // but first we need to interpolate G-R/G-B to grid points...
                grbdiff[(rr*ts + cc) >> 1] = Gint - rgb[c][rr*ts + cc];
                gshift[(rr*ts + cc) >> 1] = Gint;
              }
            }

            shifthfrac[0] /= 2.f;
            shifthfrac[2] /= 2.f;
            shiftvfrac[0] /= 2.f;
            shiftvfrac[2] /= 2.f;

            // this loop does not deserve vectorization in mainly because the most expensive part with the
            // divisions does not happen often (less than 1/10 in my tests)
            for(int rr = border; rr < rr1 - border; rr++)
            {
              for(int cc = border + (FC(rr, 2, filters) & 1), c = FC(rr, cc, filters), indx = rr * ts + cc;
                      cc < cc1 - border;
                      cc += 2, indx += 2)
              {
                const float grbdiffold = rgb[1][indx] - rgb[c][indx];
                // interpolate colour difference from optical R/B locations to grid locations
                const float grbdiffinthfloor = interpolatef(shifthfrac[c],
                                                            grbdiff[(indx - GRBdir[1][c]) >> 1],
                                                            grbdiff[indx >> 1]);
                const float grbdiffinthceil  = interpolatef(shifthfrac[c],
                                                            grbdiff[((rr - GRBdir[0][c]) * ts + cc - GRBdir[1][c]) >> 1],
                                                            grbdiff[((rr - GRBdir[0][c]) * ts + cc) >> 1]);
                // grbdiffint is bilinear interpolation of G-R/G-B at grid point
                float grbdiffint = interpolatef(shiftvfrac[c], grbdiffinthceil, grbdiffinthfloor);

                // now determine R/B at grid points using interpolated colour differences and interpolated G value at grid point
                const float RBint = rgb[1][indx] - grbdiffint;
                if(fabsf(RBint - rgb[c][indx]) < 0.25f * (RBint + rgb[c][indx]))
                {
                  if(fabsf(grbdiffold) > fabsf(grbdiffint))
                    rgb[c][indx] = RBint;
                }
                else
                {
                  // gradient weights using difference from G at CA shift points and G at grid points
                  const float p0 = 1.0f / (eps + fabsf(rgb[1][indx] - gshift[indx >> 1]));
                  const float p1 = 1.0f / (eps + fabsf(rgb[1][indx] - gshift[(indx - GRBdir[1][c]) >> 1]));
                  const float p2 = 1.0f / (eps + fabsf(rgb[1][indx] - gshift[((rr - GRBdir[0][c]) * ts + cc) >> 1]));
                  const float p3 = 1.0f / (eps + fabsf(rgb[1][indx] - gshift[((rr - GRBdir[0][c]) * ts + cc - GRBdir[1][c]) >> 1]));

                  grbdiffint = (p0 * grbdiff[indx >> 1]
                              + p1 * grbdiff[(indx - GRBdir[1][c]) >> 1]
                              + p2 * grbdiff[((rr - GRBdir[0][c]) * ts + cc) >> 1]
                              + p3 * grbdiff[((rr - GRBdir[0][c]) * ts + cc - GRBdir[1][c]) >> 1])
                             / (p0 + p1 + p2 + p3);

                  // now determine R/B at grid points using interpolated colour differences and interpolated G
                  // value at grid point
                  if(fabsf(grbdiffold) > fabsf(grbdiffint))
                    rgb[c][indx] = rgb[1][indx] - grbdiffint;
                }

                // if colour difference interpolation overshot the correction, just desaturate
                if(grbdiffold * grbdiffint < 0)
                  rgb[c][indx] = rgb[1][indx] - 0.5f * (grbdiffold + grbdiffint);
              }
            }
            // copy CA corrected results to temporary image matrix
            for(int rr = border; rr < rr1 - border; rr++)
            {
              const int c = FC(rr + top, left + border + (FC(rr + top, 2, filters) & 1), filters);
              for(int row = rr + top, cc = border + (FC(rr, 2, filters) & 1), indx = (row * width + cc + left) >> 1;
                    cc < cc1 - border; cc += 2, indx++)
              {
                RawDataTmp[indx] = rgb[c][(rr)*ts + cc];
              }
            }
          }
        }

DT_OMP_PRAGMA(barrier)
// copy temporary image matrix back to image matrix
        DT_OMP_PRAGMA(for)
        for(int row = 0; row < height; row++)
          for(int col = 0 + (FC(row, 0, filters) & 1), indx = (row * width + col) >> 1; col < width; col += 2, indx++)
          {
            out[row * width + col] = RawDataTmp[indx];
          }
      }
      free(data);
    }
  }

  if(avoidshift && fit->passes > 0)
  {
    // to avoid or at least reduce the colour shift caused by raw ca correction we compute the per pixel difference factors
    // of red and blue channel and apply a gaussian blur to them.
    // Then we apply the resulting factors per pixel on the result of raw ca correction
    DT_OMP_FOR()
    for(int row = 0; row < height; row++)
    {
      const int firstCol = FC(row, 0, filters) & 1;
      const int color    = FC(row, firstCol, filters);
      float *nongreen    = (color == 0) ? redfactor : bluefactor;
      for(int col = firstCol; col < width; col += 2)
      {
        const size_t index = (size_t)row * width + col;
        const size_t oindex = (size_t)row * h_width + col / 2;
        nongreen[(row / 2) * h_width + col / 2] = CLAMPF(oldraw[oindex] / in[index], 0.5f, 2.0f);
      }
    }

    if(height % 2)
    {
      // odd height => factors are not set in last row => use values of preceding row
      for(int col = 0; col < h_width; col++)
      {
        redfactor[(h_height-1) * h_width + col] =  redfactor[(h_height-2) * h_width + col];
        bluefactor[(h_height-1) * h_width + col] =  bluefactor[(h_height-2) * h_width + col];
      }
    }

    if(width % 2)
    {
      // odd width => factors for one channel are not set in last column => use value of preceding column
      const int ngRow = 1 - (FC(0, 0, filters) & 1);
      const int ngCol = FC(ngRow, 0, filters) & 1;
      const int color = FC(ngRow, ngCol, filters);
      float *nongreen = (color == 0) ? redfactor : bluefactor;
      for(int row = 0; row < h_height; row++)
      {
        nongreen[row * h_width + h_width - 1] = nongreen[row * h_width + h_width - 2];
      }
    }

    // blur correction factors
    if(gaussian_blur(redfactor, h_width, h_height, 30.0f, 0.1f, 10.0f)
       && gaussian_blur(bluefactor, h_width, h_height, 30.0f, 0.1f, 10.0f))
    {
      DT_OMP_FOR()
      for(int row = 2; row < height - 2; row++)
      {
        const int firstCol = FC(row, 0, filters) & 1;
        const int color = FC(row, firstCol, filters);
        float *nongreen = (color == 0) ? redfactor : bluefactor;
        for(int col = firstCol; col < width - 2; col += 2)
        {
          const float correction = nongreen[row / 2 * h_width + col / 2];
          out[(size_t)row * width + col] *= correction;
        }
      }
    }
  }

  free(blockwt);
  free(RawDataTmp);
  free(Gtmp);
  free(redfactor);
  free(bluefactor);
  free(oldraw);
  return fit->passes > 0;
}

int emu_ca_correct(float *cfa, int width, int height, const unsigned char (*pattern)[6], const float *mul, int avoid_shift, EmuCaFit *fit,
                   int given)
{
  if(width < 256 || height < 256) return 0;
  // dcraw's filter word for a 2 × 2 pattern, both greens as 1 (upstream tests colours with `c & 1`).
  uint32_t filters = 0;
  for(int r = 0; r < 8; r++)
    for(int c = 0; c < 2; c++) filters |= (uint32_t)pattern[r & 1][c] << (((r << 1 & 14) + c) << 1);
  const float top = MAX(mul[0], MAX(mul[1], mul[2]));
  float gain[2][2];
  for(int r = 0; r < 2; r++)
    for(int c = 0; c < 2; c++) gain[r][c] = mul[pattern[r][c]] / top;
  DT_OMP_FOR()
  for(int row = 0; row < height; row++)
    for(int col = 0; col < width; col++) cfa[(size_t)row * width + col] *= gain[row & 1][col & 1];
  bool done = false;
  const size_t size = (size_t)width * height;
  const std::vector<float> untouched(cfa, cfa + size);
  const auto restore = [&](const int c) {  // red or blue as it came
    DT_OMP_FOR()
    for(int row = 0; row < height; row++)
      for(int col = 0; col < width; col++)
        if(pattern[row & 1][col & 1] == 2 * c) cfa[(size_t)row * width + col] = untouched[(size_t)row * width + col];
  };
  if(given)
    done = (fit->use[0] || fit->use[1]) && cacorrect(cfa, width, height, filters, EMU_CA_PASSES, avoid_shift != 0, fit, true, false);
  else
  {
    // Measure how far each colour is off towards the corners, before and after, and keep its correction only when that is clearly
    // less: upstream's fit first, then the radial one for a colour it didn't help.
    std::vector<unsigned char> tiles[2];
    double before[2], after[2];
    memset(fit, 0, sizeof(*fit));
    if(misalignment(cfa, width, height, pattern, tiles, before))
    {
      const double limit[2] = { MIN(before[0] - .03, before[0] * .6), MIN(before[1] - .03, before[1] * .6) };  // px
      if(cacorrect(cfa, width, height, filters, EMU_CA_PASSES, avoid_shift != 0, fit, false, false))
      {
        misalignment(cfa, width, height, pattern, tiles, after);
        for(int c = 0; c < 2; c++) fit->use[c] = after[c] < limit[c];
      }
      if(!fit->use[0] || !fit->use[1])
      {
        EmuCaFit other;
        memset(&other, 0, sizeof(other));
        std::vector<float> second(untouched);
        if(cacorrect(second.data(), width, height, filters, EMU_CA_PASSES, avoid_shift != 0, &other, false, true))
        {
          misalignment(second.data(), width, height, pattern, tiles, after);
          for(int c = 0; c < 2; c++)
          {
            if(fit->use[c] || !(after[c] < limit[c])) continue;
            fit->use[c] = 1;
            for(int it = 0; it < EMU_CA_PASSES; it++) memcpy(fit->shift[it][c], other.shift[it][c], sizeof(other.shift[it][c]));
            fit->passes = MAX(fit->passes, other.passes);
            DT_OMP_FOR()
            for(int row = 0; row < height; row++)
              for(int col = 0; col < width; col++)
                if(pattern[row & 1][col & 1] == 2 * c) cfa[(size_t)row * width + col] = second[(size_t)row * width + col];
          }
        }
      }
      done = fit->use[0] || fit->use[1];
    }
  }
  for(int c = 0; c < 2; c++) if(!done || !fit->use[c]) restore(c);
  DT_OMP_FOR()
  for(int row = 0; row < height; row++)
    for(int col = 0; col < width; col++) cfa[(size_t)row * width + col] /= gain[row & 1][col & 1];
  return done ? 1 : 0;
}
