// Copyright (C) 2011-2026 darktable developers.
// Ported from darktable src/iop/hotpixels.c (_process_bayer, _process_xtrans, commit_params) at
// 20891f6c6fa7be995e5bf9dff9d1ee5062051773. Translated from C to Rust; it runs on LibRaw's unpacked
// mosaic, normalised as darktable's rawprepare and temperature modules leave it.
// SPDX-License-Identifier: GPL-3.0-or-later
//! Hot pixel repair on the raw mosaic, before demosaicing and before the Bayer denoiser.
//!
//! darktable's rule: a site brighter than `THRESHOLD` (of white, after white balance) whose four
//! nearest same-colour neighbours are all below `value · STRENGTH / 2` takes the brightest of them.
//! The neighbours are read from the unrepaired mosaic, so one repair never feeds another.

use rayon::prelude::*;
use std::ffi::c_int;

/// darktable's defaults (the plan's agreed values, 2026-11-04): threshold 0.05, strength 0.25,
/// four neighbours ("detect by 3 neighbors" off).
pub const THRESHOLD: f32 = 0.05;
pub const STRENGTH: f32 = 0.25;
const MIN_NEIGHBOURS: usize = 4;

/// The colour pattern and levels of a mosaic, as `raw_shim.cpp` reads them from LibRaw.
pub struct Layout {
    /// 2 for Bayer, 6 for X-Trans.
    pub size: usize,
    /// Colour of each cell (0 red, 1 green, 2 blue) from the visible area's top left.
    pub pattern: [[u8; 6]; 6],
    pub black_cell: [[f32; 6]; 6],
    pub white: f32,
    /// As-shot white balance on red, green, blue, green = 1.
    pub mul: [f32; 3],
}

/// The four nearest same-colour sites of each pattern cell, as (column, row) offsets: two sites away
/// along the row and column for Bayer; darktable's radial search for X-Trans.
fn neighbours(l: &Layout) -> [[[(isize, isize); 4]; 6]; 6] {
    let mut out = [[[(0, 0); 4]; 6]; 6];
    if l.size == 2 {
        for row in out.iter_mut() {
            for cell in row.iter_mut() {
                *cell = [(-2, 0), (0, -2), (2, 0), (0, 2)];
            }
        }
        return out;
    }
    const SEARCH: [(isize, isize); 20] = [
        (-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1), (-2, 0), (2, 0),
        (0, -2), (0, 2), (-2, -1), (-2, 1), (2, -1), (2, 1), (-1, -2), (1, -2), (-1, 2), (1, 2),
    ];
    let n = l.size as isize;
    let colour = |row: isize, col: isize| l.pattern[row.rem_euclid(n) as usize][col.rem_euclid(n) as usize];
    for (j, row) in out.iter_mut().enumerate().take(l.size) {
        for (i, cell) in row.iter_mut().enumerate().take(l.size) {
            let c = colour(j as isize, i as isize);
            let mut found = 0;
            for &(x, y) in SEARCH.iter() {
                if found < 4 && colour(j as isize + y, i as isize + x) == c {
                    cell[found] = (x, y);
                    found += 1;
                }
            }
        }
    }
    out
}

/// Repair hot pixels in place in a `w` × `h` mosaic whose rows are `stride` values apart. Returns
/// how many were repaired. The two-pixel border is left, as darktable leaves it.
pub fn repair(data: &mut [u16], w: usize, h: usize, stride: usize, l: &Layout) -> usize {
    if w < 5 || h < 5 || !(l.size == 2 || l.size == 6) || stride < w || data.len() < (h - 1) * stride + w {
        return 0;
    }
    let size = l.size;
    // Raw value to darktable's normalised, white-balanced value, and back, per pattern cell.
    let gain: [[f32; 6]; 6] = std::array::from_fn(|i| std::array::from_fn(|j| {
        let range = l.white - l.black_cell[i][j];
        if range > 0.0 { l.mul[l.pattern[i][j].min(2) as usize] / range } else { 0.0 }
    }));
    let offsets = neighbours(l);
    let multiplier = STRENGTH / 2.0;
    let src: &[u16] = data;
    let value = |row: usize, col: usize| {
        let (i, j) = (row % size, col % size);
        (src[row * stride + col] as f32 - l.black_cell[i][j]) * gain[i][j]
    };
    let fixes: Vec<(usize, u16)> = (2..h - 2)
        .into_par_iter()
        .flat_map_iter(|row| {
            (2..w - 2).filter_map(move |col| {
                let v = value(row, col);
                if v <= THRESHOLD {
                    return None;
                }
                let mid = v * multiplier;
                let mut count = 0;
                let mut max = 0f32;
                for &(x, y) in &offsets[row % size][col % size] {
                    let other = value((row as isize + y) as usize, (col as isize + x) as usize);
                    if mid > other {
                        count += 1;
                        max = max.max(other);
                    }
                }
                if count < MIN_NEIGHBOURS {
                    return None;
                }
                let (i, j) = (row % size, col % size);
                let raw = if gain[i][j] > 0.0 { max / gain[i][j] + l.black_cell[i][j] } else { 0.0 };
                Some((row * stride + col, raw.round().clamp(0.0, u16::MAX as f32) as u16))
            })
        })
        .collect();
    for &(at, v) in &fixes {
        data[at] = v;
    }
    fixes.len()
}

/// Called by the shim after LibRaw's unpack, on the visible area of `raw_image`.
///
/// # Safety
/// `data` holds `h` rows of `stride` values with at least `w` in each; `pattern` and `black_cell` are
/// 6 × 6 and `mul` holds 3 values.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn emu_hot_pixels(
    data: *mut u16,
    w: c_int,
    h: c_int,
    stride: usize,
    size: c_int,
    pattern: *const [u8; 6],
    black_cell: *const [f32; 6],
    white: f32,
    mul: *const f32,
) -> c_int {
    if data.is_null() || pattern.is_null() || black_cell.is_null() || mul.is_null() || w < 5 || h < 5 {
        return 0;
    }
    let (w, h) = (w as usize, h as usize);
    let mut pat = [[0u8; 6]; 6];
    let mut black = [[0f32; 6]; 6];
    for k in 0..6 {
        pat[k] = unsafe { *pattern.add(k) };
        black[k] = unsafe { *black_cell.add(k) };
    }
    let mul = unsafe { [*mul, *mul.add(1), *mul.add(2)] };
    let layout = Layout { size: size as usize, pattern: pat, black_cell: black, white, mul };
    let slice = unsafe { std::slice::from_raw_parts_mut(data, (h - 1) * stride + w) };
    let n = repair(slice, w, h, stride, &layout);
    eprintln!("[hotpixels] repaired {n} sites of {w}×{h}");
    n as c_int
}

#[cfg(test)]
mod tests {
    use super::*;

    const RGGB: [[u8; 6]; 6] = {
        let mut p = [[0u8; 6]; 6];
        let mut i = 0;
        while i < 6 {
            let mut j = 0;
            while j < 6 {
                p[i][j] = match (i % 2, j % 2) { (0, 0) => 0, (1, 1) => 2, _ => 1 };
                j += 1;
            }
            i += 1;
        }
        p
    };

    /// Fujifilm's X-Trans layout as LibRaw reports it for an X-T3 (0 red, 1 green, 2 blue).
    const XTRANS: [[u8; 6]; 6] = [
        [1, 1, 0, 1, 1, 2],
        [1, 1, 2, 1, 1, 0],
        [2, 0, 1, 0, 2, 1],
        [1, 1, 2, 1, 1, 0],
        [1, 1, 0, 1, 1, 2],
        [0, 2, 1, 2, 0, 1],
    ];

    fn layout(size: usize, pattern: [[u8; 6]; 6]) -> Layout {
        Layout { size, pattern, black_cell: [[256.0; 6]; 6], white: 4095.0, mul: [2.0, 1.0, 1.5] }
    }

    /// A flat grey at a tenth of white, with a little texture so no two sites are equal.
    fn flat(w: usize, h: usize) -> Vec<u16> {
        (0..w * h).map(|k| 640 + (k * 7 % 13) as u16).collect()
    }

    #[test]
    fn repairs_an_isolated_hot_site_with_its_brightest_neighbour() {
        let (w, h) = (16, 12);
        let mut data = flat(w, h);
        let at = 6 * w + 7; // a green site
        data[at] = 4000;
        let before = data.clone();
        assert_eq!(repair(&mut data, w, h, w, &layout(2, RGGB)), 1);
        let brightest = [at - 2, at + 2, at - 2 * w, at + 2 * w].map(|k| before[k]).into_iter().max().unwrap();
        assert_eq!(data[at], brightest);
        for k in (0..w * h).filter(|&k| k != at) {
            assert_eq!(data[k], before[k], "site {k} changed");
        }
    }

    #[test]
    fn leaves_an_ordinary_photo_alone() {
        let (w, h) = (24, 24);
        // A bright, sharp edge: a step from dark to near white, every colour.
        let mut data: Vec<u16> = (0..w * h).map(|k| if k % w < 12 { 300 } else { 3900 }).collect();
        // And a bright highlight four sites across: every site in it has bright same-colour neighbours.
        // (A spot only one or two sites wide is a hot pixel to darktable's rule, a tiny star included.)
        for r in 10..14 {
            for c in 4..8 {
                data[r * w + c] = 3800;
            }
        }
        let before = data.clone();
        assert_eq!(repair(&mut data, w, h, w, &layout(2, RGGB)), 0);
        assert_eq!(data, before);
    }

    #[test]
    fn skips_dim_sites_below_the_threshold() {
        let (w, h) = (12, 12);
        let mut data = vec![256u16; w * h]; // black
        // Far brighter than its neighbours, but under 5% of white once white balanced (green, gain 1).
        data[6 * w + 5] = 256 + 150;
        assert_eq!(repair(&mut data, w, h, w, &layout(2, RGGB)), 0);
        // Just over it.
        data[6 * w + 5] = 256 + 200;
        assert_eq!(repair(&mut data, w, h, w, &layout(2, RGGB)), 1);
    }

    #[test]
    fn white_balance_counts_towards_the_threshold() {
        let (w, h) = (12, 12);
        let mut data = vec![256u16; w * h];
        // A red site at 3% of white: 6% after the red gain of 2, so it is repaired; a green one is not.
        let lift = (0.03 * (4095.0 - 256.0)) as u16;
        data[6 * w + 6] = 256 + lift; // red (even row, even column)
        data[6 * w + 9] = 256 + lift; // green
        assert_eq!(repair(&mut data, w, h, w, &layout(2, RGGB)), 1);
        assert_eq!(data[6 * w + 6], 256);
        assert_eq!(data[6 * w + 9], 256 + lift);
    }

    #[test]
    fn honours_the_row_stride_and_the_border() {
        let (w, h, stride) = (10, 10, 14);
        let mut data = vec![500u16; stride * h];
        data[5 * stride + 5] = 4000;
        data[1 * stride + 5] = 4000; // inside the two-pixel border: left as darktable leaves it
        data[5 * stride + 12] = 4000; // past the row's width: not part of the image
        assert_eq!(repair(&mut data, w, h, stride, &layout(2, RGGB)), 1);
        assert_eq!(data[5 * stride + 5], 500);
        assert_eq!(data[1 * stride + 5], 4000);
        assert_eq!(data[5 * stride + 12], 4000);
    }

    #[test]
    fn two_adjacent_hot_sites_of_one_colour_are_left_without_permissive() {
        // darktable's default needs all four neighbours dark; a pair shares one.
        let (w, h) = (16, 16);
        let mut data = flat(w, h);
        data[8 * w + 6] = 4000;
        data[8 * w + 8] = 4000;
        assert_eq!(repair(&mut data, w, h, w, &layout(2, RGGB)), 0);
    }

    #[test]
    fn xtrans_neighbours_are_the_nearest_of_the_same_colour() {
        let l = layout(6, XTRANS);
        let n = neighbours(&l);
        for (j, row) in n.iter().enumerate() {
            for (i, cell) in row.iter().enumerate() {
                let c = XTRANS[j][i];
                for &(x, y) in cell {
                    assert_ne!((x, y), (0, 0), "cell {j},{i} found fewer than four");
                    assert!(x.abs() <= 2 && y.abs() <= 2);
                    assert_eq!(XTRANS[(j as isize + y).rem_euclid(6) as usize][(i as isize + x).rem_euclid(6) as usize], c);
                }
            }
        }
        // The top-left green: its nearest greens are right and below (left and above wrap to blue and red).
        assert_eq!(&n[0][0][..2], &[(1, 0), (0, 1)]);
    }

    #[test]
    fn repairs_on_xtrans() {
        let (w, h) = (18, 18);
        let mut data = flat(w, h);
        let (r, c) = (8, 8); // XTRANS[2][2]: green
        data[r * w + c] = 4000;
        let before = data.clone();
        assert_eq!(repair(&mut data, w, h, w, &layout(6, XTRANS)), 1);
        let brightest = neighbours(&layout(6, XTRANS))[r % 6][c % 6]
            .map(|(x, y)| before[(r as isize + y) as usize * w + (c as isize + x) as usize])
            .into_iter()
            .max()
            .unwrap();
        assert_eq!(data[r * w + c], brightest);
    }

    /// On a real RAW: `EMULSION_HOT_RAW=photo.orf cargo test --lib hotpixels::tests::real_raw -- --ignored --nocapture`.
    /// Reports what was repaired and checks that nothing else changed.
    #[test]
    #[ignore]
    fn real_raw() {
        let path = std::path::PathBuf::from(std::env::var("EMULSION_HOT_RAW").unwrap());
        let plain = crate::capture::raw_mosaic_hot(&path, false).unwrap();
        let start = std::time::Instant::now();
        let fixed = crate::capture::raw_mosaic_hot(&path, true).unwrap();
        let changed: Vec<usize> = (0..plain.data.len()).filter(|&k| plain.data[k] != fixed.data[k]).collect();
        eprintln!("{}: {} sites changed of {}×{} (decode and repair {:.2?})", path.display(), changed.len(), plain.w, plain.h, start.elapsed());
        for &k in changed.iter().take(20) {
            eprintln!("  row {} col {}: {} -> {}", k / plain.w, k % plain.w, plain.data[k], fixed.data[k]);
        }
        assert!(changed.len() < plain.data.len() / 1000, "repaired more than 0.1% of the sensor");
    }
}
