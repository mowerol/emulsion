// SPDX-License-Identifier: GPL-3.0-or-later
//! One serialized inference worker, one full-resolution pair in memory and a
//! bounded disk cache shared by previews, virtual copies, thumbnails and export.
use crate::{
    ai_masks::Status,
    ai_models::{self, Archive, Package, RUNTIME},
    capture,
    decode,
    denoise::{Denoiser, Provider, MODEL_SHA256},
    noisetamer::{self, NoiseTamer, Shot},
    photo_noise,
    raw,
};
use image::Rgb32FImage;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::UNIX_EPOCH,
};
use tauri::{Emitter, Manager};

// Includes the 102 MP GFX sensor and a full float source/result pair (~2.45 GB).
const DISK_LIMIT: u64 = 4 * 1024 * 1024 * 1024;
const MAX_PIXELS: u64 = 128_000_000;
const TOO_LARGE: &str = "This RAW is too large for AI noise reduction (128 MP limit).";

/// The AI denoisers the app offers. Each has its own pinned model package.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// darktable-ai's RawNIND linear model: denoises demosaiced scene-linear RGB.
    Linear,
    /// NoiseTamer, a separate program for Bayer RAWs (noisetamer.rs), told the photo's noise.
    NoiseTamer,
}

impl Kind {
    fn of(model: &str) -> Result<Kind, String> {
        match model {
            "" | "rawnind-linear-v1" => Ok(Kind::Linear),
            "noisetamer-v1" => Ok(Kind::NoiseTamer),
            other => Err(format!("Unknown AI noise reduction model: {other}")),
        }
    }

    fn id(self) -> &'static str {
        match self {
            Kind::Linear => "rawnind-linear-v1",
            Kind::NoiseTamer => "noisetamer-v1",
        }
    }

    /// What the cached result came from: the model's hash, or the program's version.
    fn sha(self) -> &'static str {
        match self {
            Kind::Linear => MODEL_SHA256,
            Kind::NoiseTamer => noisetamer::VERSION,
        }
    }

    /// The downloadable package.
    fn package(self) -> &'static Package {
        match self {
            Kind::Linear => &MODEL_LINEAR,
            Kind::NoiseTamer => &noisetamer::PACKAGE,
        }
    }
}

static WORKER: Mutex<Worker> = Mutex::new(Worker { session: None, pair: None });
struct Worker {
    session: Option<(Kind, Session)>,
    pair: Option<(String, Arc<Pair>)>,
}
enum Session {
    Linear(Denoiser),
    NoiseTamer(NoiseTamer),
}
struct Pair {
    meta: Meta,
    original: Rgb32FImage,
    denoised: Rgb32FImage,
}
#[derive(Serialize, Deserialize)]
struct Meta {
    width: u32,
    height: u32,
    white: Option<[f32; 2]>,
    full_size: (u32, u32),
    camera: raw::CameraMetadata,
}

fn key(path: &Path, kind: Kind, repairs: raw::Repairs) -> Result<String, String> {
    let m = path.metadata().map_err(|e| e.to_string())?;
    // DNGs' white point and matrix now take CameraCalibration and AnalogBalance (raw_shim.cpp).
    // rcd1: Bayer RAWs are demosaiced with darktable's RCD rather than AHD (raw_shim.cpp).
    let dng = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("dng"));
    let id = format!(
        "ai-nr-v3-{}-libraw0223-darktable2-rcd1-fuji-dr1{}{}{}-baseline{}|{}|{}|{}|{}",
        kind.id(),
        if dng { "-dngcal1" } else { "" },
        // Appended only when on, so pairs cached before hot pixel repair existed stay valid.
        if repairs.hot_pixels { "-hotpixels1" } else { "" },
        if repairs.ca { "-rawca1" } else { "" },
        raw::BASELINE_GAIN,
        path.canonicalize().map_err(|e| e.to_string())?.display(),
        m.len(),
        m.modified()
            .map_err(|e| e.to_string())?
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos(),
        kind.sha()
    );
    Ok(blake3::hash(id.as_bytes()).to_hex().to_string())
}

fn read_pixels(path: &Path, w: u32, h: u32) -> Result<Rgb32FImage, String> {
    let pixels = w as u64 * h as u64;
    if w == 0 || h == 0 || pixels > MAX_PIXELS {
        return Err("Invalid denoise cache dimensions".into());
    }
    let count = pixels * 3;
    if path.metadata().map_err(|e| e.to_string())?.len() != count * 4 {
        return Err("Invalid denoise cache dimensions".into());
    }
    let mut reader = std::io::BufReader::new(fs::File::open(path).map_err(|e| e.to_string())?);
    let mut values = vec![0.0; count as usize];
    let mut bytes = vec![0u8; 16384 * 4];
    for chunk in values.chunks_mut(16384) {
        let b = &mut bytes[..chunk.len() * 4];
        reader.read_exact(b).map_err(|e| e.to_string())?;
        for (out, v) in chunk.iter_mut().zip(b.chunks_exact(4)) {
            *out = f32::from_le_bytes(v.try_into().unwrap());
            if !out.is_finite() {
                return Err("Invalid denoise cache pixels".into());
            }
        }
    }
    Rgb32FImage::from_raw(w, h, values).ok_or("Invalid denoise cache size".into())
}

fn read_pair(dir: &Path) -> Result<Pair, String> {
    let meta: Meta =
        serde_json::from_slice(&fs::read(dir.join("meta.json")).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let original = read_pixels(&dir.join("source.f32"), meta.width, meta.height)?;
    let denoised = read_pixels(&dir.join("denoised.f32"), meta.width, meta.height)?;
    // Mark the entry as recently used without rewriting its large pixel files.
    let _ = fs::write(dir.join("used"), []);
    Ok(Pair {
        meta,
        original,
        denoised,
    })
}

fn write_pixels(path: &Path, image: &Rgb32FImage) -> Result<(), String> {
    let mut file = std::io::BufWriter::new(fs::File::create(path).map_err(|e| e.to_string())?);
    for chunk in image.as_raw().chunks(16384) {
        let bytes: Vec<u8> = chunk.iter().flat_map(|v| v.to_le_bytes()).collect();
        file.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    file.flush().map_err(|e| e.to_string())
}

fn write_pair(root: &Path, id: &str, pair: &Pair) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let tmp = root.join(format!("{id}.partial"));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir(&tmp).map_err(|e| e.to_string())?;
    let result = (|| {
        write_pixels(&tmp.join("source.f32"), &pair.original)?;
        write_pixels(&tmp.join("denoised.f32"), &pair.denoised)?;
        fs::write(
            tmp.join("meta.json"),
            serde_json::to_vec(&pair.meta).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        fs::write(tmp.join("used"), []).map_err(|e| e.to_string())?;
        let destination = root.join(id);
        if destination.exists() {
            fs::remove_dir_all(&destination).map_err(|e| e.to_string())?;
        }
        fs::rename(&tmp, destination).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&tmp);
    }
    result
}

fn trim(root: &Path, keep: &str) {
    let mut entries = Vec::new();
    if let Ok(dirs) = fs::read_dir(root) {
        for dir in dirs.flatten() {
            let p = dir.path();
            if !p.is_dir() {
                continue;
            }
            let size = fs::read_dir(&p)
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|f| f.metadata().ok())
                .map(|m| m.len())
                .sum::<u64>();
            let used = p
                .join("used")
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            entries.push((p, size, used));
        }
    }
    entries.sort_by_key(|e| e.2);
    let mut total: u64 = entries.iter().map(|e| e.1).sum();
    for (p, size, _) in entries {
        if total <= DISK_LIMIT {
            break;
        }
        if p.file_name().is_some_and(|n| n == keep) {
            continue;
        }
        if fs::remove_dir_all(p).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

/// darktable-ai's RawNIND package, the one darktable 5.6 downloads. The app uses its linear model.
const MODEL_LINEAR: Package = Package {
    id: "rawdenoise-nind",
    url: "https://github.com/darktable-org/darktable-ai/releases/download/release-5.6.0/rawdenoise-nind.dtmodel",
    fallback_url: None,
    sha256: "d71b5f1e727c85a359e6f74dca9e2016c9d8fc3e2f7ac3e9b347d80ceca969af",
    bytes: 57_700_134,
    archive: Archive::Zip,
    check: "rawdenoise-nind/model_linear.onnx",
    license: Some(include_str!("../licenses/rawnind.txt")),
};

/// The ONNX Runtime library and the selected model, wherever they were installed.
struct Assets {
    library: PathBuf,
    model: PathBuf,
}

/// NoiseTamer's model, when the program is beside it.
fn tamer_in(dir: &Path) -> Option<PathBuf> {
    let model = dir.join(noisetamer::MODEL);
    (model.is_file() && dir.join(noisetamer::PROGRAM).is_file()).then_some(model)
}

/// The in-app download, beside the other AI models.
fn downloaded(root: &Path, kind: Kind) -> Option<Assets> {
    if !ai_models::installed(root, &RUNTIME) {
        return None;
    }
    let package = kind.package();
    let model = ai_models::installed(root, package).then(|| root.join(package.id).join(package.check))?;
    Some(Assets { library: root.join(RUNTIME.id).join(RUNTIME.check), model })
}

/// A folder made by tools/denoise/setup.py, whose runtime.json names the library.
fn setup_folder(dir: &Path, kind: Kind) -> Option<Assets> {
    let model = match kind {
        Kind::Linear => Some(dir.join("model_linear.onnx")).filter(|m| m.is_file())?,
        Kind::NoiseTamer => tamer_in(dir)?,
    };
    let config: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("runtime.json")).ok()?).ok()?;
    let library = dir.join(config["library"].as_str()?);
    Some(Assets { library, model })
}

const NOT_INSTALLED: &str = "The AI Noise Reduction model isn't installed. Download it under Noise reduction in Refine.";

fn assets(app: &tauri::AppHandle, kind: Kind) -> Result<Assets, String> {
    if let Some(path) = std::env::var_os("EMULSION_DENOISE_ASSETS") {
        if let Some(found) = setup_folder(Path::new(&path), kind) {
            return Ok(found);
        }
    }
    if let Some(found) = ai_models::root(app).ok().and_then(|root| downloaded(&root, kind)) {
        return Ok(found);
    }
    let mut folders = vec![];
    if let Ok(path) = app.path().app_data_dir() {
        folders.push(path.join("denoise"));
    }
    if let Ok(path) = app.path().resource_dir() {
        folders.push(path.join("denoise"));
    }
    // The development setup already verifies the released model and runtime.
    if cfg!(debug_assertions) {
        folders.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/denoise/assets"));
    }
    folders.iter().find_map(|dir| setup_folder(dir, kind)).ok_or_else(|| NOT_INSTALLED.into())
}

#[tauri::command]
pub fn noise_model_status(app: tauri::AppHandle, model: String) -> Result<Status, String> {
    let kind = Kind::of(&model)?;
    let root = ai_models::root(&app)?;
    let installed = assets(&app, kind).is_ok();
    let download = if installed {
        0
    } else {
        std::iter::once(&RUNTIME)
            .chain([kind.package()])
            .filter(|p| !ai_models::installed(&root, p))
            .map(|p| p.bytes)
            .sum()
    };
    Ok(Status { supported: ai_models::supported(), installed, download })
}

/// Called only from the sized Download button. Normal app startup never downloads.
#[tauri::command]
pub async fn noise_model_install(app: tauri::AppHandle, model: String) -> Result<(), String> {
    let kind = Kind::of(&model)?;
    if !ai_models::supported() {
        return Err("AI Noise Reduction needs a Mac with Apple silicon.".into());
    }
    let root = ai_models::root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let todo: Vec<_> = std::iter::once(&RUNTIME)
            .chain([kind.package()])
            .filter(|p| !ai_models::installed(&root, p))
            .collect();
        let total: u64 = todo.iter().map(|p| p.bytes).sum();
        let mut before = 0;
        for p in todo {
            ai_models::install(&root, p, |n| {
                let _ = app.emit("noise-model-progress", serde_json::json!({ "done": before + n.min(p.bytes), "total": total }));
            })?;
            before += p.bytes;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn load(
    app: &tauri::AppHandle,
    root: &Path,
    path: &Path,
    edge: Option<u32>,
    model: &str,
    repairs: raw::Repairs,
) -> Result<Vec<u8>, String> {
    if crate::library::classify(path) != crate::library::Kind::Raw {
        return Err("AI Noise Reduction currently supports RAW photos.".into());
    }
    let kind = Kind::of(model)?;
    if kind == Kind::NoiseTamer {
        bayer_shot(path)?;
    }
    let notify = |done: usize, total: usize| {
        let _ = app.emit(
            "noise-reduction-progress",
            serde_json::json!({"path": path, "done": done, "total": total}),
        );
    };
    load_cached(root, path, edge, kind, repairs, || assets(app, kind), notify)
}

pub fn shutdown() {
    noisetamer::stop();
    if let Ok(mut worker) = WORKER.lock() {
        worker.pair = None;
        worker.session = None;
    }
}

fn open_session(kind: Kind, library: &Path, model: &Path, provider: Provider, cache: &Path) -> Result<Session, String> {
    match kind {
        Kind::Linear => Denoiser::open(library, model, provider, cache).map(Session::Linear),
        Kind::NoiseTamer => {
            let folder = model.parent().ok_or("NoiseTamer's folder is missing")?.to_path_buf();
            Ok(Session::NoiseTamer(NoiseTamer { folder, runtime: library.into(), cache: cache.into(), cpu: matches!(provider, Provider::Cpu) }))
        }
    }
}

/// The quick check before any decode: a Bayer RAW whose camera and ISO can be read. LibRaw's normalised make and model
/// (darktable's names; "Canon" + "EOS 7D", not a split of "Canon EOS 7D").
fn bayer_shot(path: &Path) -> Result<Shot, String> {
    if raw::sensor(path) != Some(raw::Sensor::Bayer) {
        return Err("NoiseTamer denoises Bayer RAWs only. Choose RawNIND.".into());
    }
    let (make, model, exposure) = raw::camera_info(path).ok_or("Could not read this RAW's camera and ISO.")?;
    Ok(Shot { make, model, iso: exposure.iso.unwrap_or(0.0) })
}

fn default_provider() -> Provider {
    if cfg!(target_os = "macos") { Provider::Coreml } else { Provider::Cpu }
}

/// NoiseTamer cleans the mosaic, then LibRaw demosaics and white balances it exactly as the original. It is told the
/// photo's own noise, checked against darktable's profile (`photo_noise`), and uses its own figures for a camera it knows.
fn denoise_mosaic(
    tamer: &NoiseTamer,
    path: &Path,
    hot_pixels: bool,
    ca: raw::RawCa,
    notify: impl Fn(usize, usize) + Copy,
) -> Result<raw::Decoded, String> {
    let mosaic = capture::raw_mosaic_hot(path, hot_pixels)?;
    if mosaic.w as u64 * mosaic.h as u64 > MAX_PIXELS {
        return Err(TOO_LARGE.into());
    }
    let shot = bayer_shot(path)?;
    let noise = photo_noise::params(&mosaic, &shot.make, &shot.model, shot.iso as f32).map(|(noise, source)| {
        eprintln!("[denoise] noise of {} {} ISO {:.0}: {source:?} a {:?} b {:?}", shot.make, shot.model, shot.iso, noise.0, noise.1);
        noise
    });
    let patched = tamer.process(&mosaic, &shot, noise, notify)?;
    raw::decode_cfa(path, &patched, mosaic.w, mosaic.h, ca)
}

/// Run one model over one photo, returning the full-strength pair the cache stores.
fn build_pair(
    kind: Kind,
    session: &mut Session,
    path: &Path,
    repairs: raw::Repairs,
    notify: impl Fn(usize, usize) + Copy,
) -> Result<Pair, String> {
    // NoiseTamer with chromatic aberration correction measures it on the clean mosaic, where it is
    // read far better, and moves the original by the same amounts: the two are blended.
    let first: Option<raw::Decoded> = match (kind, &mut *session) {
        (Kind::NoiseTamer, Session::NoiseTamer(tamer)) if repairs.ca => {
            Some(denoise_mosaic(tamer, path, repairs.hot_pixels, raw::RawCa::Measure, notify)?)
        }
        _ => None,
    };
    let ca = match &first {
        Some(raw::Decoded { ca: Some(fit), .. }) => raw::RawCa::Given(fit),
        Some(_) => raw::RawCa::Off, // nothing could be measured
        None if repairs.ca => raw::RawCa::Measure,
        None => raw::RawCa::Off,
    };
    // Both models blend against the same pipeline: LibRaw's as-shot demosaic, of the repaired mosaic
    // when hot pixel repair is on (the denoiser then never sees them).
    let mut raw = raw::decode_repaired(path, false, repairs.hot_pixels, ca)?;
    if let Some(first) = &first { raw.camera.raw_ca = first.camera.raw_ca; }
    if raw.image.width() as u64 * raw.image.height() as u64 > MAX_PIXELS {
        return Err(TOO_LARGE.into());
    }
    let meta = Meta {
        width: raw.image.width(),
        height: raw.image.height(),
        white: raw.white,
        full_size: raw.full_size,
        camera: raw.camera.clone(),
    };
    let original = raw.image.into_rgb32f();
    let denoised = match (kind, session) {
        (Kind::Linear, Session::Linear(denoiser)) => {
            denoiser.process(&original, raw.camera.baseline_gain, 1.0, notify)?.0
        }
        (Kind::NoiseTamer, Session::NoiseTamer(tamer)) => {
            let denoised = match first {
                Some(done) => done,
                None => denoise_mosaic(tamer, path, repairs.hot_pixels, raw::RawCa::Off, notify)?,
            }.image.into_rgb32f();
            if denoised.dimensions() != original.dimensions() {
                return Err("The denoised RAW decoded to a different size.".into());
            }
            denoised
        }
        _ => return Err("The AI noise reduction model did not match its session.".into()),
    };
    Ok(Pair { meta, original, denoised })
}

fn load_cached(
    root: &Path,
    path: &Path,
    edge: Option<u32>,
    kind: Kind,
    repairs: raw::Repairs,
    resolve_assets: impl Fn() -> Result<Assets, String>,
    notify: impl Fn(usize, usize) + Copy,
) -> Result<Vec<u8>, String> {
    let id = key(path, kind, repairs)?;
    let mut worker = WORKER
        .lock()
        .map_err(|_| "Noise reduction worker could not start")?;
    if worker.pair.as_ref().is_none_or(|(k, _)| *k != id) {
        worker.pair = None; // Free the previous full pair before decoding another.
        let pair = match read_pair(&root.join(&id)) {
            Ok(pair) => pair,
            Err(_) => {
                notify(0, 0);
                let cache_dir = root.parent().unwrap_or(root).join("noise-model-cache");
                // Keep the session for this model; switch models by opening a new one.
                let mut session = match worker.session.take() {
                    Some((k, session)) if k == kind => session,
                    _ => {
                        let Assets { library, model } = resolve_assets()?;
                        open_session(kind, &library, &model, default_provider(), &cache_dir)
                            .or_else(|_| open_session(kind, &library, &model, Provider::Cpu, &cache_dir))?
                    }
                };
                let pair = match build_pair(kind, &mut session, path, repairs, notify) {
                    Ok(pair) => {
                        worker.session = Some((kind, session));
                        pair
                    }
                    // A CoreML failure falls back to the CPU, as the linear model always has.
                    Err(first) if matches!(default_provider(), Provider::Coreml) => {
                        drop(session);
                        let Assets { library, model } = resolve_assets()?;
                        let mut cpu = open_session(kind, &library, &model, Provider::Cpu, &cache_dir)
                            .map_err(|e| format!("{first} ({e})"))?;
                        let pair = build_pair(kind, &mut cpu, path, repairs, notify)?;
                        worker.session = Some((kind, cpu));
                        pair
                    }
                    Err(e) => return Err(e),
                };
                if key(path, kind, repairs)? != id {
                    return Err(
                        "The original changed while noise reduction was running. Try again.".into(),
                    );
                }
                // Failure to persist a disposable cache does not discard a valid result.
                if pair.original.as_raw().len() as u64 * 8 <= DISK_LIMIT {
                    if let Err(e) = write_pair(root, &id, &pair) {
                        eprintln!("[denoise] cache: {e}");
                    }
                }
                trim(root, &id);
                pair
            }
        };
        worker.pair = Some((id, Arc::new(pair)));
    }
    let pair = worker.pair.as_ref().unwrap().1.clone();
    let m = &pair.meta;
    let (w, h) = decode::fit(m.width, m.height, edge);
    let camera = raw::CameraMetadata {
            // Entries written before noise profiles were sent lack one; read the ISO again.
            noise: m.camera.noise.clone().or_else(|| raw::noise_profile(path)),
            colour: m.camera.colour.clone().or_else(|| raw::colour_source_of(path)),
            auto_white: m.camera.auto_white.or_else(|| raw::camera_auto_white(path)),
            preset_whites: m.camera.preset_whites.clone().or_else(|| raw::camera_preset_whites(path)),
            ..m.camera.clone()
    };
    let mut bytes = decode::raw_header(path, (w, h), m.white, m.full_size, &camera, raw::camera_frame(path))?;
    let flags = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) | 8;
    bytes[12..16].copy_from_slice(&flags.to_le_bytes());
    bytes.try_reserve_exact(w as usize * h as usize * 16).map_err(|e| format!("Could not allocate noise reduction pixels: {e}"))?;
    // Pack the two borrowed full-size planes directly into the final payload. Previously
    // this cloned RGB, converted it to RGBA32F, made another byte plane, and grew the Vec
    // again for the denoised half: several gigabytes of avoidable peak memory on GFX files.
    for image in [&pair.original, &pair.denoised] {
        if image.dimensions() == (w, h) {
            decode::append_raw_pixels(&mut bytes, image);
        } else {
            let resized = image::imageops::resize(image, w, h, image::imageops::FilterType::Triangle);
            decode::append_raw_pixels(&mut bytes, &resized);
        }
    }
    notify(1, 1);
    drop(worker);
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "set EMULSION_NOISE_RAW to test real inference and persistent cache reuse"]
    fn real_raw_cache_reuses_inference_after_restart() {
        struct Cleanup;
        impl Drop for Cleanup {
            fn drop(&mut self) {
                shutdown();
            }
        }
        let _cleanup = Cleanup;
        let path = std::env::var("EMULSION_NOISE_RAW").unwrap();
        let kind = Kind::of(std::env::var("EMULSION_NOISE_MODEL").as_deref().unwrap_or("")).unwrap();
        // EMULSION_NOISE_CA=1 corrects colour fringes too.
        let repairs = raw::Repairs { hot_pixels: false, ca: std::env::var_os("EMULSION_NOISE_CA").is_some() };
        let root = tempfile::tempdir().unwrap();
        let assets = std::env::var_os("EMULSION_DENOISE_ASSETS").map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/denoise/assets"));
        let first = load_cached(
            root.path(),
            Path::new(&path),
            Some(512),
            kind,
            repairs,
            || setup_folder(&assets, kind).ok_or_else(|| "run tools/denoise/setup.py".to_string()),
            |_, _| {},
        )
        .unwrap();
        assert_ne!(u32::from_le_bytes(first[12..16].try_into().unwrap()) & 8, 0);
        if let Some(output) = std::env::var_os("EMULSION_NOISE_FULL_DUMP") {
            let full = load_cached(root.path(), Path::new(&path), None, kind, repairs, || unreachable!(), |_, _| {}).unwrap();
            std::fs::write(output, full).unwrap();
        }
        shutdown();
        let second = load_cached(
            root.path(),
            Path::new(&path),
            Some(512),
            kind,
            repairs,
            || panic!("cache must not load the model"),
            |_, _| {},
        )
        .unwrap();
        assert_eq!(first, second);
        let smaller = load_cached(
            root.path(),
            Path::new(&path),
            Some(256),
            kind,
            repairs,
            || unreachable!(),
            |_, _| {},
        )
        .unwrap();
        let side = |at: usize| u32::from_le_bytes(smaller[at..at + 4].try_into().unwrap());
        assert_eq!(side(0).max(side(4)), 256);
        eprintln!("[denoise] real RAW inference, paired payload and persistent cache reuse passed");
    }
    #[test]
    fn finds_the_download_and_the_setup_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let noisetamer = Kind::of("noisetamer-v1").unwrap();
        assert!(downloaded(root, Kind::Linear).is_none());
        assert!(downloaded(root, noisetamer).is_none());
        for p in [&RUNTIME, Kind::Linear.package()] {
            let check = root.join(p.id).join(p.check);
            fs::create_dir_all(check.parent().unwrap()).unwrap();
            fs::write(&check, b"").unwrap();
        }
        let found = downloaded(root, Kind::Linear).unwrap();
        assert_eq!(found.library, root.join("onnxruntime-1.23.2/onnxruntime-osx-arm64-1.23.2/lib/libonnxruntime.1.23.2.dylib"));
        assert_eq!(found.model, root.join("rawdenoise-nind/rawdenoise-nind/model_linear.onnx"));

        let tamer = root.join("noisetamer-1.0.0/noisetamer-v1.onnx");
        fs::create_dir_all(tamer.parent().unwrap()).unwrap();
        fs::write(&tamer, b"").unwrap();
        assert_eq!(downloaded(root, noisetamer).unwrap().model, tamer);
        assert!(Kind::of("something-else").is_err());

        let setup = root.join("setup");
        fs::create_dir_all(&setup).unwrap();
        fs::write(setup.join("runtime.json"), br#"{"library": "lib/libonnxruntime.dylib"}"#).unwrap();
        assert!(setup_folder(&setup, Kind::Linear).is_none(), "no model yet");
        fs::write(setup.join("model_linear.onnx"), b"").unwrap();
        let found = setup_folder(&setup, Kind::Linear).unwrap();
        assert_eq!(found.library, setup.join("lib/libonnxruntime.dylib"));
        assert_eq!(found.model, setup.join("model_linear.onnx"));
        let setup_model = setup.join("noisetamer-v1.onnx");
        fs::write(&setup_model, b"").unwrap();
        fs::write(setup.join(crate::noisetamer::PROGRAM), b"").unwrap();
        assert_eq!(setup_folder(&setup, noisetamer).unwrap().model, setup_model);
    }
    #[test]
    fn float_cache_preserves_signed_values_and_rejects_truncation() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("image.f32");
        let image = Rgb32FImage::from_pixel(3, 2, image::Rgb([-0.2, 0.3, 1.7]));
        write_pixels(&path, &image).unwrap();
        assert_eq!(read_pixels(&path, 3, 2).unwrap(), image);
        assert!(read_pixels(&path, 3, 3).is_err());
        fs::write(&path, [0u8; 4]).unwrap();
        assert!(read_pixels(&path, 3, 2).is_err());
    }
    #[test]
    fn source_changes_invalidate_inference_identity() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("test.raw");
        fs::write(&path, b"original").unwrap();
        let (off, hot, ca) = (raw::Repairs::default(), raw::Repairs { hot_pixels: true, ca: false }, raw::Repairs { hot_pixels: false, ca: true });
        let before = key(&path, Kind::Linear, off).unwrap();
        assert_ne!(key(&path, Kind::Linear, hot).unwrap(), before);
        assert_ne!(key(&path, Kind::Linear, ca).unwrap(), before);
        assert_ne!(key(&path, Kind::Linear, ca).unwrap(), key(&path, Kind::Linear, hot).unwrap());
        fs::write(&path, b"different original").unwrap();
        assert_ne!(key(&path, Kind::Linear, off).unwrap(), before);
        assert_ne!(key(&path, Kind::NoiseTamer, off).unwrap(), before);
    }
}
