// SPDX-License-Identifier: GPL-3.0-or-later
//! Runs NoiseTamer, a separate program that denoises a Bayer mosaic. Emulsion writes the mosaic to a file with its size,
//! first red site, camera, ISO and noise (`photo_noise`), and reads the clean one back. The program ends when its output
//! has no reader, so it doesn't outlive Emulsion.
use crate::{ai_models::{Archive, Package}, capture::RawMosaic, photo_noise::SiteNoise};
use std::{
    io::{BufRead, BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
};

/// The program's file name, and its model's, inside its folder.
pub const PROGRAM: &str = if cfg!(windows) { "noisetamer.exe" } else { "noisetamer" };
pub const MODEL: &str = "noisetamer-v1.onnx";

/// The program and the model it pins, for the identity of cached results.
pub const VERSION: &str = "noisetamer-1.0.0-88e824fdafde1dad54a3cd96b7a4e1e341568322c8817596f30693bad125f7e3";

/// The download: the program and its model, with their licence and notices. Its source isn't part of Emulsion.
pub(crate) const PACKAGE: Package = Package {
    id: "noisetamer-1.0.0",
    url: "https://github.com/mowerol/emulsion-assets/releases/download/noisetamer-1.0.0/noisetamer-1.0.0-macos-arm64.tar.gz",
    fallback_url: None,
    sha256: "7cb031f90def09c4b36aa4e2c1cd37c153e9aadaf18729546e6a189496f0a7d5",
    bytes: 109_370_784,
    archive: Archive::Tgz,
    check: MODEL,
    license: None,
};

/// Set once, when Emulsion quits.
static STOP: AtomicBool = AtomicBool::new(false);

/// Ends a run in progress at its next tile, and refuses new ones.
pub fn stop() {
    STOP.store(true, Ordering::Relaxed);
}

/// The camera as LibRaw names it, and the photo's ISO (0 when it isn't recorded).
pub struct Shot {
    pub make: String,
    pub model: String,
    pub iso: f64,
}

#[derive(Clone)]
pub struct NoiseTamer {
    /// The folder with the program and its model.
    pub folder: PathBuf,
    pub runtime: PathBuf,
    pub cache: PathBuf,
    pub cpu: bool,
}

/// The first red site's row and column.
fn red_site(mosaic: &RawMosaic) -> Option<[usize; 2]> {
    (0..4).map(|i| [i / 2, i % 2]).find(|[y, x]| mosaic.pattern[*y][*x] == 0)
}

impl NoiseTamer {
    /// The clean mosaic in raw counts, fractions kept: near black a photo spans only a few counts, and rounding to whole
    /// ones there turned smooth shadows into purple and olive patches. `noise` is the photo's, or why it has none.
    pub fn process(&self, mosaic: &RawMosaic, shot: &Shot, noise: Result<SiteNoise, String>, mut progress: impl FnMut(usize, usize)) -> Result<Vec<f32>, String> {
        if mosaic.size != 2 {
            return Err("NoiseTamer denoises Bayer RAWs only. Choose RawNIND.".into());
        }
        if !(mosaic.white > 0.0) {
            return Err("The RAW has no usable white level".into());
        }
        if STOP.load(Ordering::Relaxed) {
            return Err("Emulsion is closing".into());
        }
        let red = red_site(mosaic).ok_or("Could not find the red site of this Bayer pattern")?;
        std::fs::create_dir_all(&self.cache).map_err(|e| e.to_string())?;
        let id = format!("{}-{:x}", std::process::id(), rand_id());
        let (input, output) = (Temporary(self.cache.join(format!("{id}.in"))), Temporary(self.cache.join(format!("{id}.out"))));
        write(&input.0, mosaic, red, shot, noise.as_ref().ok()).map_err(|e| format!("Couldn't hand the photo to NoiseTamer: {e}"))?;

        let mut command = Command::new(self.folder.join(PROGRAM));
        if self.cpu {
            command.arg("--cpu");
        }
        let mut child = command
            .arg("--runtime").arg(&self.runtime)
            .arg("--model").arg(self.folder.join(MODEL))
            .arg("--cache").arg(&self.cache)
            .arg(&input.0).arg(&output.0)
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("NoiseTamer couldn't start: {e}"))?;
        // Read aside, or a program with much to say would wait on a full pipe.
        let mut errors = child.stderr.take().expect("piped");
        let errors = std::thread::spawn(move || {
            let mut text = Vec::new();
            let _ = errors.read_to_end(&mut text);
            String::from_utf8_lossy(&text).trim().to_string()
        });
        for line in BufReader::new(child.stdout.take().expect("piped")).lines().map_while(Result::ok) {
            if STOP.load(Ordering::Relaxed) {
                let _ = child.kill();
                break;
            }
            if let Some((done, total)) = line.split_once(' ') {
                if let (Ok(done), Ok(total)) = (done.parse(), total.parse()) {
                    progress(done, total);
                }
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let why = errors.join().unwrap_or_default();
        if !status.success() {
            return Err(match (status.code(), noise) {
                (Some(2), Err(reason)) => reason,
                // ONNX Runtime can log a lot before the reason, which comes last.
                _ => format!("NoiseTamer stopped: {}", why.lines().last().unwrap_or("no reason given")),
            });
        }
        read(&output.0, mosaic, red).map_err(|e| format!("NoiseTamer's result couldn't be read: {e}"))
    }
}

fn rand_id() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |t| t.as_nanos())
}

/// Removed when done with, whatever happened.
struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// A site's black, with its cell's own (second green and cblack pattern included, as LibRaw subtracts it), and its range.
fn levels(mosaic: &RawMosaic, row: usize, col: usize) -> (f32, f32) {
    let black = mosaic.black_at(row, col);
    let range = mosaic.white - black;
    (black, if range > 0.0 { range } else { 1.0 })
}

fn write(path: &Path, mosaic: &RawMosaic, red: [usize; 2], shot: &Shot, noise: Option<&SiteNoise>) -> std::io::Result<()> {
    let mut file = BufWriter::with_capacity(1 << 20, std::fs::File::create(path)?);
    let header = serde_json::json!({
        "version": 1, "width": mosaic.w, "height": mosaic.h, "red": red,
        "make": shot.make, "model": shot.model, "iso": if shot.iso.is_finite() { shot.iso } else { 0.0 },
        "noise": noise.map(|(a, b)| serde_json::json!({ "a": a, "b": b })),
    });
    writeln!(file, "{header}")?;
    for (i, value) in mosaic.data.iter().enumerate() {
        let (black, range) = levels(mosaic, i / mosaic.w, i % mosaic.w);
        file.write_all(&((*value as f32 - black) / range).to_le_bytes())?;
    }
    file.flush()
}

fn read(path: &Path, mosaic: &RawMosaic, red: [usize; 2]) -> Result<Vec<f32>, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() != mosaic.data.len() * 4 {
        return Err("it is another size".into());
    }
    // Whole 2x2 blocks from the first red site are denoised; an odd row or column outside them keeps the sensor's values.
    let inside = |at: usize, first: usize, len: usize| at >= first && at < first + (len - first) / 2 * 2;
    bytes
        .chunks_exact(4)
        .enumerate()
        .map(|(i, b)| {
            let (row, col) = (i / mosaic.w, i % mosaic.w);
            if !(inside(row, red[0], mosaic.h) && inside(col, red[1], mosaic.w)) {
                return Ok(mosaic.data[i] as f32);
            }
            let (black, range) = levels(mosaic, row, col);
            let value = f32::from_le_bytes([b[0], b[1], b[2], b[3]]) * range + black;
            if value.is_finite() { Ok(value.clamp(0.0, mosaic.white)) } else { Err("it has values that are not numbers".into()) }
        })
        .collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// GRBG with a second green of its own black, and an odd size, so red starts at column 1.
    fn mosaic() -> RawMosaic {
        let (w, h) = (7, 5);
        let mut pattern = [[1u8; 6]; 6];
        let mut black_cell = [[254.0; 6]; 6];
        for y in 0..6 {
            for x in 0..6 {
                pattern[y][x] = [[1, 0], [2, 1]][y % 2][x % 2];
                if (y % 2, x % 2) == (1, 1) { black_cell[y][x] = 255.0; }
            }
        }
        let data = (0..w * h).map(|i| 200 + (i * 331 % 3800) as u16).collect();
        RawMosaic { w, h, flip: 0, size: 2, pattern, black: [254.0; 3], white: 4095.0, data, pre_mul: [1.0; 3], black_cell }
    }

    fn shot() -> Shot {
        Shot { make: "Maker".into(), model: "One".into(), iso: 800.0 }
    }

    /// A stand-in for the program: a shell script given the input as $8 and the output as $9 (with --cpu first).
    fn stand_in(dir: &Path, script: &str) -> NoiseTamer {
        let program = dir.join(PROGRAM);
        std::fs::write(&program, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        NoiseTamer { folder: dir.into(), runtime: dir.join("runtime"), cache: dir.join("cache"), cpu: true }
    }

    const NOISE: SiteNoise = ([1e-3; 4], [1e-6; 4]);

    #[test]
    fn a_program_that_changes_nothing_gives_the_mosaic_back() {
        let dir = tempfile::tempdir().unwrap();
        let tamer = stand_in(dir.path(), "head -n 1 \"$8\" > \"$3.header\"; echo 1 2; echo 2 2; tail -n +2 \"$8\" > \"$9\"");
        let m = mosaic();
        let mut seen = vec![];
        let got = tamer.process(&m, &shot(), Ok(NOISE), |done, total| seen.push((done, total))).unwrap();
        assert_eq!(seen, [(1, 2), (2, 2)]);
        assert!(got.iter().zip(&m.data).all(|(a, b)| (a - *b as f32).abs() < 1e-2));
        // Column 0 and row 4 are outside the whole blocks: exactly the sensor's.
        assert!((0..m.h).all(|y| got[y * m.w] == m.data[y * m.w] as f32));
        assert!((0..m.w).all(|x| got[4 * m.w + x] == m.data[4 * m.w + x] as f32));
        let header: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.path().join("runtime.header")).unwrap()).unwrap();
        assert_eq!((header["width"].as_u64(), header["height"].as_u64(), header["red"].to_string()), (Some(7), Some(5), "[0,1]".into()));
        assert_eq!((header["model"].as_str(), header["iso"].as_f64()), (Some("One"), Some(800.0)));
        assert_eq!(std::fs::read_dir(dir.path().join("cache")).unwrap().count(), 0, "the handed-over files are gone");
    }

    #[test]
    fn failures_are_explained_and_leave_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let run = |script: &str, noise| stand_in(dir.path(), script).process(&mosaic(), &shot(), noise, |_, _| {}).unwrap_err();
        assert_eq!(run("echo log >&2; echo 'The model file is damaged' >&2; exit 1", Ok(NOISE)), "NoiseTamer stopped: The model file is damaged");
        assert_eq!(run("exit 2", Err("No flat areas".into())), "No flat areas");
        assert!(run("head -c 12 \"$8\" > \"$9\"", Ok(NOISE)).contains("another size"));
        assert!(run("true", Ok(NOISE)).contains("couldn't be read"));
        assert_eq!(std::fs::read_dir(dir.path().join("cache")).unwrap().count(), 0);
        let absent = NoiseTamer { folder: dir.path().join("none"), ..stand_in(dir.path(), "") };
        assert!(absent.process(&mosaic(), &shot(), Ok(NOISE), |_, _| {}).unwrap_err().contains("couldn't start"));
        let xtrans = RawMosaic { size: 6, ..mosaic() };
        assert!(stand_in(dir.path(), "").process(&xtrans, &shot(), Ok(NOISE), |_, _| {}).unwrap_err().contains("Bayer"));
    }

    #[test]
    #[ignore = "set EMULSION_TAMER_PACKAGE to the release archive"]
    fn the_release_package_installs_as_pinned() {
        let root = tempfile::tempdir().unwrap();
        let url = Box::leak(format!("file://{}", std::env::var("EMULSION_TAMER_PACKAGE").unwrap()).into_boxed_str());
        crate::ai_models::install(root.path(), &Package { url, ..PACKAGE }, |_| {}).unwrap();
        let dir = root.path().join(PACKAGE.id);
        for file in [PROGRAM, MODEL, "LICENSE.txt", "NOTICES.txt"] {
            assert!(dir.join(file).is_file(), "{file}");
        }
        // Without its arguments it explains itself and stops, so it can run.
        let out = Command::new(dir.join(PROGRAM)).output().unwrap();
        assert!(!out.status.success() && !out.stderr.is_empty(), "{out:?}");
    }
}
