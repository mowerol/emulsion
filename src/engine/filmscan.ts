// Copyright (C) 2020-2026 darktable developers (negadoctor).
// Film Scan: a colour negative scanned and inverted, in place of spektrafilm's print (lattice B).
// Plan: docs/plans/film-scan.md; research: docs/research/film-scanning.md.
//
// 1. The scanner's read: Status M density of the developed negative, from the stock's own dye and
//    base spectra (spektrafilm data pack 0.3.3, CC BY-SA 4.0), as SMPTE ST 2065-2 Eq. (1) defines
//    scanner density, with the ISO 5-3 Status M responsivities digitised in spektrafilm's initial
//    public commit 63e0b34 (agx_emulsion/data/densitometer/status_M, from Giorgianni, Madden &
//    Kriss, Digital Color Management, Wiley 2009, p. 335). A wavelength without spectral data gives
//    no light, as in darktable's spektra_sim.c (density_to_light zeroes NaN transmittance).
// 2. Grey balance: each channel's density is mapped to the green density a neutral grey of the same
//    exposure has on this stock, from the stock's own grey ramp: the per-film-type balance curves
//    (red and blue against green along neutral greys) of Fuji's lab-scanner patent US6160634.
// 3. The inversion: darktable's negadoctor (src/iop/negadoctor.c at
//    c247126f9a7a2c3cdfc0f675a7698c24710438ca: commit_params and _process_pixel), its maths
//    unchanged.
// 4. A 3x3 from the scanner's channels to linear Rec.2020, fitted per stock to the stock's own print
//    colours (tools/spektrabake/bake-scan.ts).
// Lattice B holds steps 1 and 2, the balanced density (scanDensity); the shader finishes the scan
// (stages/filmcore.glsl scanFinish: Auto levels' a·d + b, engine/scanauto.ts, then steps 3 and 4)
// and encodes it as lattice B is for a print (tools/spektrabake/main.c oetf: the sRGB curve on
// linear Rec.2020), so the rest of the Film stage reads it unchanged.
// Deviations (Oli, 2026-11-30): spektrafilm's simulated negative is read through Status M and fed to
// negadoctor, which upstream takes from a camera or scanner capture; negadoctor's pickers are
// applied to a reference scene exposed on the stock, not to a photo (bake-scan.ts); the grey balance
// before it replaces its shadow and highlight balance pickers, which tinted these films' shadows;
// the colour matrix is ours, fitted to the stock's print colours, the purpose Fuji's patents give a
// lab scanner's colour matrix (US6101273, US6987589).
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Vec3 } from '../film/stocks';

/** Spectral samples: 380–780 nm in 5 nm steps (spektrafilm's SPECTRAL_SHAPE, darktable's SF_NWL). */
export const SCAN_WAVELENGTHS = 81;

/** negadoctor's parameters (dt_iop_negadoctor_params_t), colour film. */
export interface Negadoctor {
  /** The film base as the scanner reads it: transmittance per channel. */
  dmin: Vec3;
  wbHigh: Vec3;
  wbLow: Vec3;
  dmax: number;
  offset: number;
  black: number;
  gamma: number;
  softClip: number;
  exposure: number;
}

/** What `public/looks/film/scan/<film>.json` holds. */
export interface FilmScanData {
  version: 1;
  film: string;
  /** Status M responsivities, SCAN_WAVELENGTHS x RGB, linear. */
  statusM: number[];
  /** The stock's dye density spectra (spektrafilm channel_density), SCAN_WAVELENGTHS x CMY; null where unmeasured. */
  dye: (number | null)[];
  /** The stock's base density spectrum; null where unmeasured. */
  base: (number | null)[];
  /** The stock's neutral greys, a quarter stop apart and darkest first (RAMP_STOPS), as density above the base per channel (K x RGB). */
  greyRamp: number[];
  negadoctor: Negadoctor;
  /** Scanner channels to linear Rec.2020, row-major. */
  matrix: number[];
}

/** Transmittance of the developed film (lattice B's input: CMY dye amounts) as Status M reads it. */
export function scannerTransmittance(scan: FilmScanData, cmy: Vec3): Vec3 {
  const t: Vec3 = [0, 0, 0];
  const norm: Vec3 = [0, 0, 0];
  for (let l = 0; l < SCAN_WAVELENGTHS; l++) {
    let d = scan.base[l];
    for (let k = 0; k < 3 && d !== null; k++) {
      const dye = scan.dye[3 * l + k];
      d = dye === null ? null : d + dye * cmy[k];
    }
    const light = d === null ? 0 : 10 ** -d;
    for (let c = 0; c < 3; c++) {
      const s = scan.statusM[3 * l + c];
      t[c] += s * light;
      norm[c] += s;
    }
  }
  return [t[0] / norm[0], t[1] / norm[1], t[2] / norm[2]];
}

/** The grey ramp's scene exposures, in stops from 18 % grey. */
export const RAMP_STOPS = Array.from({ length: 89 }, (_, i) => -12 + i / 4);

/** Density above the base, each channel mapped to the green density of the neutral grey it belongs to. */
export function balanceDensity(ramp: number[], d: Vec3): Vec3 {
  const k = ramp.length / 3;
  return [0, 1, 2].map((c) => {
    if (c === 1) return d[1];
    // Piecewise linear along the ramp, extended past its ends by the end segments.
    let i = 1;
    while (i < k - 1 && ramp[3 * i + c] < d[c]) i++;
    const x0 = ramp[3 * (i - 1) + c], x1 = ramp[3 * i + c], y0 = ramp[3 * (i - 1) + 1], y1 = ramp[3 * i + 1];
    return x1 === x0 ? y1 : y0 + (y1 - y0) * (d[c] - x0) / (x1 - x0);
  }) as Vec3;
}

/** Grey balance on the scanner's transmittance: the base's, darkened by the balanced density. */
export function balanceTransmittance(scan: FilmScanData, t: Vec3): Vec3 {
  const dmin = scan.negadoctor.dmin;
  const d = balanceDensity(scan.greyRamp, t.map((v, c) => Math.log10(dmin[c] / Math.max(v, THRESHOLD))) as Vec3);
  return d.map((v, c) => dmin[c] * 10 ** -v) as Vec3;
}

/** The scanner's transmittance after grey balance. */
export const balancedTransmittance = (scan: FilmScanData, cmy: Vec3): Vec3 => balanceTransmittance(scan, scannerTransmittance(scan, cmy));

/** negadoctor.c: -32 EV. */
const THRESHOLD = 2.3283064365386963e-10;

/** negadoctor's per-pixel inversion (commit_params folded in), on the scanner's transmittance. */
export function negadoctor(p: Negadoctor, t: Vec3): Vec3 {
  const black = -p.exposure * (1 + p.black);
  const comp = 1 - p.softClip;
  return [0, 1, 2].map((c) => {
    // log_density = -log10(Dmin / max(T, THRESHOLD)): minus the density above the base.
    const logDensity = -Math.log10(p.dmin[c] / Math.max(t[c], THRESHOLD));
    const corrected = (p.wbHigh[c] / p.dmax) * logDensity + p.wbHigh[c] * p.offset * p.wbLow[c];
    const print = Math.max(-(p.exposure * 10 ** corrected + black), 0);
    const g = print ** p.gamma;
    return g > p.softClip ? p.softClip + (1 - Math.exp(-(g - p.softClip) / comp)) * comp : g;
  }) as Vec3;
}

/**
 * What the shader finishes a scan with, after lattice B (negadoctor and the matrix): a scanned
 * film carries it (FilmData.scan), and the scan's own data is one.
 */
export interface ScanFinish {
  negadoctor: Negadoctor;
  matrix: number[];
}

/**
 * Auto levels' correction of the balanced density per channel, d' = a·d + b (engine/scanauto.ts),
 * between the grey balance and the inversion, where a lab scanner levels the negative.
 */
export interface ScanLevels {
  a: Vec3;
  b: Vec3;
}

/** Auto levels off: the scan as fixed for the stock. */
export const LEVELS_OFF: ScanLevels = { a: [1, 1, 1], b: [0, 0, 0] };

/**
 * Lattice B of a scanned film: the scanner's raw transmittance to the balanced density above the
 * base, per channel (balanceTransmittance's density: the green density of the grey each channel
 * belongs to). Linear in density, so the lattice interpolates the quantity the shader finishes.
 */
export function scanDensity(scan: FilmScanData, t: Vec3): Vec3 {
  const dmin = scan.negadoctor.dmin, ramp = scan.greyRamp, k = ramp.length / 3;
  const d: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let v = Math.log10(dmin[c] / Math.max(t[c], THRESHOLD));
    if (c !== 1) {
      // balanceDensity: binary search for the ramp segment, extended past the ends.
      let lo = 1, hi = k - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (ramp[3 * mid + c] < v) lo = mid + 1; else hi = mid; }
      const x0 = ramp[3 * (lo - 1) + c], x1 = ramp[3 * lo + c], y0 = ramp[3 * (lo - 1) + 1], y1 = ramp[3 * lo + 1];
      v = x1 === x0 ? y1 : y0 + (y1 - y0) * (v - x0) / (x1 - x0);
    }
    d[c] = v;
  }
  return d;
}

/**
 * The scan from the balanced density, linear Rec.2020: Auto levels (a·d + b), Hypertone's `shift`
 * (engine/hypertone.ts, the same for every channel), negadoctor on the balanced transmittance
 * dmin·10^-d (whose log density is -d), then the matrix. Mirrors stages/filmcore.glsl scanFinish.
 */
export function scanFinish(f: ScanFinish, density: Vec3, levels: ScanLevels = LEVELS_OFF, shift = 0): Vec3 {
  const p = f.negadoctor, m = f.matrix;
  const black = -p.exposure * (1 + p.black), comp = 1 - p.softClip;
  const v: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const d = levels.a[c] * density[c] + levels.b[c] + shift;
    const corrected = (p.wbHigh[c] / p.dmax) * -d + p.wbHigh[c] * p.offset * p.wbLow[c];
    const print = Math.max(-(p.exposure * 10 ** corrected + black), 0);
    const g = print ** p.gamma;
    v[c] = g > p.softClip ? p.softClip + (1 - Math.exp(-(g - p.softClip) / comp)) * comp : g;
  }
  return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
}

/** The scan of one film density, linear Rec.2020. */
export const scanPixel = (scan: FilmScanData, cmy: Vec3, levels: ScanLevels = LEVELS_OFF): Vec3 =>
  scanFinish(scan, scanDensity(scan, scannerTransmittance(scan, cmy)), levels);

/**
 * stages/filmcore.glsl's scan uniforms. negadoctor's constants are folded with Auto levels: its
 * corrected density k1·(-(a·d + b)) + k0 is uScanOffset - uScanSlope·d, with k1 = wb_high / D max
 * and k0 = wb_high·offset·wb_low; uScanTone is its print exposure, black (-black in negadoctor's
 * terms), paper grade and gloss. The matrix goes in row-major, so the shader multiplies v * M.
 */
export function scanUniforms(f: ScanFinish, levels: ScanLevels = LEVELS_OFF) {
  const p = f.negadoctor;
  const k1 = p.wbHigh.map(w => w / p.dmax), k0 = p.wbHigh.map((w, c) => w * p.offset * p.wbLow[c]);
  return {
    uFilmScan: 1,
    uScanSlope: k1.map((k, c) => k * levels.a[c]),
    uScanOffset: k0.map((k, c) => k - k1[c] * levels.b[c]),
    uScanTone: [p.exposure, p.exposure * (1 + p.black), p.gamma, p.softClip],
    uScanMatrix: f.matrix,
  };
}

/** tools/spektrabake/main.c oetf: the sRGB curve, odd-symmetric. */
export function scanEncode(l: number): number {
  const a = Math.abs(l), e = a <= 0.0031308 ? 12.92 * a : 1.055 * a ** (1 / 2.4) - 0.055;
  return l < 0 ? -e : e;
}

/**
 * The Scan lattice: n^3 x RGB over lattice B's density domain, red fastest, holding the balanced
 * density (scanDensity) that stages/filmcore.glsl finishes. Same as scanDensity of the scanner's
 * read at each point; the transmittance factors per dye over the grid
 * (10^-(base + c·C + m·M + y·Y) = 10^-base · 10^-c·C · 10^-m·M · 10^-y·Y), so its exponentials are
 * taken once per grid line, not per point.
 */
export function scanLattice(scan: FilmScanData, domain: { lo: Vec3; hi: Vec3 }, n: number): Float32Array {
  const out = new Float32Array(n ** 3 * 3);
  // Wavelengths the densitometer sees and the film has data for; the others give no light.
  const wl: number[] = [];
  for (let l = 0; l < SCAN_WAVELENGTHS; l++) {
    const seen = scan.statusM[3 * l] + scan.statusM[3 * l + 1] + scan.statusM[3 * l + 2] > 0;
    if (seen && scan.base[l] !== null && [0, 1, 2].every((k) => scan.dye[3 * l + k] !== null)) wl.push(l);
  }
  const L = wl.length;
  const norm = [0, 1, 2].map((c) => { let s = 0; for (let l = 0; l < SCAN_WAVELENGTHS; l++) s += scan.statusM[3 * l + c]; return s; });
  // Per grid value and wavelength: 10^-(value·dye), for each dye; the base and the responsivities folded into red's.
  const factor = [0, 1, 2].map((k) => {
    const f = new Float64Array(n * L);
    for (let i = 0; i < n; i++) {
      const v = domain.lo[k] + (domain.hi[k] - domain.lo[k]) * i / (n - 1);
      for (let j = 0; j < L; j++) f[i * L + j] = 10 ** -(v * (scan.dye[3 * wl[j] + k] as number));
    }
    return f;
  });
  const base = Float64Array.from(wl, (l) => 10 ** -(scan.base[l] as number));
  const sm = [0, 1, 2].map((c) => Float64Array.from(wl, (l) => scan.statusM[3 * l + c] / norm[c]));
  const gm = new Float64Array(L), [fr, fg, fb] = factor;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) {
    for (let j = 0; j < L; j++) gm[j] = base[j] * fg[g * L + j] * fb[b * L + j];
    for (let r = 0; r < n; r++) {
      let t0 = 0, t1 = 0, t2 = 0;
      for (let j = 0; j < L; j++) {
        const light = gm[j] * fr[r * L + j];
        t0 += sm[0][j] * light; t1 += sm[1][j] * light; t2 += sm[2][j] * light;
      }
      out.set(scanDensity(scan, [t0, t1, t2]), 3 * ((b * n + g) * n + r));
    }
  }
  return out;
}
