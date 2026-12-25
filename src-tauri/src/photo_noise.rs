// Copyright (C) 2026 Jess Olmstead (the estimator, from greycard).
// Ported from greycard crates/greycard-core/src/develop/noise.rs at commit
// 7af05ea6128789472bb6541d2f38cb11a1bf8e6f, cut to its Bayer path; changes are listed below.
// SPDX-License-Identifier: GPL-3.0-or-later
//! The noise of one Bayer photo from any camera, for NoiseTamer.
//!
//! The model takes the photo's noise as input: variance `a·x + b` per Bayer site on the black-subtracted,
//! white-normalised mosaic (sites R, G row 0, G row 1, B, in that order). It comes from the photo itself,
//! checked against darktable's profile for the camera:
//!
//! 1. **The photo's own estimate** ([`estimate`]), both terms scaled by 1.05² (1.05× in sigma).
//! 2. **darktable's profile as a cap.** If the estimate's green variance at level 0.08 is above 1.5² times
//!    darktable's, the photo's texture has been read as noise: use darktable's instead, scaled by 1.2².
//! 3. **No estimate** (too few flat blocks, or no slope): darktable's, scaled by 1.2².
//! 4. **Neither:** refused; the caller says why.
//!
//! darktable's profile is converted to raw sites as green `a` × 20.6 and green `b` × 8.6 on all four sites:
//! darktable's red and blue carry its white balance and don't describe raw sites, and the factors were fitted
//! on one camera's measured noise and predict another's within 0.98–1.04 in mid-tones. Its rows are
//! interpolated linearly in ISO as darktable does ([`crate::noiseprofiles`]); outside the camera's rows the
//! nearest row is used rather than darktable's generic profile.
//!
//! On 78 real pairs of a noisy and a clean photo from 13 cameras, the estimate reads 0.93–1.21× the measured noise
//! (p5–p95) where darktable's reads 0.88–1.41×. A denoiser loses much more from reading the noise low than high, hence
//! the 1.05 and 1.2 margins.
//!
//! [`estimate`] is greycard's single-image estimator, by Jess Olmstead (GPL-3.0-or-later,
//! https://github.com/jessolmstead/greycard), cut to its Bayer path. The rule above, with darktable as a cap, is Emulsion's. Unchanged from greycard: 16 px
//! blocks, residual against the four same-colour neighbours two sites away, 32 level bins evenly in √level, the
//! quietest quarter of each bin with its bias corrected, texture bins over 3× the line dropped, and the shared shot
//! slope. Block rows run in parallel; the bins are merged in row order, so the result is the sequential build's.
//!
//! Changed from greycard: its line read a night sky's noise low.
//! - A bin whose level is under the line's sigma is dropped only when its noise is cut off at black
//!   ([`UNDER_BLACK`]), not always: on most cameras those are a dark photo's best-measured bins.
//! - Bins weigh by blocks over variance squared (each block's relative error), not over variance, which let
//!   bright textured bins outvote dark quiet ones.
//!
//! On 87 frames with measured noise, readings under 0.8× the truth near black fell from 45 to 14 of 348. A
//! frame with crushed blacks (shadows quieter than their noise) can read low; none turned up in 358 bodies.
//!
//! This replaces darktable's own denoise-profile use of its database (a deviation, recorded in NOTICE.md):
//! darktable's profiles read 0.88–1.41× the measured noise across cameras, and NoiseTamer needs better.

use rayon::prelude::*;

use crate::capture::RawMosaic;
use crate::noiseprofiles;

/// Variance terms per Bayer site (R, G row 0, G row 1, B), on the normalised mosaic.
pub type SiteNoise = ([f32; 4], [f32; 4]);

/// Where [`params`] took the noise from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Photo,
    DarktableCap,
    Darktable,
}

/// The photo estimate's margin, in sigma.
pub const PHOTO_MARGIN: f32 = 1.05;
/// darktable's margin, in sigma, when it is used.
pub const DARKTABLE_MARGIN: f32 = 1.2;
/// The photo estimate is replaced when its green variance at [`CAP_LEVEL`] is above this times darktable's.
pub const CAP_RATIO: f32 = 1.5 * 1.5;
pub const CAP_LEVEL: f32 = 0.08;
/// darktable green → raw site, fitted on one camera's measured noise.
pub const DT_A: f32 = 20.6;
pub const DT_B: f32 = 8.6;
/// The model refuses a read variance of zero; a floor this far under any camera's changes nothing.
const B_FLOOR: f32 = 1e-10;

/// darktable's profile for this camera at `iso`, converted to raw sites, or None without a row.
pub fn darktable(make: &str, model: &str, iso: f32) -> Option<SiteNoise> {
    let (a, b) = noiseprofiles::nearest_or_interpolated(make, model, iso)?;
    let ga = DT_A * a[1];
    let gb = (DT_B * b[1]).max(0.0);
    (ga.is_finite() && ga > 0.0 && gb.is_finite()).then_some(([ga; 4], [gb; 4]))
}

/// The rule (module notes): the photo's estimate, capped by darktable's; darktable's alone without an
/// estimate; None with neither.
pub fn rule(photo: Option<SiteNoise>, dt: Option<SiteNoise>) -> Option<(SiteNoise, Source)> {
    let scaled = |(a, b): SiteNoise, m: f32| {
        let k = m * m;
        (a.map(|v| v * k), b.map(|v| (v * k).max(B_FLOOR)))
    };
    let green = |(a, b): &SiteNoise| 0.5 * (a[1] + a[2]) * CAP_LEVEL + 0.5 * (b[1] + b[2]);
    match (photo, dt) {
        (Some(p), Some(d)) if green(&p) > CAP_RATIO * green(&d) => Some((scaled(d, DARKTABLE_MARGIN), Source::DarktableCap)),
        (Some(p), _) => Some((scaled(p, PHOTO_MARGIN), Source::Photo)),
        (None, Some(d)) => Some((scaled(d, DARKTABLE_MARGIN), Source::Darktable)),
        (None, None) => None,
    }
}

/// The noise NoiseTamer is told for a Bayer photo.
pub fn params(mosaic: &RawMosaic, make: &str, model: &str, iso: f32) -> Result<(SiteNoise, Source), String> {
    let photo = estimate(mosaic)?;
    let dt = (iso.is_finite() && iso > 0.0).then(|| darktable(make, model, iso)).flatten();
    rule(photo, dt).ok_or_else(|| {
        "NoiseTamer could not measure this photo's noise (too few flat areas), and darktable has no \
         noise profile for this camera. Choose RawNIND."
            .into()
    })
}

// ---- The estimator (greycard develop/noise.rs, Bayer path) ----

const BLOCK: usize = 16;
const BINS: usize = 32;
const MIN_BLOCKS_PER_BIN: usize = 8;
const MIN_SAMPLES: usize = 32;
const CLIP: f32 = 0.98;
const RESIDUAL_GAIN: f32 = 1.25;
const SHOT_FLOOR: f32 = 0.5;
const TEXTURE_BIN: f64 = 3.0;
const START_FLOOR: f64 = 16.0;
const QUIET_FLOOR: f32 = 16.0;
/// A bin darker than its own noise has over 16% of its samples under black unless the camera cuts them off there.
const UNDER_BLACK: f64 = 0.08;
/// The line's weights: blocks over variance to this power.
const POWER: i32 = 2;

/// One level bin: mean level, variance, blocks, and the share of its samples under black.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Point {
    level: f64,
    var: f64,
    blocks: f64,
    under: f64,
}

/// One block of one channel: mean level, variance, samples, and the share of them under black.
type Block = (f32, f32, usize, f32);

/// Per RGB channel: shot slope, read variance, blocks and level bins used.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Estimate {
    pub a: [f32; 3],
    pub b: [f32; 3],
    pub blocks: [usize; 3],
    pub bins: [usize; 3],
}

/// The photo's noise per Bayer site (R, G, G, B), or None when it can't be read. Err for a non-Bayer mosaic.
pub fn estimate(mosaic: &RawMosaic) -> Result<Option<SiteNoise>, String> {
    let rgb = estimate_rgb(mosaic)?;
    // A green channel with no bins, or no slope anywhere: nothing measured.
    if rgb.bins[1] == 0 || rgb.a.iter().any(|v| !v.is_finite() || *v <= 0.0) || rgb.b.iter().any(|v| !v.is_finite()) {
        return Ok(None);
    }
    let site = |v: [f32; 3]| [v[0], v[1], v[1], v[2]];
    Ok(Some((site(rgb.a), site(rgb.b))))
}

/// [`estimate`] per RGB channel.
pub fn estimate_rgb(mosaic: &RawMosaic) -> Result<Estimate, String> {
    let colors = bayer_colors(mosaic)?;
    let (w, h) = (mosaic.w, mosaic.h);
    let samples: Vec<f32> = (0..w * h)
        .map(|i| {
            let black = mosaic.black_at(i / w, i % w);
            (mosaic.data[i] as f32 - black) / (mosaic.white - black)
        })
        .collect();
    Ok(estimate_samples(&samples, w, h, colors))
}

/// The RGB index at each site of the 2×2 period, if the pattern is a Bayer one.
fn bayer_colors(m: &RawMosaic) -> Result<[[usize; 2]; 2], String> {
    // LibRaw may name the second green 3; it is a green.
    let colors: [[usize; 2]; 2] = std::array::from_fn(|y| std::array::from_fn(|x| match m.pattern[y][x] { 3 => 1, v => v as usize }));
    let [[c00, c01], [c10, c11]] = colors;
    let diagonal_greens = (c00 == 1 && c11 == 1 && c01 != c10 && c01 != 1 && c10 != 1)
        || (c01 == 1 && c10 == 1 && c00 != c11 && c00 != 1 && c11 != 1);
    let rgb = [c00, c01, c10, c11].iter().all(|&v| v <= 2);
    let range = (0..2).all(|y| (0..2).all(|x| m.white > m.black_cell[y][x]));
    if m.size != 2 || !diagonal_greens || !rgb || !range {
        return Err("NoiseTamer denoises Bayer RAWs only. Choose RawNIND.".into());
    }
    Ok(colors)
}

/// greycard's `estimate_noise` for a 2×2 Bayer mosaic of normalised levels.
pub fn estimate_samples(samples: &[f32], width: usize, height: usize, colors: [[usize; 2]; 2]) -> Estimate {
    if width < BLOCK + 4 || height < BLOCK + 4 {
        return Estimate::default();
    }
    let (fit, levels) = fit_bins_at(block_rows(samples, width, height, colors));
    share_shot_noise(fit, levels)
}

type Bins = [Vec<Vec<Block>>; 3];

fn block_rows(samples: &[f32], width: usize, height: usize, colors: [[usize; 2]; 2]) -> Vec<(Bins, [usize; 3])> {
    let at = |i: usize| samples[i];
    let residual = |i: usize, v: f32| {
        let neighbors = (at(i - 2) + at(i + 2) + at(i - 2 * width) + at(i + 2 * width)) * 0.25;
        let r = v - neighbors;
        r * r
    };
    let rows: Vec<usize> = (2..height - 2 - BLOCK + 1).step_by(BLOCK).collect();
    rows.par_iter()
        .map(|&by| {
            let mut bins: Bins = std::array::from_fn(|_| vec![Vec::new(); BINS]);
            let mut blocks = [0usize; 3];
            for bx in (2..width - 2 - BLOCK + 1).step_by(BLOCK) {
                let mut sum = [0.0f64; 3];
                let mut sq = [0.0f64; 3];
                let mut n = [0usize; 3];
                let mut under = [0usize; 3];
                let mut clipped = false;
                'block: for y in by..by + BLOCK {
                    for x in bx..bx + BLOCK {
                        let i = y * width + x;
                        let v = samples[i];
                        if v >= CLIP {
                            clipped = true;
                            break 'block;
                        }
                        let c = colors[y % 2][x % 2];
                        sum[c] += v as f64;
                        sq[c] += residual(i, v) as f64;
                        n[c] += 1;
                        under[c] += usize::from(v < 0.0);
                    }
                }
                if clipped {
                    continue;
                }
                for c in 0..3 {
                    if n[c] < MIN_SAMPLES {
                        continue;
                    }
                    let mean = (sum[c] / n[c] as f64) as f32;
                    let var = (sq[c] / n[c] as f64) as f32 / RESIDUAL_GAIN;
                    let bin = ((mean.max(0.0).sqrt() * BINS as f32) as usize).min(BINS - 1);
                    bins[c][bin].push((mean, var, n[c], under[c] as f32 / n[c] as f32));
                    blocks[c] += 1;
                }
            }
            (bins, blocks)
        })
        .collect()
}

fn fit_bins_at(rows: Vec<(Bins, [usize; 3])>) -> (Estimate, [f32; 3]) {
    let mut levels = [0f32; 3];
    let mut out = Estimate::default();
    let mut bins: Bins = std::array::from_fn(|_| vec![Vec::new(); BINS]);
    for (row_bins, row_blocks) in rows {
        for c in 0..3 {
            out.blocks[c] += row_blocks[c];
            for (bin, more) in bins[c].iter_mut().zip(row_bins[c].iter()) {
                bin.extend_from_slice(more);
            }
        }
    }
    for c in 0..3 {
        let mut points = Vec::new();
        for bin in bins[c].iter_mut() {
            if bin.len() < MIN_BLOCKS_PER_BIN {
                continue;
            }
            bin.sort_by(|a, b| a.1.total_cmp(&b.1));
            let quiet = &bin[..(bin.len() / 4).max(2)];
            let count = quiet.len() as f64;
            let mean = quiet.iter().map(|q| q.0 as f64).sum::<f64>() / count;
            let var = quiet.iter().map(|q| q.1 as f64).sum::<f64>() / count;
            let n = quiet.iter().map(|q| q.2).sum::<usize>() as f64 / count;
            let under = quiet.iter().map(|q| q.3 as f64).sum::<f64>() / count;
            // The quietest quarter of unbiased variance estimates with relative spread sqrt(2/n) averages
            // 1 - 1.271 sqrt(2/n) of the truth (the mean of a normal's lowest quartile).
            let bias = 1.0 - 1.271 * (2.0 / n).sqrt();
            points.push(Point { level: mean, var: var / bias.max(0.5), blocks: bin.len() as f64, under });
        }
        out.bins[c] = points.len();
        if points.is_empty() {
            continue;
        }
        let weight: f64 = points.iter().map(|p| p.blocks).sum();
        levels[c] = (points.iter().map(|p| p.level * p.blocks).sum::<f64>() / weight) as f32;
        let (a, b) = mosaic_line(&points);
        out.a[c] = a as f32;
        out.b[c] = b as f32;
    }
    (out, levels)
}

/// A channel with no slope, or under half the others' (block-weighted), takes that floor of the sound
/// channels' slope; its read noise gives back what the raise adds at its mean level, never below zero.
fn share_shot_noise(mut e: Estimate, levels: [f32; 3]) -> Estimate {
    let weight = |c: usize| e.blocks[c].max(1) as f64;
    let a = e.a;
    let others = |c: usize| {
        let (o1, o2) = ((c + 1) % 3, (c + 2) % 3);
        ((a[o1] as f64 * weight(o1) + a[o2] as f64 * weight(o2)) / (weight(o1) + weight(o2))) as f32
    };
    let weak: Vec<bool> = (0..3).map(|c| a[c] < SHOT_FLOOR * others(c)).collect();
    if !weak.contains(&true) || !weak.contains(&false) {
        return e;
    }
    let sound: Vec<usize> = (0..3).filter(|&c| !weak[c]).collect();
    let total: f64 = sound.iter().map(|&c| weight(c)).sum();
    let mean = |v: [f32; 3]| (sound.iter().map(|&c| v[c] as f64 * weight(c)).sum::<f64>() / total) as f32;
    let (shared_a, shared_b) = (mean(a), mean(e.b));
    for c in (0..3).filter(|&c| weak[c]) {
        if e.bins[c] == 0 {
            e.a[c] = shared_a;
            e.b[c] = shared_b;
            continue;
        }
        let raised = a[c].max(SHOT_FLOOR * shared_a);
        e.b[c] = (e.b[c] - (raised - a[c]) * levels[c]).max(0.0);
        e.a[c] = raised;
    }
    e
}

fn weighted_line(points: &[(f64, f64, f64)]) -> (f64, f64) {
    let (mut sw, mut swx, mut swy, mut swxx, mut swxy) = (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
    for &(x, y, w) in points {
        sw += w;
        swx += w * x;
        swy += w * y;
        swxx += w * x * x;
        swxy += w * x * y;
    }
    if sw <= 0.0 {
        return (0.0, 0.0);
    }
    let det = sw * swxx - swx * swx;
    let (mut a, mut b) = if points.len() >= 2 && det.abs() > 1e-18 {
        ((sw * swxy - swx * swy) / det, (swxx * swy - swx * swxy) / det)
    } else {
        (0.0, swy / sw)
    };
    if a < 0.0 {
        a = 0.0;
        b = swy / sw;
    }
    if b < 0.0 {
        b = 0.0;
        a = if swxx > 0.0 { swxy / swxx } else { 0.0 };
    }
    (a, b)
}

/// The line, then again without the bins whose level is under the line's sigma there and whose noise is cut
/// off at black (it reads quiet), a few times or until the bins kept stop changing.
fn mosaic_line(points: &[Point]) -> (f64, f64) {
    let line = |p: &[Point]| line_by(&p.iter().map(|q| (q.level, q.var, q.blocks)).collect::<Vec<_>>(), POWER);
    let (mut a, mut b) = line(points);
    let mut kept = points.to_vec();
    for _ in 0..3 {
        let clear: Vec<_> = points
            .iter()
            .copied()
            .filter(|p| p.level * p.level >= a * p.level + b || p.under >= UNDER_BLACK)
            .collect();
        if clear.len() < 2 || clear == kept {
            break;
        }
        (a, b) = line(&clear);
        kept = clear;
    }
    (a, b)
}

/// The line weighted by blocks over variance to `power`, refitted without texture bins (over
/// [`TEXTURE_BIN`] times the line) and crushed ones (under it by [`QUIET_FLOOR`]).
fn line_by(points: &[(f64, f64, f64)], power: i32) -> (f64, f64) {
    const TINY: f64 = 1e-30;
    let weigh = |mut p: Vec<(f64, f64, f64)>| {
        let mean = p.iter().map(|q| q.2).sum::<f64>() / p.len().max(1) as f64;
        if mean > 0.0 {
            for q in &mut p {
                q.2 /= mean;
            }
        }
        p
    };
    let mut ys: Vec<f64> = points.iter().map(|p| p.1).collect();
    ys.sort_by(f64::total_cmp);
    let low = (ys[ys.len() / 2] / START_FLOOR).max(TINY);
    let first = weigh(points.iter().map(|&(x, y, n)| (x, y, n / y.max(low).powi(power))).collect());
    let (mut a, mut b) = weighted_line(&first);
    let mut was: Vec<bool> = Vec::new();
    for _ in 0..4 {
        let at = |x: f64| (a * x + b).max(TINY);
        let keep: Vec<bool> = points
            .iter()
            .map(|&(x, y, _)| y <= TEXTURE_BIN * at(x) && y * f64::from(QUIET_FLOOR) >= at(x))
            .collect();
        if keep == was || !keep.contains(&true) {
            break;
        }
        let kept: Vec<_> = points
            .iter()
            .zip(&keep)
            .filter(|(_, k)| **k)
            .map(|(&(x, y, n), _)| (x, y, n / at(x).powi(power)))
            .collect();
        (a, b) = weighted_line(&weigh(kept));
        was = keep;
    }
    (a, b)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A deterministic Poisson-Gaussian RGGB mosaic: a smooth ramp scene with known (a, b).
    fn synthetic(w: usize, h: usize, a: f64, b: f64, seed: u64) -> Vec<f32> {
        let mut s = seed;
        let mut uniform = move || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            ((s >> 11) as f64 + 0.5) / (1u64 << 53) as f64
        };
        let mut gauss = move || {
            let (u, v) = (uniform(), uniform());
            (-2.0 * u.ln()).sqrt() * (std::f64::consts::TAU * v).cos()
        };
        (0..w * h)
            .map(|i| {
                let (y, x) = (i / w, i % w);
                let level = 0.01 + 0.6 * (x as f64 / w as f64) * (0.3 + 0.7 * y as f64 / h as f64);
                (level + gauss() * (a * level + b).sqrt()) as f32
            })
            .collect()
    }

    const RGGB: [[usize; 2]; 2] = [[0, 1], [1, 2]];
    // From an independent Python version of this estimator on the same samples.
    const EXPECTED_A: [f32; 3] = [0.00095887879, 0.00097021729, 0.00095094321];
    const EXPECTED_B: [f32; 3] = [2.2300607e-06, 2.3329839e-06, 2.3006043e-06];

    #[test]
    fn recovers_known_noise() {
        for (a, b) in [(1e-3, 1e-6), (2e-4, 2e-7), (3e-3, 1.2e-5)] {
            let s = synthetic(1024, 768, a, b, 0x9e3779b97f4a7c15);
            let e = estimate_samples(&s, 1024, 768, RGGB);
            for c in 0..3 {
                let at = |l: f64| e.a[c] as f64 * l + e.b[c] as f64;
                for level in [0.02, 0.08, 0.3] {
                    let ratio = at(level) / (a * level + b);
                    assert!((0.9..1.1).contains(&ratio), "a {a} b {b} c {c} level {level}: {ratio}");
                }
            }
        }
    }

    /// The samples can be written out as RGGB f32 with EMULSION_DUMP_NOISE_SAMPLES, to check another version.
    #[test]
    fn matches_an_independent_version() {
        let s = synthetic(640, 480, 1e-3, 2e-6, 11);
        if let Ok(path) = std::env::var("EMULSION_DUMP_NOISE_SAMPLES") {
            let bytes: Vec<u8> = s.iter().flat_map(|v| v.to_le_bytes()).collect();
            std::fs::write(path, bytes).unwrap();
        }
        let e = estimate_samples(&s, 640, 480, RGGB);
        for c in 0..3 {
            assert!((e.a[c] - EXPECTED_A[c]).abs() <= 1e-4 * EXPECTED_A[c].abs(), "a {c}: {} vs {}", e.a[c], EXPECTED_A[c]);
            assert!((e.b[c] - EXPECTED_B[c]).abs() <= 1e-4 * EXPECTED_B[c].abs().max(1e-12), "b {c}: {} vs {}", e.b[c], EXPECTED_B[c]);
        }
    }

    /// The green bins of a D7200 night photo at ISO 1600 (levels in counts over 15783): its dark bins hold most
    /// of the blocks, and the line used to read them low.
    fn night_bins(under: f64) -> Vec<Point> {
        const W: f64 = 15783.0;
        [(5.9, 10.5, 39308.0), (27.6, 17.0, 14704.0), (72.3, 25.1, 14917.0), (156.7, 34.6, 13050.0), (290.5, 49.8, 2842.0),
         (441.6, 62.4, 2160.0), (640.1, 77.7, 1640.0), (833.8, 93.8, 1191.0), (1097.3, 112.9, 841.0)]
            .iter()
            .map(|&(x, s, blocks): &(f64, f64, f64)| Point { level: x / W, var: (s / W).powi(2), blocks, under: if x < 10.0 { under } else { 0.0 } })
            .collect()
    }

    #[test]
    fn a_night_sky_is_read_at_its_own_noise() {
        let p = night_bins(0.33);
        let (a, b) = mosaic_line(&p);
        for q in &p[..3] {
            let ratio = ((a * q.level + b) / q.var).sqrt();
            assert!((0.95..1.1).contains(&ratio), "level {}: {ratio}", q.level);
        }
    }

    #[test]
    fn a_dark_bin_cut_off_at_black_is_dropped() {
        // The same bin with nothing under black: the camera cut its noise off, so it doesn't draw the line.
        let p = night_bins(0.0);
        assert_eq!(mosaic_line(&p), mosaic_line(&p[1..]));
        assert_ne!(mosaic_line(&p), mosaic_line(&night_bins(0.33)));
    }

    #[test]
    fn noise_clamped_at_black_reads_true_above_it() {
        // Mostly near black, as a night sky is, on a camera that stores nothing under black.
        let (w, h) = (768, 512);
        for (a, b) in [(1e-4, 1e-5), (4e-4, 4e-6)] {
            let noise = synthetic(w, h, 0.0, 1.0, 3);
            let s: Vec<f32> = (0..w * h)
                .map(|i| {
                    let (y, x) = (i / w, i % w);
                    let ramp = 0.01 + 0.6 * (x as f64 / w as f64) * (0.3 + 0.7 * y as f64 / h as f64);
                    let level = 0.0005 + 0.0155 * (x as f64 / w as f64).powi(2);
                    (level + (noise[i] as f64 - ramp) * (a * level + b).sqrt()).max(0.0) as f32
                })
                .collect();
            let e = estimate_samples(&s, w, h, RGGB);
            for c in 0..3 {
                for level in [0.004, 0.008, 0.012] {
                    let ratio = ((e.a[c] as f64 * level + e.b[c] as f64) / (a * level + b)).sqrt();
                    assert!((0.88..1.1).contains(&ratio), "a {a} b {b} c {c} level {level}: {ratio}");
                }
            }
        }
    }

    #[test]
    fn small_or_flat_frames_give_no_estimate() {
        assert_eq!(estimate_samples(&[0.1; 100], 10, 10, RGGB), Estimate::default());
        let flat = vec![0.2f32; 256 * 256];
        let e = estimate_samples(&flat, 256, 256, RGGB);
        assert!(e.a.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn rule_uses_the_photo_with_a_margin() {
        let photo = ([1e-3; 4], [1e-6; 4]);
        let dt = ([1e-3; 4], [1e-6; 4]);
        let ((a, b), src) = rule(Some(photo), Some(dt)).unwrap();
        assert_eq!(src, Source::Photo);
        assert!((a[1] / 1e-3 - 1.1025).abs() < 1e-5 && (b[1] / 1e-6 - 1.1025).abs() < 1e-5);
        // No darktable row: the photo alone.
        assert_eq!(rule(Some(photo), None).unwrap().1, Source::Photo);
    }

    #[test]
    fn rule_caps_a_textured_reading_at_darktable() {
        let dt = ([1e-3; 4], [1e-6; 4]);
        // Green variance at 0.08 is 8.1e-5 for darktable; 2.25x is 1.8225e-4.
        let just_under = ([2.2e-3; 4], [1e-6; 4]);
        let over = ([2.4e-3; 4], [1e-6; 4]);
        assert_eq!(rule(Some(just_under), Some(dt)).unwrap().1, Source::Photo);
        let ((a, _), src) = rule(Some(over), Some(dt)).unwrap();
        assert_eq!(src, Source::DarktableCap);
        assert!((a[0] / 1e-3 - 1.44).abs() < 1e-5);
    }

    #[test]
    fn rule_falls_back_to_darktable_then_refuses() {
        let dt = ([1e-3; 4], [0.0; 4]);
        let ((a, b), src) = rule(None, Some(dt)).unwrap();
        assert_eq!(src, Source::Darktable);
        assert!((a[2] / 1e-3 - 1.44).abs() < 1e-5);
        assert!(b.iter().all(|v| *v > 0.0), "read variance floored above zero for the model");
        assert!(rule(None, None).is_none());
    }

    #[test]
    fn darktable_converts_green_to_raw_sites() {
        // The X-T30 II has rows (an X-Trans body, but its darktable rows are what is tested here).
        let (a, b) = darktable("Fujifilm", "X-T30 II", 1600.0).unwrap();
        let p = noiseprofiles::for_camera("Fujifilm", "X-T30 II", 1600.0);
        assert!((a[0] - DT_A * p.a[1]).abs() <= 1e-6 * a[0]);
        assert!((b[3] - (DT_B * p.b[1]).max(0.0)).abs() <= 1e-6 * b[3].max(1e-12));
        // Outside the rows: the nearest row, not darktable's generic profile.
        assert!(darktable("Fujifilm", "X-T30 II", 100.0).is_some());
        assert!(darktable("Nobody", "Nothing", 1600.0).is_none());
    }
}

#[cfg(test)]
mod real_photos {
    /// `EMULSION_NOISE_FILES="a.ARW,b.CR2" cargo test --lib photo_noise::real_photos -- --ignored --nocapture`
    /// prints each photo's estimate and the rule's choice.
    #[test]
    #[ignore]
    fn print_real_photo_noise() {
        let files = std::env::var("EMULSION_NOISE_FILES").unwrap_or_default();
        for f in files.split(',').filter(|f| !f.is_empty()) {
            let path = std::path::Path::new(f);
            let mosaic = crate::capture::raw_mosaic(path).unwrap();
            let (make, model, exposure) = crate::raw::camera_info(path).unwrap();
            let (make, model, iso) = (make.as_str(), model.as_str(), exposure.iso.unwrap_or(0.0) as f32);
            let camera = format!("{make} | {model}");
            let t = std::time::Instant::now();
            let photo = super::estimate(&mosaic);
            let ms = t.elapsed().as_millis();
            let dt = super::darktable(make, model, iso);
            let chosen = super::params(&mosaic, make, model, iso);
            println!("{f}\t{camera}\tISO {iso}\t{}x{} white {} black {:?} pattern {:?}\t{ms} ms\tphoto {photo:?}\tdt {dt:?}\tchosen {chosen:?}", mosaic.w, mosaic.h, mosaic.white, mosaic.black, &mosaic.pattern[..2].iter().map(|r| [r[0], r[1]]).collect::<Vec<_>>());
        }
    }
}
