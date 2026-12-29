# Notices

Emulsion is licensed under the GNU General Public License, version 3 or later (GPL-3.0-or-later). See [LICENSE](LICENSE).

For a feature-by-feature overview of these contributions, including bundled libraries,
assets and local experiments, see [Open-source foundations](docs/OPEN_SOURCE.md).

## Bundled sRGB export profile

- Source: International Color Consortium, [sRGB profiles](https://registry.color.org/rgb-registry/srgbprofiles),
  [sRGB2014.icc](https://registry.color.org/rgb-registry/profiles/sRGB2014.icc), February 2015 revision,
  retrieved 2026-11-11. This published binary has no upstream commit.
- Copyright: International Color Consortium, 2015 (the profile's copyright tag is retained).
- Bundled unchanged at `src-tauri/data/sRGB2014.icc` and embedded in JPEG, PNG and TIFF exports.
- SHA-256: `384b832de3412066743b52a75ee906b6fb9fb8d9e09e936fc2c43223815c6e0a`.
- [ICC profile licence](https://registry.color.org/profile-library/):

  This profile is made available by the International Color Consortium, and may be copied,
  distributed, embedded, made, used, and sold without restriction. Altered versions of this
  profile shall have the original identification and copyright information removed and shall
  not be misrepresented as the original profile.

## Fuji RAW dynamic range metadata

The X/GFX DR100/200/400 exposure interpretation follows Dan Torop's
[darktable `fujifilm_dynamic_range` documentation](https://docs.darktable.org/lua/stable/lua.scripts.manual/scripts/contrib/fujifilm_dynamic_range/)
(retrieved 2026-11-20): Manual selects DevelopmentDynamicRange, Auto selects
AutoDynamicRange, and DR200/DR400 differ from DR100 by one/two stops.
`src-tauri/src/raw.rs` implements that relative correction using tags already
parsed by the bundled LibRaw 0.22.3. This is an implementation from the published
metadata description, with no upstream code copied and no upstream source commit.
Emulsion retains its existing DR100 baseline gain rather than adding the full
RawExposureBias, which also contains Fuji's base exposure offset.

## Camera picture modes and film simulations, from ExifTool's tag tables

The maker-note tags and values that tell which look a RAW was shot with come from Phil Harvey's
[ExifTool tag name documentation](https://exiftool.org/TagNames/) (retrieved 2026-11-23): FujiFilm
FilmMode and Saturation (`src-tauri/src/lens.rs`, `fuji_simulation`); Panasonic FilmMode,
PhotoStyle, ColorEffect and ShootingMode; Olympus CameraSettings PictureMode, PictureModeTone,
MonochromeColor, ArtFilter and ArtFilterEffect; Sony CreativeStyle, ColorMode and PictureEffect;
Pentax ImageTone; Nikon PictureControlData; Canon ProcessingInfo PictureStyle, PictureStyleUserDef and
CameraSettings PhotoEffect (`src-tauri/src/picture_mode.rs`). These are facts about the file formats,
read by Emulsion's own code; no ExifTool code is copied, so there is no upstream commit.

## Code ported from other projects

Every port is listed here with its source, upstream licence, the upstream commit it came from, and what changed. See [docs/PORTING.md](docs/PORTING.md) for the format.

### Display scaling (Lanczos3), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/common/interpolation.c` (`_maketaps_lanczos`, `_compute_downsampling_kernel`, `_prepare_resampling_plan`, `dt_interpolation_resample`) and the `plugins/lighttable/export/pixel_interpolator` default (lanczos3) in `data/darktableconfig.xml.in`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2012-2026 darktable developers.
- Ported to: `src/engine/resample.ts` (reference) and `src/engine/shaders/resample.frag.glsl`, used by `Engine.fitSource`
- Changes: translated from C to TypeScript and GLSL. Downscaling only, Lanczos3, BORDER_REPLICATE, one axis per pass with a 32-bit float image between them instead of one 2D loop. `dt_vector_sin` is `sin`. Upstream's float32 arithmetic, its four-taps-at-a-time phase stepping and its pixel mapping (output x at input x / scale) are kept. Used to shrink the whole photo's source to the size it is shown at before developing it, as darktable's darkroom processes at display scale; the GLSL loop stops at 64 taps (scales down to 0.094).

### Colour balance rgb, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/colorbalancergb.c`, `src/common/colorspaces_inline_conversions.h` and `src/common/darktable_ucs_22_helpers.h`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2020-2026 darktable developers. Copyright (C) 2017-2023 darktable developers (colour space conversions). darktable Uniform Color Space 2022 © Aurélien Pierre
- Ported to: `src/engine/colorbalance.ts` (reference and gamut table) and `src/engine/shaders/stages/colorbalance.glsl`
- Changes: translated from C to TypeScript and GLSL. The whole module with the darktable UCS saturation formula, run as two instances: the photo's own (its contrast, vibrance, saturation and shadows sliders and its Colour Grading controls) and a saved creative profile's hidden settings, just before it. The working space is D65 Rec.2020, so darktable's D50 adaptation drops out. Contrast pivots on Emulsion's middle grey. Negative output is clipped, and FLT_MIN guards are 1e-30 so they cannot overflow on a GPU

### Grey mixer (color calibration's grey tab), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/channelmixerrgb.c` and `src/common/colorspaces_inline_conversions.h`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2010-2026 darktable developers
- Ported to: `src/engine/greymix.ts` (reference) and `src/engine/shaders/stages/greymix.glsl`
- Changes: translated from C to TypeScript and GLSL. Only the path darktable's monochrome presets take: XYZ adaptation at the pipeline's illuminant, the R/G/B mix at identity, gamut compression 0, negative clipping on and normalised grey weights; the colourfulness and brightness tabs (identity at 0) are left out. Emulsion's working Rec.2020 is D65, so the pixel goes to XYZ through the D50-adapted Rec.2020 matrix (RawTherapee's iccmatrices.h, below), which is darktable's pipeline RGB to XYZ. Used for black and white looks, after the colour equalizer rather than before it as in darktable's default module order (agreed deviation), and blended by the look's Amount

### Hot pixels, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/hotpixels.c` (`_process_bayer`, `_process_xtrans`, `commit_params`), commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2011-2026 darktable developers
- Ported to: `src-tauri/src/hotpixels.rs`, called from `src-tauri/native/raw_shim.cpp` after LibRaw's unpack
- Changes: translated from C to Rust. Fixed at upstream's defaults (strength 0.25, threshold 0.05, four neighbours); no "mark fixed" or monochrome path. It runs on LibRaw's integer mosaic, normalised per pattern cell by black and white level and the as-shot white balance (green = 1) as darktable's rawprepare and white balance leave it, and the repaired value goes back into raw units. Repairs are collected and applied after the scan, as upstream writes to a separate output

### Colour fringes (raw chromatic aberrations), from darktable and RawTherapee
- Upstream: https://github.com/darktable-org/darktable, `src/iop/cacorrect.c` (`process`, `_LinEqSolve`) and `src/common/gaussian.c` (`dt_gaussian_blur`), commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2); darktable's version of RawTherapee's `rtengine/CA_correct_RT.cc`, https://github.com/Beep6581/RawTherapee
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2010-2026 darktable developers. Copyright (C) 2012-2026 darktable developers (Gaussian blur). Chromatic Aberration correction on raw bayer cfa data, copyright (c) 2008-2010 Emil Martinec <ejmartin@uchicago.edu>; copyright (c) for improvements (speedups, iterated correction and avoid colour shift) 2018 Ingo Weyrich <heckflosse67@gmx.de>. Linear equation solver: Henry Guennadi Levkin
- Ported to: `src-tauri/native/cacorrect.cpp`, called from `src-tauri/native/raw_shim.cpp` before LibRaw demosaics
- Changes: C++ with darktable's own calls replaced; identical output to upstream's code on four real mosaics (24-61 MP). Fixed at upstream's two passes, with "avoid colour shift" on (upstream's default is off): it removes the same shift and moves local colour less. The measured shifts can be applied to a second version of the same photo, as RawTherapee's `fitParamsTransfer` does for pixel shift frames, so a photo and its denoised twin move alike; both passes' shifts are kept. Photos with fewer than 32 usable blocks are left alone, because upstream's linear fallback solves the cubic fit's matrix with the wrong row length. **Agreed deviation, a check on the result:** upstream's free cubic fit can run off near the corners; on 66 photos from 12 cameras it put right most fringes but moved red or blue further from green (by over 0.05 px) on 12, by up to 1.2 px. Each colour's correction is now kept only when red or blue ends at least 40% (and 0.03 px) nearer to green in the outer picture, measured on the mosaic; if not, a radial fit to the same blocks is tried, and otherwise the colour is left as it was. Of 36 colours off by more than 0.3 px, 32 end below it; 3 of 132 end further off, by at most 0.10 px. The check and the radial fit are Emulsion's own. **Agreed deviation in order:** with NoiseTamer it runs after the denoiser, where darktable runs it before raw denoise. The model needs the sensor's own noise, and the shifts are read much better on the clean mosaic: corner shift left 0.06 and 0.16 px after, 0.49 and 0.63 px before, on ISO 2500 and ISO 6400 photos. When a photo was corrected this way, its lens profile's own colour alignment is left out (`lenscorrection.ts`)

<!--
Template:

### <module>, from <project>
- Upstream: <repository URL>, <path>, commit <hash>
- Licence: <SPDX id>
- Copyright: <upstream copyright lines, verbatim>
- Ported to: <path in Emulsion>
- Changes: <for example, "translated from C to GLSL; parameters mapped to Emulsion's recipe">
-->

### Demosaicing (RCD), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/demosaicing/rcd.c` and `src/iop/demosaicing/ppg.c`, with FC, FCNxtrans, CLIP, sqrf and mixf from `src/develop/imageop_math.h` and `src/common/math.h`, commit 1c31bf32c665a26a3f92757c36a80e4e5cf44a6d
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2010-2026 darktable developers. RCD (Ratio Corrected Demosaicing) by Luis Sanz Rodríguez (https://github.com/LuisSR/RCD-Demosaicing, GPL-3.0); tiling by Ingo Weyrich; optimised by Luis Sanz Rodríguez, Ingo Weyrich and Hanno Schwalm
- Ported to: `src-tauri/vendor/darktable-demosaic` (the two files unchanged), called from `src-tauri/native/raw_shim.cpp`
- Changes: none to the algorithm. It replaces LibRaw's AHD through LibRaw's demosaic hook for 3-colour Bayer data at full size, so LibRaw's black, white balance, clipping and output are kept; 4-colour, irregular and Fuji SuperCCD patterns keep LibRaw's own choice and X-Trans is untouched. Values are passed in darktable's units (white-balanced, white at 1 before white balance, the largest multiplier as the scaler) and returned to 16 bits by rounding. It runs in overlapping strips of rows, as darktable's `demosaic.c` does when memory is short, which gives the same pixels as one pass. Chosen over AHD on measurements: on OM-3 and ZV-1 frames against ground truth binned from the real mosaics, lower error on every frame, less false colour and less invented high-frequency detail, every measured sample unchanged

### RAW noise reduction, from darktable and RawNIND
- Upstream: https://github.com/darktable-org/darktable, `src/common/ai/restore_raw_linear.c` and `restore_common.h`, commit 0c67b465033205c46735c5a194f2b23d55e68363
- Licence: GPL-3.0-or-later (darktable code); RawNIND model package GPL-3.0, with pretrained weights dual licensed GPL3 / CC-BY-4.0 by the author
- Copyright: Copyright (C) 2026 darktable developers.
- Ported to: `src-tauri/src/denoise.rs`, `src-tauri/native/raw_shim.cpp`, `src-tauri/src/raw.rs`, `src-tauri/src/capture.rs`, `src-tauri/src/noise_cache.rs`, `src/film/noisereduction.ts` and `src/engine/shaders/noise.frag.glsl`
- Changes: Rust translation of periodic mirror padding, 32-pixel linear overlap ramps, per-tile scalar mean gain matching and source/result strength blend. Full-frame accumulation replaces strip storage with the same weights. Emulsion supplies its existing LibRaw demosaic/as-shot WB/linear Rec.2020 decode, removing and restoring its baseline gain around inference. The pinned linear model requests no extra white balance or exposure normalization. The app caches full-strength output, then blends source/result on the GPU before capture sharpening. The shader also composites finished Before/Split frames. The same normalization and weights are used by the native CLI.
- Model: RawNIND UtNet2 by Benoit Brummer and Christophe De Vleeschouwer, https://github.com/trougnouf/rawnind_jddc, “Learning Joint Denoising, Demosaicing, and Compression from the Raw Natural Image Noise Dataset” (2025), https://arxiv.org/abs/2501.08924. Optional download from `darktable-ai` release `release-5.6.0`; archive SHA-256 `d71b5f1e727c85a359e6f74dca9e2016c9d8fc3e2f7ac3e9b347d80ceca969af`, linear model SHA-256 `df957efadcc152c007d5d3b0917bdff9e41c0d4a0efe56584ef30b36393cd181`. Weights are not committed or bundled with the app binary. The app downloads the package on request, the first time AI Noise Reduction is turned on, and checks both hashes. See the author's [weight licensing statement](https://github.com/trougnouf/rawnind_jddc#pre-trained-models).
- Separate program: NoiseTamer, called by `src-tauri/src/noisetamer.rs`. It is not part of Emulsion and is not open source; its licence and notices come with it. Emulsion downloads it only when asked (`emulsion-assets` release `noisetamer-1.0.0`, checked by SHA-256). Emulsion hands it the Bayer mosaic in a file, with its size, first red site, camera, ISO and noise, and reads a clean mosaic back; the model and its tiling are its own.
- Runtime: optional ONNX Runtime 1.23.2 (MIT), https://github.com/microsoft/onnxruntime; Rust wrapper `ort` 2.0.0-rc.11 (MIT OR Apache-2.0), https://github.com/pykeio/ort. Downloaded runtime retains its upstream licence and third-party notices under the ignored probe assets directory.

### Photo noise estimate, from greycard
- Upstream: https://github.com/jessolmstead/greycard, `crates/greycard-core/src/develop/noise.rs`, commit 7af05ea6128789472bb6541d2f38cb11a1bf8e6f
- Licence: GPL-3.0-or-later
- Copyright: Jess Olmstead (the workspace's author; the file has no copyright line)
- Ported to: `src-tauri/src/photo_noise.rs`
- Changes: only the Bayer path, on Emulsion's raw mosaic, with block rows in parallel and merged in order. Its line weighs level bins by blocks over variance squared, and keeps bins darker than their own noise unless it is cut off at black, because it read night photos low. Emulsion's own rule goes round it: 1.05× in sigma, and darktable's profile for the camera (converted to raw sites as green a × 20.6, green b × 8.6, at 1.2×) where the estimate reads green above 1.5× darktable's sigma at level 0.08, or reads nothing. This is a deviation from darktable's profiles alone, on measured evidence: on 78 real pairs from 13 cameras darktable's database read 0.88–1.41× the measured noise and this estimate 0.93–1.21× (p5–p95).

### AI object masks, from darktable and SAM 2.1
- Upstream: https://github.com/darktable-org/darktable, `src/common/ai/segmentation.c`, `src/develop/masks/object.c`, `src/develop/masks/pixel_mask.c`, `src/common/distance_transform.c`, `src/common/densecrf.cc`, `src/common/densecrf.h` and `src/iop/Permutohedral.h`, commit e58544408dc9396dde06d564aadc64bcccf65327
- Licence: GPL-3.0-or-later (darktable); `Permutohedral.h` is from ImageStack, BSD-3-Clause (new BSD)
- Copyright: Copyright (C) 2026 darktable developers. distance_transform.c: Hanno Schwalm 2021, from Pedro Felzenszwalb's implementation, Copyright (C) 2006 Pedro Felzenszwalb (GPL-2.0-or-later). densecrf.cc: based on the C++ implementation by Philipp Krähenbühl (BSD-3-Clause) bundled in pydensecrf by Lucas Beyer (MIT). Permutohedral.h: Copyright (c) 2010, Andrew Adams
- Ported to: `src-tauri/src/segment.rs` (SAM preprocessing, encode and decode, joint-bilateral mask upsampling, refinement passes, seed components, distance transform), `src-tauri/vendor/darktable-densecrf` (DenseCRF and the permutohedral lattice, unchanged, built by `native/densecrf_shim.cpp`), `src-tauri/src/ai_masks.rs`, `src/ui/objectselect.ts`, `src/film/objectmask.ts`, `src/engine/objectgpu.ts` and `stages/masks.glsl`
- Changes: translated from C to Rust; only the SAM path (darktable also drives SegNext). darktable's defaults (threshold 0.5, two refinement passes, DenseCRF on with 3 iterations, colour sigma 10, bilateral weight 10, 1536 px render). The encoder runs on the CPU. The selection is shown before DenseCRF finishes, then replaced. The pixels are stored in the shape (8-bit, run-length encoded, in the sidecar) instead of a sidecar archive beside the image, and the render is of the whole uncropped source rather than darktable's cropped export pipe. Tracing to paths (`ras2vect.c`, potrace) is not ported
- Model: Segment Anything 2.1, Hiera Small, by Meta (FAIR), https://github.com/facebookresearch/sam2, Nikhila Ravi et al., "SAM 2: Segment Anything in Images and Videos" (2024), https://arxiv.org/abs/2408.00714. Weights Apache-2.0. ONNX export from `darktable-ai` release `release-5.6.0` (`mask-object-sam21-small.dtmodel`, SHA-256 `06a629ac1adf40daec47d2191cbdbdac609d93769584a05f65f4276bf784663f`), downloaded on request into the app's data folder; not committed or bundled
- Methods: DenseCRF after Philipp Krähenbühl and Vladlen Koltun, "Efficient Inference in Fully Connected CRFs with Gaussian Edge Potentials" (NIPS 2011); permutohedral lattice after Andrew Adams, Jongmin Baek and Abe Davis, "Fast High-Dimensional Filtering Using the Permutohedral Lattice" (2010); distance transform after Pedro Felzenszwalb and Daniel Huttenlocher, "Distance Transforms of Sampled Functions" (2004)
- Runtime: ONNX Runtime 1.23.2 (MIT), downloaded on request with the model (SHA-256 `b4d513ab2b26f088c66891dbbc1408166708773d7cc4163de7bdca0e9bbb7856`), through `ort` 2.0.0-rc.11 (MIT OR Apache-2.0)

### Automatic sky masks, from U²-Net sky segmentation
- Upstream: https://github.com/xiongzhu666/Sky-Segmentation-and-Post-processing, `onnx_interence.py`, commit `1f7811b32b64ddc957269defff84bc87a3f0b74f`
- Licence: MIT; Copyright (c) 2021 xiongzhu666. Full licence in `src-tauri/licenses/skyseg.txt`, also written next to each downloaded model
- Ported to: `src-tauri/src/sky.rs`; model installation and IPC in `src-tauri/src/sky_commands.rs`
- Processing: 320 × 320 RGB, ImageNet mean/std normalization and CHW float32 input; first graph output, per-image min/max normalization, multiplication by 255 and uint8 truncation. Pixel-centre bilinear resize is expressed directly in Rust; rounding can differ from OpenCV by one input byte. The finished mask is bilinearly resized to the uncropped render and stored through the existing raster-mask path. A constant prediction becomes an empty mask instead of dividing by zero. No custom thresholds, sky replacement or automatic DenseCRF processing are added; the existing mask Feather/Blur controls and brush shapes refine it
- Model: U²-Net sky weights from xiongzhu666, FP16 ONNX distribution by voyagerfromeast at https://huggingface.co/voyagerfromeast/skyseg, revision `d76f97cf68f049654f087d78d071dfd7505b2561`, `skyseg_fp16.onnx`, 88,084,505 bytes, SHA-256 `74d87f4a69378a610a6be662f859c38cfbdfdd75ff74bbfc54842965ed6fc9f7`. Downloaded only on request, verified before installation, never bundled. U²-Net architecture: Xuebin Qin et al., "U²-Net: Going Deeper with Nested U-Structure for Salient Object Detection" (2020), https://github.com/xuebinqin/U-2-Net
- Runtime: the existing optional ONNX Runtime 1.23.2 (MIT) through `ort` 2.0.0-rc.11 (MIT OR Apache-2.0), CPU inference with four intra-op threads

### Camera crops and colour matrices, from rawspeed (darktable)
- Upstream: https://github.com/darktable-org/rawspeed, `data/cameras.xml`, `src/librawspeed/decoders/ArwDecoder.cpp` and `RawDecoder.cpp`, commit 62052260182413a6ccd834efad81fda10153d760
- Licence: `cameras.xml` is CC-BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/); the decoder code is LGPL-2.1-or-later
- Copyright: Copyright (C) 2009-2014 Klaus Post; Copyright (C) the rawspeed contributors
- Ported to: `src-tauri/src/rawspeed_cameras.rs` (generated by `tools/rawspeed/generate.py`: each supported camera's default-mode crop and 3-plane colour matrix), `src-tauri/src/raw.rs` (`colour_matrix`, `darktable_crop`), `src-tauri/src/lens.rs` (`sony_raw_ifd`), `src-tauri/native/raw_shim.cpp` (`emu_open`)
- Changes: applied to LibRaw's decode rather than rawspeed's: the crop only where LibRaw kept a camera's whole readout, and only Sony ARWs so far; offsets must be even to keep LibRaw's CFA pattern. Matrix order is a DNG's own, then `cameras.xml`'s, then LibRaw's table.

### Rec.2020 ↔ D50 XYZ matrices, from RawTherapee
- Upstream: https://github.com/RawTherapee/RawTherapee, `rtengine/iccmatrices.h`, commit b2ee504c47e5e6d5e054395aa12bf1fe43bd1c3c
- Licence: GPL-3.0-or-later
- Copyright: Copyright (c) 2004-2010 Gabor Horvath <hgabor@rawtherapee.com>
- Ported to: `src/engine/retouch.ts`; the Rec.2020 to XYZ one also in `src/engine/greymix.ts` and `src/engine/shaders/stages/greymix.glsl`
- Changes: the two constant matrices only. They came in with the RawTherapee DCP port, which was removed on 2026-11-10 to follow darktable (camera matrices only, no DCP).

### Denoise (profiled) and its noise profiles, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/denoiseprofile.c`, `src/common/eaw.c`, `src/common/noiseprofiles.c`, `src/common/math.h` (`fast_mexp2f`) and `data/noiseprofiles.json`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2010-2024 darktable developers
- Ported to: `src/engine/denoiseprofile.ts` (reference), `src/engine/shaders/eawdn.frag.glsl` and `src/engine/denoisegpu.ts`, `src-tauri/src/noiseprofiles.rs`; `src-tauri/data/noiseprofiles.json` is upstream's database unmodified (SHA-256 `d206530db4921482cd73aa4ad9bb53561b33f50d6499664298bb14520734afb3`); `tools/denoise-reference/` compiles upstream's own `process_wavelets` to make the test fixture
- Changes: translated from C to TypeScript, GLSL and Rust. Wavelets mode with the Y0U0V0 colour mode and the v2 transform only; the per-band force curves are flat (Luma = Y0, Chroma = U0V0). The per-scale detail variance is summed on the GPU in 8 × 8 blocks. RAW pixels are mapped from the working space to darktable's white-balanced camera RGB with the decoder's matrix and as-shot multipliers; other images are denoised on their sRGB-encoded values with the generic profile, as darktable opens them. LibRaw's maker "Olympus" also matches darktable's "OM System" models. Images over 4.5 MP are tiled with upstream's overlap (`1 << max_scale`), each tile with its own statistics, as darktable tiles. RAWs start with upstream's "wavelets: chroma only" preset. While a slider is held the interactive view may denoise a smaller copy at its own scale and leave capture sharpening until release; settled renders and exports are exact. Highlight-preservation ISO compensation is not ported

### Sigmoid, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/sigmoid.c`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2020-2026 darktable developers
- Ported to: `src/engine/tone.ts` (reference and curve constants) and `src/engine/shaders/stages/tone.glsl`
- Changes: translated from C to TypeScript and GLSL. The log-logistic curve per channel, without the module's hue preservation or primaries. Added an exact inverse of the per-channel curve for display-referred input, and sRGB encoding of the output. Emulsion's neutral settings are contrast 1.15, skew 0.11 and display black 0. Legacy positive Blacks uses sigmoid's target-black parameter (0–2% display white), retaining its middle-grey anchor and curve shape. At Oli's request, adaptive positive Blacks reuses the unchanged sigmoid and neutral inverse in a normalized encoded 0–60/255 range, mapping its grey anchor to 60/255 and leaving higher values unchanged. The positive slider maps onto sigmoid contrast (1.15 at zero to 0.575 at +100, continuing to 0.2875 at +200), with display black held at zero: near-black tones open while pure black remains black. This replaces the trial's lifted display-black target, which created a grey floor. This range mapping is Emulsion policy, applied before creative looks. Legacy Blacks below zero use the black level of darktable's exposure module (`src/iop/exposure.c`, same commit, Copyright (C) 2009-2026 darktable developers)

### Tone equalizer, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/toneequal.c`, `src/common/eigf.h`, `src/common/luminance_mask.h` and `src/iop/choleski.h`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2018-2026 darktable developers. Copyright (C) 2019-2024 darktable developers (exposure-independent guided filter; Cholesky least squares). Copyright (C) 2019-2023 darktable developers (luminance mask)
- Ported to: `src/engine/toneequalizer.ts` (reference and band solving), `src/engine/shaders/stages/toneequalizer.glsl` and `src/engine/shaders/toneeqmask.frag.glsl`
- Changes: translated from C to TypeScript and GLSL. Only the euclidean RGB norm and the exposure-independent guided filter without quantization or contrast boost, with one iteration. The filter's local averages are computed on the GPU on a small fixed-size map with Emulsion's blur, and negative variance from rounding is clamped. The Highlights slider drives the upper bands in the shape of darktable's "compress shadows/highlights" presets (3:5:5:3 over -3 to 0 EV), with their exposure boost of -1.57 EV. Adaptive range selection, monotone curve fitting and negative Blacks endpoint offsets in `src/engine/adaptivetone.ts` are Emulsion policy, not upstream tone-equalizer algorithms. Positive Blacks uses the separately credited sigmoid port.

### Shadows (processing 3): darktable's tone equalizer bands on a local Laplacian base
- Used for: the Shadows slider's local lift of dark areas, before the look
- Ported to: `src/engine/shadowllf.ts` (reference), `src/engine/shadowmap.ts` and `src/engine/shaders/shadowmap.frag.glsl` (the base on the GPU, through the Clarity port's local Laplacian shaders), `stageLocalTone` in `src/engine/shaders/stages/toneequalizer.glsl`, and the map's log luminance in `src/engine/shaders/toneeqmask.frag.glsl`
- From darktable (commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773, release 5.6.2, GPL-3.0-or-later, see the tone equalizer and local contrast above): the tone equalizer's nine bands, band Gaussians, least-squares band factors and exposure boost (`src/iop/toneequal.c`); the local Laplacian filter and its curve (`src/common/locallaplacian.c`), with its own parameters set to smooth detail (shadows and highlights 1, detail -1, sigma 0.5) on its ten-level log grid as in our Clarity port
- Papers and standards: S. Paris, S. W. Hasinoff, J. Kautz, "Local Laplacian Filters", SIGGRAPH 2011 (detail smoothing); F. Durand, J. Dorsey, "Fast Bilateral Filtering for the Display of High-Dynamic-Range Images", SIGGRAPH 2002 (a gain read at an edge-aware base keeps texture); K. He, J. Sun, "Fast Guided Filter", 2015 (upsampling the base to the photo's edges); IEC 61966-2-1 (the sRGB transfer function, in whose encoded values the gain is applied)
- Changes: the band curve is read at the base, not at darktable's mask; the gain goes to sRGB-encoded RGB; the band range is ±3 EV instead of ±2; the band values at Shadows 100 and the slider's scale of them are measured choices. Each deviation and its evidence (a comparison of the open-source candidates against an agreed target, where no darktable mask setting reached it) is in the file header.

### Highlights (processing 3): darktable's tone equalizer bands on the same local Laplacian base
- Used for: the Highlights slider's local pull of bright areas (negative values), before the look
- Ported to: `src/engine/highlightllf.ts` (reference), sharing Shadows processing 3's base (`shadowllf.ts`, `shadowmap.ts`) and its stage, `stageLocalTone` in `src/engine/shaders/stages/toneequalizer.glsl`
- From darktable (commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773, release 5.6.2, GPL-3.0-or-later, see the tone equalizer above): the tone equalizer's nine bands, band Gaussians, least-squares band factors and exposure boost (`src/iop/toneequal.c`). Shadows and Highlights are one instance: their band values add and are solved together, as darktable solves one tone equalizer
- Papers: as for Shadows processing 3 (Paris, Hasinoff and Kautz 2011; Durand and Dorsey 2002; He and Sun 2015)
- Changes: the band curve is read at the shared base, not at darktable's mask, and the gain goes to sRGB-encoded RGB, as for Shadows. The band values at Highlights -100 (none below grey) and the slider's scale of them are measured choices against an agreed reference on four raws, where processing 2 pulled 4-6 times too hard, began 1.5 stops below grey and flattened local contrast; the curve's slope is kept at 0.3 or more. The pull eases off towards the photo's own white (its 99.5th percentile, from the existing analysis), and a small photo-wide pull, chosen by eye, is added for photos with more range than the print shows. Each deviation and its evidence is in the file header.

### Whites (processing 3): darktable's tone equalizer bands on the same local Laplacian base
- Used for: the Whites slider, both signs: raising or lowering the top stops, before the look
- Ported to: `src/engine/whitellf.ts` (reference), sharing Shadows and Highlights processing 3's base (`shadowllf.ts`, `shadowmap.ts`) and stage, `stageLocalTone` and `whiteKeepColour` in `src/engine/shaders/stages/toneequalizer.glsl`
- From darktable (commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773, release 5.6.2, GPL-3.0-or-later, see the tone equalizer and sigmoid above): the tone equalizer's nine bands, band Gaussians, least-squares band factors and exposure boost (`src/iop/toneequal.c`); the sigmoid and its inverse (`src/iop/sigmoid.c`) for keeping colour when raising. Shadows, Highlights and Whites are one instance: their band values add and are solved together, as darktable solves one tone equalizer
- Papers: as for Shadows processing 3 (Paris, Hasinoff and Kautz 2011; Durand and Dorsey 2002; He and Sun 2015)
- Changes: the band curve is read at the shared base, not at darktable's mask, and the gain goes to sRGB-encoded RGB, as for Shadows. The band values come from two templates over the level (raising and lowering), fitted against an agreed reference on four raws at ±50 and ±100, where processing 2 lowered the top 2-3 times too hard, was far from linear in the slider and raised saturation ×1.3-1.9 when raising. The templates sit at fixed levels (placing them relative to the photo's white fitted the reference three times worse), scale linearly with the slider, and read the level after Highlights' change; lowering falls at most 0.5 EV per band on top of the bands before it, so large bright areas keep their tonal order. Raising keeps each channel's ratio to luminance in the neutral print, handing back to the print's own roll-off as the brightest channel nears white (a soft gamut limit). Each deviation and its evidence is in the file header.

### Retouch (clone, heal, fill and blur, with wavelet scales), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/retouch.c`, `src/common/heal.c`, `src/common/dwt.c`, `src/common/bilateral.c`, `src/common/gaussian.c`, `src/develop/masks/circle.c` and `src/develop/masks/ellipse.c`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2017-2026 darktable developers (retouch, wavelet decomposition). Copyright (C) 2017-2024 darktable developers (heal). Copyright (C) 2016-2026 darktable developers (bilateral grid). Copyright (C) 2012-2026 darktable developers (gaussian). Copyright (C) 2013-2025 darktable developers (circle and ellipse masks)
- Method: heal.c is based on GIMP's healing tool by Jean-Yves Couleaud, after T. Georgiev, "Photoshop Healing Brush: a Tool for Seamless Cloning". dwt.c is based on GIMP's Wavelet Decompose plugin by Marco Rossini
- Ported to: `src/engine/heal.ts` (darktable's solver as `darktableHeal`, the reference), `src/engine/retouch.ts` (run on the CPU by `Engine.retouched`), `src/engine/dwt.ts`, `src/engine/bilateral.ts`, `src/film/retouch.ts`; checked against darktable's own heal.c by `tools/heal-reference`, and against its own bilateral.c, dwt.c (CPU path) and ellipse mask by `tools/retouch-reference`
- Changes: translated from C to TypeScript. Clone, heal, fill and blur (Gaussian and bilateral) with circle, ellipse and brush spots, wavelet scales with merging and a shown scale; no path shapes yet. Runs on the CPU over the rectangle the spots touch (plus the wavelets' reach), as darktable's heal does even on its OpenCL path. Placed before haze removal rather than after it (agreed deviation; a cloned patch is dehazed for where it lands). A brush's mask area is its strokes' bounding box. Region views conservatively grow the input rectangle to include complete Heal destinations, remote sources and earlier source dependencies, following `rt_compute_roi_in`; forms remain in their original order. Wavelet retouch still uses the whole source. Fill leaves alpha alone; a shown scale always uses auto levels; the wavelet step follows the OpenCL path at reduced previews (all three listed in `src/engine/retouch.ts` for Oli to confirm). Heal solves heal.c's equation and boundary (including the zero-difference right edge its red/black layout gives an odd-width rectangle) to convergence with a multigrid-preconditioned conjugate gradient solver instead of at most `max_heal_iter` (2000) SOR sweeps (agreed deviation, #31; see "Heal solver" under Methods from published work)

### Remove crop planning (Remove spots), from IOPaint
- Upstream: https://github.com/Sanster/IOPaint (formerly Lama Cleaner), `iopaint/model/base.py` (`InpaintModel.__call__` with `HDStrategy.CROP`, `_crop_box`), `iopaint/helper.py` (`boxes_from_mask`) and `iopaint/schema.py` (`InpaintRequest` defaults), commit 61a759fb3f332bacdce8b2813f4837495c9b86e0
- Licence: Apache-2.0
- Copyright: no copyright line in the upstream source; `setup.py` names the author as PanicByte (Sanster)
- Ported to: `src/engine/remove.ts`, used by the Remove branch of `src/engine/retouch.ts`
- Changes: translated from Python to TypeScript. IOPaint's defaults for LaMa: the crop strategy, used when the photo's longer side is over 800 pixels (`hd_strategy_crop_trigger_size`), otherwise the whole photo; 128 pixels of margin around the mask's box (`hd_strategy_crop_margin`), moved inward at the photo's edges; no dilation (IOPaint dilates only when the person presses Expand). Deviations: the model fills every pixel the spot touches (over 0 of 255) rather than IOPaint's threshold of 127, because the spot is blended across its whole feather and at 127 the outer feather would mix in the model's resampled copy of pixels it was told to keep. One box per spot, which equals IOPaint's one per contour, since a spot's shape is one connected area. The crop is planned on the full-size photo and resized to the ONNX export's fixed 512 × 512 (a triangle filter, antialiased where IOPaint's RESIZE strategy uses cv2's INTER_CUBIC, which aliases when shrinking; the mask by every cell a masked pixel touches, so the model fills every cell the blend reads) instead of IOPaint's padding to a multiple of 8, and the patch is resized back and blended by the spot's feather and opacity. The model sees 8-bit sRGB from the retouch step's linear Rec.2020 through a fixed encode, and the patch is decoded the same way. The preview feeds the model when the crop spans 512 preview pixels on its shorter side, otherwise the full size

### LaMa native inference and fidelity tooling
- Upstream: https://github.com/advimman/lama, `saicinpainting/training/modules/ffc.py` and `saicinpainting/training/trainers/default.py`, commit 786f5936b27fb3dacd2b1ad799e4de968ea697e7; Carve's export implementation https://github.com/Carve-Photos/lama, commit f5fb39a18022c34a71bf9a47a6ec393c804b49ca
- Licence: Apache-2.0 (code and model cards). Copyright [2021] Samsung Research
- Method: Roman Suvorov et al., “Resolution-robust Large Mask Inpainting with Fourier Convolutions,” WACV 2022. Carve export: Nikita Selin and Carve.Photos Team
- Used by: `tools/inpaint/compare.py`, which imports the original generator unchanged and repeats the inference-only mask concatenation/composition from `DefaultInpaintingTrainingModule.forward`; no training, losses or refinement. The reference output is scaled/clipped to match Carve's ONNX wrapper. Carve's custom Fourier implementation is not used in the PyTorch reference. `src-tauri/src/inpaint.rs` packs RGBA8 crops/masks for that ONNX graph and validates/rounds its already-composited output. Full Apache-2.0 text is in `tools/inpaint/licenses/LaMa-APACHE-2.0.txt`
- Assets: not bundled. Remove downloads `lama_fp32.onnx` on request through `src-tauri/src/inpaint_commands.rs`, from Carve/LaMa-ONNX revision c3c0c9e468934d62e79c329e35d82dd09ff8c444, SHA-256 1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6. The development-only reference archive is from smartywu/big-lama revision 05cb2be7f8dbe6ca7c6e78f4fc827a4b2baaa4a9, SHA-256 f1b358ca24093b93a106183b98a3dea6e8ed09f3b43ea7251eb2c81e7b4575f6
- Training data: Big-LaMa uses Places2 Challenge. The current official Places legacy dataset access terms restrict the images to research/reproducing/comparing algorithms. The model cards declare Apache-2.0; the inspected sources do not expressly resolve whether dataset terms attach to these weights. See `docs/research/lama-model-sources.md` for primary links and the provenance limits

### MI-GAN fast-model experiment
- Upstream: https://github.com/Picsart-AI-Research/MI-GAN, `lib/model_zoo/migan_inference.py`, `scripts/demo.py`, `scripts/export_inference_model.py`, commit 2b793c5ece43f4253e32d4afc257120a5deed6f5
- Licence: MIT for code and released weights. Copyright (c) 2024 Picsart AI Research (PAIR). Full permission/warranty notice preserved in `tools/inpaint/licenses/MI-GAN-MIT.txt` and downloaded beside the development weights
- Method: Andranik Sargsyan, Shant Navasardyan, Xingqian Xu and Humphrey Shi, “MI-GAN: A Simple Baseline for Image Inpainting on Mobile Devices,” ICCV 2023
- Used by: `tools/inpaint/migan.py`. Imports the original inference generator unchanged, loads the released `.pt` state strictly, and exports the same static 512 core as the official export script. The caller uses upstream's known-mask channel and RGB normalization, then denormalizes/clamps/composites. The published all-in-one pipeline's second crop and blend are not included in this core experiment
- Assets: development-only, not installed or bundled by the app. Source and checkpoint hashes, release URLs and local ONNX hash are in `docs/research/migan-fidelity.json`. The checkpoint hash was computed from the author's linked Google Drive release, not independently published. This is a candidate model, not a replacement for LaMa in saved Remove spots
- Training: Places2, distilled with a Co-Mod-GAN teacher. Explicit MIT weight licensing and remaining training-data provenance are documented with primary links in `docs/research/migan-model-sources.md`

### Haze removal, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/hazeremoval.c`, `src/common/guided_filter.c` and `src/common/box_filters.cc`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2017-2025 darktable developers. Copyright (C) 2017-2026 darktable developers (guided filter, box filters)
- Method: K. He, J. Sun and X. Tang, "Single Image Haze Removal Using Dark Channel Prior", IEEE TPAMI 33(12), 2011, and "Guided Image Filtering", ECCV 2010
- Ported to: `src/engine/dehaze.ts` (reference), `src/engine/shaders/dehaze.frag.glsl`, `src/engine/shaders/dehazegf.frag.glsl` and `src/engine/shaders/stages/dehaze.glsl`
- Changes: translated from C to TypeScript and GLSL. The ambient light and maximum depth are always measured on a copy of at most 1280 px across, as darktable's darkroom takes them from its preview pipe; the quick select is an exact order statistic; box means are summed directly over each window

### Local laplacian filter and local contrast, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/common/locallaplacian.c` and the "clarity" preset of `src/iop/bilat.c`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2). The method is Paris, Hasinoff and Kautz, "Local Laplacian Filters: Edge-aware Image Processing with a Laplacian Pyramid" (SIGGRAPH 2011), in the fast form of Aubry et al., "Fast Local Laplacian Filters" (ACM TOG 2014)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2016-2026 darktable developers.
- Ported to: `src/engine/locallaplacian.ts` (reference), `src/engine/shaders/llcurve.frag.glsl`, `llreduce.frag.glsl`, `llcollapse.frag.glsl`, `llboundary.frag.glsl` and `src/engine/shaders/stages/clarity.glsl`
- Changes: translated from C to TypeScript and GLSL. Pyramid borders clamp to the edge at every level rather than padding the input by replication; the pyramids are half floats on the GPU; Lab is relative to D65. Runs on CIE lightness after the tone curve, as darktable's local contrast module does. The Clarity slider goes from no change to darktable's clarity preset at +100 (detail 0.33, shadows and highlights 0, mid-tone range 0.5); below zero only the detail goes negative. Region views use four fine levels and the upstream helper’s boundary-mode coarse output interpolation from per-instance preview pyramids, with explicit halo pixels instead of LL_FILL preview padding. This is a preview approximation to whole-image mode 0; the pinned `bilat.c` does not itself enable boundary mode. Export keeps the full pyramid. Trial deviation (Oli, 2026-11-03, "option B" part 2, off by default, the same switch as Texture's: "Texture and Clarity before Exposure (trial)", `Engine.detailOrder = 'log'`): the same filter, curve and preset run on the log lightness Texture uses (`src/engine/detaillog.ts`), after Texture's change and before Exposure, on darktable's 0-1 scale (L* / 100 at mid grey). That lightness runs past [0, 1], so darktable's six brightness levels are extended at the same spacing by three below and one above (`LOG_GAMMAS`; Oli: "more levels, same spacing") and the input is clamped to the range they cover (-0.5 to 7/6: L* 1.5 to two stops over white, before Exposure); the change is applied back as a ratio of luminance in scene light, after the colour stages and before the camera profile and the film's curve, where darktable's order applies it to L* after the tone curve. Why: Exposure and every stage up to the print then no longer remake the pyramids (at 100%, Exposure with Texture, Clarity and Dehaze on 31–33 → 15 ms a frame; with Clarity alone 27 → 16 ms). Cost: ten pyramids instead of six, so a Clarity drag itself is a little slower (about 30 → 36 ms a frame at 100%). Measured against darktable's order on three of Oli's photos at Clarity 50: the orders differ by about as much as Clarity's own change (mean 1.2–2.5/255 against 1.8–3.7/255; 99% within 4–10/255, worst 13–30/255): the log order is stronger in deep shadows and gentler in bright highlights. Masked instances move to the same domain but still follow Exposure (their masks read the exposed pixel)

### Contrast equalizer, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/atrous.c`, `src/common/eaw.c` and `src/common/curve_tools.c` (Catmull-Rom curves), commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2010-2026 darktable developers. Copyright (C) 2017-2024 darktable developers (edge-avoiding wavelets). Copyright (C) 2011-2022 darktable developers (curve tools)
- Ported to: `src/engine/equalizer.ts` (reference and scales), `src/engine/lab.ts`, `src/engine/shaders/eq.frag.glsl`, `src/engine/shaders/stages/texture.glsl` and `src/engine/shaders/stages/lab.glsl`
- Changes: translated from C to TypeScript and GLSL. Lightness only, as the "sharpen" preset it uses leaves colour alone, and without noise thresholds, which the preset sets to zero; Lab relative to D65. The Texture slider is darktable's mix control on the "sharpen" preset (slider / 100: no change at 0, the preset at +100, its mirror at -100). The highlight extraction for halation and glow does not see it. Approved region-preview deviation (Oli, 2026-11-02): compute bands with spacing ≤32 full-resolution pixels locally, add broader changes from the preview at whole-photo coordinates; preserve whole-photo scale counts, upstream boosts and per-instance masks. Exports compute all bands at their full source size The passes keep each band's detail summed by its boost's two terms in the mix (boost - 1 = a·mix + c·mix², exact for the preset, whose sharpness curve is flat), so the amount is applied after the decomposition: the same sum darktable's synthesis makes, regrouped (GPU against the reference within 1.3e-5 L*). Trial deviation (Oli, 2026-11-03, "option B", off by default: the Detail section's "Texture before Exposure (trial)", `Engine.detailOrder = 'log'`): the same filter, preset and mix run on a log lightness taken before Exposure (`src/engine/detaillog.ts`, `stages/detaillog.glsl`: L* at mid grey, 15.25 per stop, a 2^-12 shadow floor) and the change is applied back as a ratio of luminance, which in L* is the change times the pixel's own L* per stop, as darktable's L* detail is to first order. Why: Exposure, the tone equalizer and the later stages then no longer remake the decomposition (at 100%, Exposure with Texture on 34–43 → 16 ms a frame). Measured against darktable's order on three of Oli's photos at Texture 50: a third of Texture's own change differs on average (mean 0.6–1.4/255, 99% within 3–6/255), the largest on hard high-contrast edges, where the edge weights see stops rather than L*. Masked instances move to the same domain but still follow Exposure (their masks read the exposed pixel).

### Capture sharpening, from RawTherapee
- Upstream: https://github.com/Beep6581/RawTherapee, `rtengine/capturesharpening.cc` (CaptureDeconvSharpening, calcRadiusBayer, calcRadiusXtrans, buildClipMaskBayer, buildClipMaskXtrans), `rtengine/rt_algo.cc` (buildBlendMask, calcContrastThreshold), `rtengine/boxblur.cc` (the deconvolution kernels) and `rtengine/rawimagesource.cc` (calculate_scale_mul), commit b2ee504c47e5e6d5e054395aa12bf1fe43bd1c3c
- Licence: GPL-3.0-or-later
- Copyright: Copyright (c) 2019 Ingo Weyrich (heckflosse67@gmx.de). Copyright (C) 2010 Emil Martinec <ejmartin@uchicago.edu> (blur kernels)
- Ported to: `src-tauri/src/capture.rs` (auto radius and clip mask from the raw mosaic, read through `native/raw_shim.cpp`), `src/engine/capture.ts` (reference: kernels, blend mask, auto contrast, deconvolution), `src/engine/shaders/cs.frag.glsl` and `tools/capture-wasm/kernel.rs` / `src/engine/capture.wasm` (compiled auto-contrast search)
- Compiled search: f32 GPU lightness is promoted to double. Block moments conservatively reject overlapping 40px candidates that cannot win; possible winners, near ties, eligibility boundaries, fine refinement and the threshold use the reference arithmetic and traversal order. There is no sampling or downscaling; the TypeScript search remains the fallback.
- Changes: translated from C++ to Rust, TypeScript and GLSL. One Richardson-Lucy deconvolution over the whole photo on the GPU, with RawTherapee's per-tile early stop applied to 32 px tiles, instead of each tile deconvolved separately; the blend mask's blur is an exact Gaussian rather than RawTherapee's recursive one; luminance and lightness come from the as-shot white-balanced camera RGB LibRaw decodes to, rebuilt on the GPU from the working space with the camera matrix; LibRaw's daylight multipliers stand in for RawTherapee's pre_mul. The Sharpening slider sets the iteration count (20, RawTherapee's default, at 100). The pre- and post-sharpening denoise options are not ported

### Monotone curve interpolation, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/common/curve_tools.c` (and node limits from `src/iop/rgbcurve.c`), commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2011-2022 darktable developers. Part of curve_tools.c is based on nikon_curve.c from UFRaw, Copyright 2004-2008 by Shawn Freeman, Udi Fuchs
- Ported to: `src/film/curve.ts`
- Changes: translated from C to TypeScript; only the monotone Hermite spline, sampled to floats rather than integers

### Illuminants and chromatic adaptation, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/common/illuminants.h` and `src/common/chromatic_adaptation.h`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2020-2024 darktable developers (illuminants). Copyright (C) 2020-2025 darktable developers (chromatic adaptation)
- Ported to: `src/engine/whitebalance.ts`, and the as-shot white point in `src-tauri/src/raw.rs` (from `WB_coeffs_to_illuminant_xy`)
- Changes: translated from C to TypeScript and Rust. CAT16 with full adaptation between two whites in Rec.2020 rather than to D65 or D50; the as-shot white is not adapted to D50, as Emulsion works in D65. Tint moves the white towards green for positive values so the image turns magenta, as in Lightroom (the opposite sign to `blackbody_xy_to_tinted_xy`). Added a numeric inverse from a white point to temperature and tint, and solving the white that makes a sample neutral

### 3D lookup tables (lut3d), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/lut3d.c`, commit f38e304ce78e4332cc4528443e242dcd815c45a2
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2019-2026 darktable developers. (Its tetrahedral interpolation is credited upstream to OpenColorIO.)
- Ported to: `src/engine/lut3d.ts` (readers and reference) and `src/engine/shaders/stages/lut.glsl`
- Changes: translated from C to TypeScript and GLSL. The .cube, .3dl and Hald CLUT readers and tetrahedral interpolation only (no trilinear or pyramid, no compressed .gmz). Every LUT is applied to the sRGB display image of the original (the scene through Emulsion's neutral curve) instead of in a chosen colour space within the scene-referred pipe; Hald images are read through the browser, so at 8 bits

### Blacks (Exposure Black and Shadow compression), from RawTherapee
- Upstream: https://github.com/RawTherapee/RawTherapee, `rtengine/curves.h` (basel, baseu, cupper, clower, clower2, simplebasecurve), `rtengine/curves.cc` (CurveFactory::complexCurve's shadow curve) and `rtengine/improcfun.cc` (shadowToneCurve), commit 3458b9a1813f26b99c8dcf22aad7cc24deffdbae
- Licence: GPL-3.0-or-later
- Copyright: Copyright (c) 2004-2010 Gabor Horvath <hgabor@rawtherapee.com>
- Ported to: `src/engine/blacks.ts` (reference) and `src/engine/shaders/stages/blacks.glsl`
- Changes: translated from C++ to TypeScript and GLSL. The curve is evaluated per pixel rather than from a 65536-entry table, with the same clamps. Shadow compression is fixed at upstream's default 50. Runs on Emulsion's linear print (white at 1) after the neutral sigmoid, rather than before RawTherapee's own tone curve. The Blacks slider maps to Black / 65535 as 0.122·(|amount|/100)^2.5 below zero and −0.103·amount/100 above

### Sharpening (unsharp mask), from RawTherapee
- Upstream: https://github.com/Beep6581/RawTherapee, `rtengine/ipsharpen.cc` (ImProcFunctions::sharpening), `rtengine/params/threshold.h` (Threshold::multiply), `rtengine/gauss.cc` (gaussianBlur's small-sigma rules) and `rtengine/rt_algo.cc` (buildBlendMask), commit b2ee504c47e5e6d5e054395aa12bf1fe43bd1c3c
- Licence: GPL-3.0-or-later
- Copyright: Copyright (c) 2004-2010 Gabor Horvath <hgabor@rawtherapee.com>
- Ported to: `src/engine/usm.ts` (reference), `src/engine/shaders/usm.frag.glsl` and `src/engine/shaders/stages/usm.glsl`
- Changes: translated from C++ to TypeScript and GLSL. The unsharp mask only, with RawTherapee's defaults for what is not exposed: threshold (20, 80, 2000, 1200), no edges-only, no halo control, no blur of flat areas. Gaussians from sigma 0.6 up are exact rather than recursive, and borders clamp. Runs on CIE lightness (relative to D65) of the finished print, before grain. Sliders: Sharpening 0-100 is RawTherapee's amount / 10, Radius is its radius. Edits saved before `sharpenVersion` 2 also keep its contrast mask, Masking 0-100 being its contrast threshold / 2; newer ones use the mask below

### Sharpening's Masking (soft threshold), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/sharpen.c` (the threshold in process()), commit 45980b69bf45617097508ffc25bb575b0199b0e1
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2009-2026 darktable developers
- Ported to: `src/engine/usm.ts` (neighbourhoodMask) and `src/engine/shaders/usm.frag.glsl` (modes 3 and 4)
- Changes: translated from C to TypeScript and GLSL. **Deviation:** the threshold is weighed against the RMS detail in a 2 px Gaussian window instead of each pixel alone: the windowed group-lasso shrinkage of M. Kowalski, K. Siedenburg and M. Dörfler, "Social Sparsity! Neighborhood Systems Enrich Structured Shrinkage Operators", IEEE Transactions on Signal Processing 61(10), 2013, our own implementation of the published operator. Evidence: against measured exports, the per-pixel threshold left twice the error on photographs ([sharpening-masking.md](docs/research/sharpening-masking.md)). Masking 0-100 is a threshold of 0 to 4.2 L*, the one fitted value. Only edits saved by 0.4.0 (`sharpenVersion` 2) use it; newer ones use the edge mask below

### Sharpening's Masking (edge mask), from published methods
- Sources: J. Lee, R. Haralick and L. Shapiro, "Morphologic Edge Detection", IEEE Journal of Robotics and Automation 3(2), 1987, and J.-F. Rivest, P. Soille and S. Beucher, "Morphological gradients", Journal of Electronic Imaging 2(4), 1993 (the gradient: largest minus smallest value in 3 x 3 pixels of a blurred image); P. Perona and J. Malik, "Scale-space and edge detection using anisotropic diffusion", IEEE Transactions on Pattern Analysis and Machine Intelligence 12(7), 1990 (the edge function 1 - exp(-(g / K)^2)); IEC 61966-2-1 (the brightness encoding)
- Implemented in: `src/engine/usm.ts` (edgeMask) and `src/engine/shaders/usm.frag.glsl` (modes 5 to 9), our own code from the papers
- **Deviation** from darktable's threshold and RawTherapee's contrast mask, from `sharpenVersion` 3. Evidence: against measured exports of a second reference raw developer, darktable's threshold over a neighbourhood missed by a p95 of up to 5.6 L* on photographs and RawTherapee's mask by about 1.2 at its best, against 0.35 to 0.65 for this ([sharpening-masking.md](docs/research/sharpening-masking.md)). Three fitted values: the 1.2 px blur before and after the gradient, and two for the slider's curve to K

### Vignette (post-crop vignetting), from RawTherapee
- Upstream: https://github.com/RawTherapee/RawTherapee, `rtengine/iptransform.cc` (calcPCVignetteParams, calcPCVignetteFactor), commit 64c2d90a3248c7ad41842d9162368858b61aac6a
- Licence: GPL-3.0-or-later
- Copyright: Copyright (c) 2004-2010 Gabor Horvath <hgabor@rawtherapee.com>
- Ported to: `src/engine/vignette.ts` (reference), `src/engine/shaders/stages/lens.glsl`; `tools/vignette-reference/generate.sh` builds the upstream functions unmodified for the test fixture
- Changes: translated from C++ to TypeScript and GLSL. Roundness at RawTherapee's default 50, with both the darkening and brightening branches (the super-ellipse and circle branches and the fade-out outside the crop box are not ported). Feather at RawTherapee's default 50. Applied to scene-linear working RGB before the film, fitted to the crop through the inverse of the frame map. Slider: Amount -100 to 100 is strength -3 to 3 EV (RawTherapee's range is -6 to 6), negative brightening the corners

### Color equalizer, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/colorequal.c`, `src/common/darktable_ucs_22_helpers.h` (gamut_map_HSB), `src/common/math.h` (scharr_gradient) and `src/iop/choleski.h` (pseudo_solve), commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2022-2026 darktable developers.
- Ported to: `src/engine/colorequal.ts` (reference), `src/engine/shaders/ce.frag.glsl` and `src/engine/shaders/stages/colorequal.glsl`
- Changes: translated from C to TypeScript and GLSL. The port uses darktable's defaults for the options Emulsion does not expose. Gaussian means are exact rather than recursive, borders clamp, and the saturation weight uses the logistic directly. Emulsion maps HSL slider travel onto darktable's node parameters. New edits use neighboring hue weights blended between sRGB reference swatches transformed to darktable UCS, narrower Hue travel, a positive Saturation taper near the working gamut boundary, and a midtone-weighted Brightness offset in perceptually encoded Rec.2020. The adjustments were compared against 16-bit chart exports from Capture One Basic. Older edits and looks retain their original adjustment. See [the measurement](docs/research/hsl-response.md). The equalizer runs in scene light after Texture and before colour balance, as in darktable's order.


### Embedded lens correction, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/lens.cc` (`_init_coeffs_md_v2`, `_interpolate_linear_spline`, `_process_md`), `src/common/exif.cc`, `src/common/dng_opcode.c`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2019-2026 darktable developers (lens); Copyright (C) 2009-2026 darktable developers (EXIF); Copyright (C) 2011-2023 darktable developers (DNG opcodes)
- Ported to: `src-tauri/src/lens.rs`, `src/engine/lenscorrection.ts`, `src/engine/shaders/lenscorrect.frag.glsl`
- Changes: bounded TIFF/maker-note reader in Rust instead of Exiv2. Metadata v2 radial spline construction and autoscaling in TypeScript; source-space vignette correction and bilinear channel resampling in a cached GPU pass before downstream processing. Pixel centre transformed to match already-oriented RAWs. Camera channels are reconstructed using the decoder matrices before CA; signed working values are retained until correction. Only centred, radial DNG WarpRectilinear/FixVignetteRadial supported; noncentral/tangential and unsupported mandatory opcodes are flagged. DNG exposes a combined warp switch and strength, as upstream's model combines distortion and colour alignment. No lensfun or Adobe LCP implementation in this layer.
- Agreed extension (2026-11-20): Sony vignette tables use their own validated active count and the upstream `(i + 0.5)/(count - 1)` knot convention, independently of the geometry/CA count. This accepts the ZV-1's 11-point geometry/CA and 16-point vignette data, which the pinned upstream reader rejects. The correction formulas and geometry autoscale are unchanged; matching-count profiles retain the upstream result.
- Panasonic RW2 distortion (2026-11-22): `src/common/exif.cc` (DistortionInfo, 0x0119) and the `CORRECTION_TYPE_PANASONIC` branch of `_init_coeffs_md_v2` at commit 47c223703e8b9e480c5821f669ee9b8feb79ca37 ("Add Panasonic RW2 embedded lens distortion correction", Andrii Ryzhkov), newer than the commit above. Distortion only, as upstream; its inversion keeps upstream's two fixed-point steps. Read only from an RW2/RWL's own directories (TIFF signature 0x55), where 0x0119 is Panasonic's; upstream's `Exif.Image.0xf119` fallback belongs to its own TIFF/DNG export round trip and is not read.

### Drawn and parametric masks (gradient, ellipse, brush, groups, blendif) and mask blending, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/develop/masks/gradient.c` (`_gradient_get_mask_roi`), `src/develop/masks/ellipse.c` (`_ellipse_get_mask_roi`, `_fill_mask`), `src/develop/masks/brush.c` (`_brush_ramer_douglas_peucker`, `_brush_point_line_distance2`, `_brush_catmull_to_bezier`, `_brush_init_ctrl_points`, `_brush_get_XY`, `_brush_points_recurs`, `_brush_falloff_roi`), `src/develop/masks/group.c` (`_group_get_mask_roi`, `_combine_masks_union`, `_intersect`, `_difference`, `_sum`, `_exclusion`), `src/develop/blend.c` (global opacity, `dt_develop_blendif_process_parameters`), `src/develop/blends/blendif_rgb_jzczhz.c` (`_blendif_compute_factor`, `_blendif_jzczhz`, the exclusive mask combination, `_blend_normal`), `src/common/colorspaces_inline_conversions.h` (`dt_XYZ_2_JzAzBz`, `dt_JzAzBz_2_JzCzhz`) and `src/develop/blend_gui.c` (channel scales, slider colour stops and the "set values" picker, `blend_color_picker_apply`), `src/common/color_picker.c` (`_update_stats_4ch`), with defaults from `data/darktableconfig.xml.in`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2013-2025 darktable developers; Copyright (C) 2009-2026 darktable developers (colour space conversions); Copyright (C) 2011-2025 darktable developers (blend GUI)
- Ported to: `src/engine/masks.ts` and `src/engine/brush.ts` (references), `src/engine/shaders/stages/masks.glsl`, `src/engine/shaders/brush.vert.glsl` and `brush.frag.glsl` (with `src/engine/brushgpu.ts`); range bars in `src/ui/MaskRange.tsx`; shapes and editing in `src/film/masks.ts`, `src/film/maskgeometry.ts`, `src/ui/MaskOverlay.tsx`
- Changes: translated from C to TypeScript and GLSL. Shapes are evaluated exactly per pixel on the GPU rather than on darktable's interpolated grid and erf table; erf is Abramowitz and Stegun 7.1.26. A mask carries its own exposure and white balance (applied after the photo's exposure, as a masked darktable exposure instance with Emulsion's CAT16 white balance) and a colour balance rgb instance (after the photo's own), each blended normally at the mask's value. Shape editing follows Lightroom's gestures (drag a linear gradient from full to none, a radial from its centre) mapped onto darktable's parameters; brushes are rendered on the GPU as the largest falloff over the sampled spline's segments by distance (darktable stamps falloff lines from each sample to its border and arcs at the ends), into a half-float mask at most 3072 px long; strokes are simplified at darktable's medium smoothing. Ranges are darktable's RGB (scene) blendif on Jz, Cz and hz, evaluated at the mask's exposure instance's input (later instances reuse that mask, as a darktable raster mask), with the Jz and Cz boost factors fixed at +1 and +2 EV over darktable's default so the sliders span a photo. The range picker measures the photo as the picked mask's exposure instance sees it, through the develop pass, at most 512 px across the picked box

### Mask refinement (feathering, blur, mask tone curve), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/develop/blend.c` (`_get_post_operations`, `_get_required_w`, `_get_guide_weight`, `_get_feathering_eps`, `_develop_blend_process_feather`, `_develop_blend_process_mask_tone_curve`), `src/common/guided_filter.c` (`_guided_filter_tiling`, `guided_filter`), `src/common/box_filters.cc` (box mean) and `src/common/gaussian.c` (`_compute_gauss_params`, `dt_gaussian_blur`), commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2011-2026 darktable developers (blend); Copyright (C) 2017-2026 darktable developers (guided filter); Copyright (C) 2009-2024 darktable developers (box filters); Copyright (C) 2012-2026 darktable developers (Gaussian)
- Ported to: `src/engine/maskrefine.ts` (reference), `src/engine/shaders/maskrefine.frag.glsl` with `src/engine/maskrefinegpu.ts`
- Changes: translated from C to TypeScript. The guided filter runs untiled (darktable's tiles overlap by three windows, so the result is the same) with double-precision sums in place of Kahan-compensated floats; only the default guide (the module's input, after the blur) is ported. On the GPU the box means are differences of running sums (prefix sums in 32-bit floats), the recursive Gaussian is convolved with its own closed-form impulse response (the same filter), and the work is done at most 1536 px long, then stored in half floats in the mask stack. A mask is refined once, at its exposure instance, and its later instances reuse the result (darktable's raster mask)

### Automatic perspective correction, from RawTherapee and darktable
- Upstream: https://github.com/RawTherapee/RawTherapee, `rtengine/perspectivecorrection.cc`, `ashift_dt.c`, `ashift_lsd.c`, `ashift_nmsimplex.c`, `homogeneouscoordinates.h` and `homogeneouscoordinates.cc`, commit b2ee504c47e5e6d5e054395aa12bf1fe43bd1c3c
- Licences: GPL-3.0-or-later for the RawTherapee/darktable integration and camera model; AGPL-3.0-or-later for LSD 1.6 (text included in `src-tauri/vendor/rawtherapee-perspective/COPYING.AGPL-3.0`); Michael F. Hutt's original permission notice is preserved in `ashift_nmsimplex.c`.
- Copyright: Copyright (c) 2019 Alberto Griggio <alberto.griggio@gmail.com>. copyright (c) 2016 Ulrich Pegelow. Copyright (c) 2019 Lawrence Lee <billee@ucdavis.edu>. Copyright (c) 2007-2011 rafael grompone von gioi <grompone@gmail.com>. Copyright (c) 1997-2011 <Michael F. Hutt>.
- Ported to: `src-tauri/vendor/rawtherapee-perspective/`, headless adapter `src-tauri/native/perspective.cpp`, IPC boundary `src-tauri/src/perspective.rs`, TypeScript homography `src/engine/perspective.ts` and projective sampling in `develop.frag.glsl`.
- Changes: retain upstream LSD detection, Sobel enhancement, RANSAC rejection and camera-based Nelder-Mead fitting with upstream limits and constants. Initialize Sobel scratch buffers and the LSD inverse cache; replace constructor-managed cache allocation with portable static storage. Analyze a bounded 900px neutral display preview after Emulsion's lens corrections, without creative edits or crop; skip upstream's RAW gamma conversion because the preview is already display-encoded. Use camera 35mm-equivalent focal length where recorded, otherwise upstream's generic 28mm, with a manual override. Translate upstream's camera homography to TypeScript, center the corrected source center in Emulsion's fixed-size frame and optionally scale to fit valid pixels at the original aspect ratio. Compose with crop/straighten and use one projective lookup for preview, thumbnails, export, mask geometry and white-balance picking. Native and GPU references are checked independently. No manufacturer or camera-specific datasets are bundled.

## Methods from published work

Implemented from the papers, not from code.

### Heal solver: multigrid-preconditioned conjugate gradients
- Used for: solving darktable heal.c's Laplace equation for Heal spots to convergence at any spot size (#31: a GFX100 brush stroke at full size took 28 s with darktable's SOR and stopped unconverged)
- Ported to: `src/engine/heal.ts` (`heal`, `healLevels`, `healSolve`), `tools/heal-wasm/kernel.rs` (compiled with SIMD as `src/engine/heal.wasm`, identical pixels and steps to the TypeScript)
- Papers: P. Pérez, M. Gangnet, A. Blake, "Poisson Image Editing", SIGGRAPH 2003 (the equation); W. L. Briggs, V. E. Henson, S. F. McCormick, "A Multigrid Tutorial", 2nd ed., SIAM 2000 (red/black Gauss–Seidel V-cycles, bilinear cell-centred transfers); O. Tatebe, "The multigrid preconditioned conjugate gradient method", 1993 (the V-cycle as a symmetric preconditioner); A. McAdams, E. Sifakis, J. Teran, "A parallel multigrid Poisson solver for fluids simulation on large grids", SCA 2010 (coarsening an irregular domain, boundary smoothing); F. Gibou, R. Fedkiw, L.-T. Cheng, M. Kang, "A second-order-accurate symmetric discretization of the Poisson equation on irregular domains", J. Comput. Phys. 2002 (coarse cells' weights toward the mask's edge)
- Changes: none to the equation; it stops when a step changes no pixel by more than 1e-5 (linear light), typically after 7 steps whatever the spot's size

### Strand detail: steerable filters on a structure tensor
- Used for: AI Noise Reduction's Strand detail slider (NoiseTamer only), which brings back the texture in fur and hair that the denoiser smooths away, after the Amount blend and before capture sharpening
- Ported to: `src/engine/strands.ts` (reference), `src/engine/strandsgpu.ts` and `src/engine/shaders/strands.frag.glsl`
- Papers: W. T. Freeman, E. H. Adelson, "The design and use of steerable filters", IEEE PAMI 13(9), 1991 (second-derivative-of-Gaussian filters steered to any direction from three Hessian components); J. Bigun, G. H. Granlund, "Optimal orientation detection of linear symmetry", ICCV 1987 (the structure tensor); J. Weickert, "Coherence-enhancing diffusion filtering", IJCV 31, 1999 (its coherence)
- Changes: no open-source raw developer has this stage, so it deviates from porting one. The filter bank's seven scales are ours; its weights are the only fitted values, per ISO. Strength 1 (ISO 400–12800) is fitted so the denoised photo has the clean original's across- and along-strand band energy on fur, on photos with an OM-3's noise added. Strength 2 (ISO 200–12800) is a crisper look, fitted on real OM-3 photos of fur to the look of a commercial denoiser; none of its code, constants or formulas are used. ISOs between the fits interpolate in log ISO, outside them the nearest fit holds (strength 1 below ISO 400 unvalidated). Strength 1 restores the amount of strand texture, not its exact content: it lowers correlation with the clean original by about 0.02 and adds some false lines, so it is a look control. It is on at 1 when AI Noise Reduction starts on an OM-3 photo; strength 2 exaggerates across-strand contrast by 1.2–1.9×, so it is not the default

### Color blend mode, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/develop/blends/blendif_rgb_hsl.c` (`_blend_color`, `_CLAMP_XYZ`) and `src/common/colorspaces_inline_conversions.h` (`dt_RGB_2_HSL`, `dt_HSL_2_RGB`, `_dt_RGB_2_Hue`, `_dt_Hue_2_RGB`), commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2011-2024 darktable developers. Copyright (C) 2009-2026 darktable developers (colour space conversions)
- Ported to: `src/engine/blend.ts` (reference) and `src/engine/shaders/stages/lut.glsl`
- Changes: translated from C to TypeScript and GLSL; only the color mode, used as a look's LUT "Colour" blend with the look's Amount as the opacity. As darktable's RGB (display) blending does, it works on the pipe's linear RGB (Emulsion's Rec.2020), the input being the camera profile's print and the output the LUT's

### Grain, from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/iop/grain.c`, commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2010-2024 darktable developers.
- Ported to: `src/engine/grain.ts` (reference) and `src/engine/shaders/stages/grain.glsl`
- Changes: translated from C to TypeScript and GLSL (single precision on the GPU). The lightness channel only, darktable's default; the paper response evaluated directly rather than from its 128 × 128 table; a per-photo offset from Emulsion's seed rather than a hash of the file name modulo the view width; grain on the uncropped frame; Lab relative to D65. Size is darktable's coarseness in its ISO units, set from the stock's film speed and doubled per stop of push. Replaces Emulsion's earlier grain from the statistics of Newson et al.'s Boolean model

### Film grain, from Newson et al.'s Realistic Film Grain Rendering
- Upstream: A. Newson, N. Faraj, B. Galerne, J. Delon, "Realistic Film Grain Rendering", Image Processing On Line 7 (2017), pp. 165-183, https://www.ipol.im/pub/art/2017/192; the article's reference implementation `Film_grain_rendering_IPOL` (`src/film_grain_rendering.cpp` render_pixel and film_grain_rendering_pixel_wise, `src/pseudo_random_number_generator.cpp`), source archive SHA-256 `c368599ed44e9d6c73cc984d1cc85e557240f60491583822d035ddce2454746b` (IPOL publishes archives, not commits). Method: A. Newson, J. Delon, B. Galerne, "A Stochastic Film Grain Model for Resolution-Independent Rendering", Computer Graphics Forum 36 (2017)
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2017 Alasdair Newson, Noura Faraj, Bruno Galerne, Julie Delon
- Ported to: `src/engine/boolgrain.ts` (the reference's Monte Carlo renderer, kept as the yardstick), `src/engine/filmgrain.ts` (reference), `src/engine/filmgraingpu.ts` and `src/engine/shaders/filmgrain-common.glsl`, `filmgrain-print.glsl`, `filmgrain-bake.frag.glsl`, `filmgrain-pyramid.frag.glsl`, `filmgrain.frag.glsl`, `filmgrain-cells.frag.glsl`, `filmgrain-blur.frag.glsl`, `filmgrain-compose.frag.glsl`
- Changes: translated from C++ to TypeScript and GLSL. Agreed with Oli (docs/research/film-grain.md, film-grain-methods.md, film-grain-stocks.md): the Gaussian filter evaluated on a regular grid instead of 800 Monte Carlo points per pixel (measured closer to the converged model); the film baked as each point's threshold value (each cell's grains appear in order as the value rises), once, into a 16-bit tile in units of the grain radius, its cells a radius wide, each 256-radius block of the frame at its own random place on the tile; grains far smaller than a pixel integrated over quarter-pixel cells from the tile's blocks' covered shares at 32 values; zoomed out, the full size's filter followed by the app's Lanczos3 shrink, so a smaller view or export shows the full-size grain shrunk (the reference renders each size afresh through 0.8 output px); the model drawn as the negative and printed through a logistic paper curve (slope 1.8, maximum density 2.0, middle at negative density 0.95, after Stephenson and Saunders 2007; slides viewed directly with dark grains); the input the finished photo's display-encoded luma at the size shown, the render replacing it and keeping its colour; grains placed in the uncropped frame's full-resolution pixels; the Poisson intensity from the value directly; at most 64 grains a cell (the reference's cap of 10000 × the intensity makes a loop long enough to fault the GPU in the rare cell whose uniform draw is exactly 1); boolgrain.ts's Monte Carlo offsets from a seeded generator. Parameters from film stocks' published RMS granularity (Kodak, Fujifilm datasheets; Kodak colour negatives' Print Grain Index bridged through Portra 400 ≡ RMS 4; Ilford's as Kodak equivalents), turned into the radius whose discs give it (the Boolean model's density variance, Bayer 1964) and scaled to a lab scan (×2.44, ×1.3 for black and white, fitted to lab scans of Gold 200, Portra 400 and 800 and Tri-X); one typical film is rendered (Kodak UltraMax 400's granularity as scanned) at one spread of radii (0.3: at a fixed granularity the spread is not visible), always as a negative, and Amount 50 is that film at the chosen speed, 100 twice its grain; speed (×speed^0.35 from 400) and push (×1.15 a stop) scale its grain, which with grains far smaller than the filter is what a larger radius does, rather than drawing another film; the filter's deviation (the reference's filterSigma, 0.8 output px) is a size on the film, Softness, 5.75 µm by default (0.5 px of a 3,130 px lab scan), at least half a frame pixel, and zoomed in past 100% the full size's grain is shown enlarged; the change is split into its softening, the photo's own coverage filtered and printed, which fades in to 50, and its grain, the render printed less its expected print (from the model's variance, so the grain does not shift the tone, as a printer's exposure correction), which grows with Amount; a reshuffle moves the photo's seed. Colour grain follows IPOL section 5.2's independent channel simulations, using different seeded block offsets on the shared bake. Agreed with Oli (2026-11-27): only their chromatic residual is added to the existing luma grain (Emulsion's extension), scaled by the same Amount, with no per-channel retuning. Chroma contracts into gamut towards the monochrome result so its display luma is retained. Colour is built into Film grain; known monochrome looks and full desaturation use monochrome grain automatically. There is no separate colour control.

## Looks from community film simulation recipes

These looks are Fujifilm film simulation recipes: a recipe author's camera settings, put on one of Emulsion's Fuji
simulations with Emulsion's recipe controls (Highlight, Shadow, Color, Color Chrome Effect, Color Chrome FX Blue,
white balance and its shift, in the camera's own units), which are matched to what a Fujifilm
X-T30 II makes. The settings are the recipe authors' work; the looks and the controls are Emulsion's own. Each recipe
also carries its published Grain Effect, grain size, Clarity and Sharpness. Applying it sets the photo's detail sliders
through `fujiSliders` in `src/film/fujirecipe.ts`: Emulsion's own interpretation of those camera settings, using its
existing grain, local contrast and sharpening, rather than a measured reproduction of the camera's detail processing.
Dynamic range, noise reduction and exposure are left for the RAW developer to set on the photo. Any look can be opened
in the recipe editor and changed. Saved edits retain their own detail sliders and look snapshots; reapplying a built-in
recipe takes its current published defaults. Photos given the earlier versions of the first three looks (rev 1, matched LUTs in
`public/looks/emulsion-luts/`) keep those.

### Reggie's Portra, by Reggie Ballesteros
- Source: https://fujixweekly.com/2022/06/11/fujifilm-x-trans-iv-film-simulation-recipe-reggies-portra/ (published by Ritchie Roesch, Fuji X Weekly)
- Settings: Classic Chrome, Highlight −1, Shadow −1, Color +2, Color Chrome Effect Strong, Color Chrome FX Blue Weak, Grain Weak/Small, Clarity 0, Sharpness −2, white balance Auto R+2 B−4.
- Look: `emulsion-fuji-reggies-portra` in `src/film/emulsion-looks.json`

### Classic Cuban Neg, by Osan B (@osanbilgi)
- Source: https://www.fujirumors.com/this-recipe-is-taking-the-fujifilm-community-by-storm-classic-cuban-neg/
- Settings: Classic Negative, Highlight −2, Shadow +1, Color +4, Grain Strong/Large, Clarity −4, Sharpness 0, Color Chrome Effect Strong, Color Chrome FX Blue Strong, white balance Auto R+4 B−5.
- Look: `emulsion-fuji-classic-cuban-neg`

### Leica X, by carlcruzsnaps
- Source: https://carlcruzsnaps.com/leica-x.html
- Settings: Classic Chrome, Highlight −1, Shadow 0, Color +4, Grain Off, Clarity 0, Sharpness 0, Color Chrome Effect Strong, Color Chrome FX Blue Strong, white balance Auto R+1 B−2. Made on an X-Trans V camera (X100VI).
- Look: `emulsion-fuji-leica-x`

### Fuji X Weekly recipes
Recipes for X-Trans IV cameras (X100V, X-Pro3, X-T4, X-S10, X-E4, X-T30 II) published on Fuji X Weekly
(https://fujixweekly.com/fujifilm-x-trans-iv-recipes/), most of them by Ritchie Roesch. Each look is named as the
recipe is, in the Fuji X Weekly folder (`emulsion-fxw-*` in `src/film/emulsion-looks.json`, with each recipe's
settings). One is renamed where a simulation has the same name: Eterna Bleach Bypass recipe.
Film and product names in the looks' names (Kodak, Kodachrome, Ektachrome, Ektar, Portra, Gold, Ultramax, Vision3,
Fujicolor, Superia, Natura, Agfa, CineStill, Ferrania, LomoChrome, GAF, Ilford, Kentmere and others) are trademarks of their owners, used
as the recipes' authors use them, to describe the look a recipe is after. Emulsion is not affiliated with or endorsed by
any of them.

- 1981 Kodak, by Ritchie Roesch: https://fujixweekly.com/2025/01/22/1981-kodak-fujifilm-x100v-x-trans-iv-film-simulation-recipe/
- Agfa Ultra 100, by Ritchie Roesch: https://fujixweekly.com/2022/02/14/fujifilm-x-pro3-x-trans-iv-film-simulation-recipe-agfa-ultra-100/
- Agfa Vista 100, by Ritchie Roesch: https://fujixweekly.com/2020/09/28/fujifilm-x100v-film-simulation-recipe-agfa-vista-100/
- AgfaChrome RS 100, by Ritchie Roesch: https://fujixweekly.com/2021/08/03/fujifilm-x-trans-iv-film-simulation-recipe-agfachrome-rs-100/
- Amanda's Classic Negative, by Amanda Roesch: https://fujixweekly.com/2021/01/27/snow-fun-with-fujifilm-x-t4-fujinon-90mm-new-film-simulation-recipe-amandas-classic-negative/
- Analog Gold, by Ritchie Roesch: https://fujixweekly.com/2022/09/27/fujifilm-x-e4-film-simulation-recipe-analog-gold/
- Arizona Analog, by Ritchie Roesch: https://fujixweekly.com/2022/08/02/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-arizona-analog/
- Bleach Bypass, by Ritchie Roesch: https://fujixweekly.com/2020/07/08/fujifilm-x100v-film-simulation-recipe-bleach-bypass/
- Bright Kodak, by Ritchie Roesch: https://fujixweekly.com/2022/06/10/fujifilm-x-trans-iv-film-simulation-recipe-bright-kodak/
- Chrome Slide, by Ritchie Roesch: https://fujixweekly.com/2022/10/31/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-chrome-slide/
- CineStill 50D, by Ritchie Roesch: https://fujixweekly.com/2022/04/20/fujifilm-x-trans-iv-film-simulation-recipe-cinestill-50d/
- Classic Color, by Ritchie Roesch: https://fujixweekly.com/2024/04/22/classic-color-fujifilm-x-t5-x-trans-v-and-x-e4-x-trans-iv-film-simulation-recipe/
- Color Negative 400, by Ritchie Roesch: https://fujixweekly.com/2021/01/04/fujifilm-x100v-film-simulation-recipe-color-negative-400/
- Creamy Color, by Immanuel Sander: https://fujixweekly.com/2021/02/23/fujifilm-x-trans-iv-film-simulation-recipe-creamy-color/
- Elite Chrome 200, by Ritchie Roesch: https://fujixweekly.com/2021/11/01/fujifilm-x-trans-iv-film-simulation-recipe-elite-chrome-200/
- Eterna Bleach Bypass recipe, by Ritchie Roesch: https://fujixweekly.com/2023/09/27/eterna-bleach-bypass-fujifilm-x-e4-x-trans-iv-film-simulation-recipe/
- Eterna Summer, by Ritchie Roesch: https://fujixweekly.com/2024/04/08/eterna-summer-fujifilm-x-trans-iv-x-trans-v-film-simulation-recipe/
- Expired ECN-2 100T, by Ritchie Roesch: https://fujixweekly.com/2024/02/01/expired-ecn-2-100t-fujifilm-x-trans-iv-x-trans-v-film-simulation-recipe/
- Faded Negative, by Ritchie Roesch: https://fujixweekly.com/2021/02/22/fujifilm-x100v-film-simulation-recipe-faded-negative/
- Ferrania Solaris FG 400, by Ritchie Roesch: https://fujixweekly.com/2021/11/05/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-ferrania-solaris-fg-400/
- Fujichrome Provia 100F, by Ritchie Roesch: https://fujixweekly.com/2022/10/05/fujifilm-x100v-x-trans-iv-film-simulation-recipe-fujichrome-provia-100f/
- Fujicolor 100 Gold, by Ritchie Roesch: https://fujixweekly.com/2022/11/29/fujifilm-x100v-x-trans-iv-film-simulation-recipe-fujicolor-100-gold/
- Fujicolor Analog, by Ritchie Roesch: https://fujixweekly.com/2022/08/17/fujifilm-x100v-x-trans-iv-film-simulation-recipe-fujicolor-analog/
- Fujicolor C200, by George Coady: https://fujixweekly.com/2021/05/13/fujifilm-x-trans-iv-film-simulation-recipe-fujicolor-c200/
- Fujicolor Natura 1600, by Ritchie Roesch: https://fujixweekly.com/2022/05/06/fujifilm-x-e4-film-simulation-recipe-fujicolor-natura-1600/
- Fujicolor Negative, by Ritchie Roesch: https://fujixweekly.com/2021/05/09/fujifilm-x100v-x-trans-iv-film-simulation-recipe-fujicolor-negative/
- Fujicolor NPH, by Ritchie Roesch: https://fujixweekly.com/2021/12/23/fujifilm-x-trans-iv-film-simulation-recipe-fujicolor-nph/
- Fujicolor NPS 160 Pulled, by Thomas Schwab: https://fujixweekly.com/2021/05/30/fujifilm-x-trans-iv-x-pro3-x100v-x-t4-x-s10-x-e4-film-simulation-recipe-fujicolor-nps-160-pulled/
- Fujicolor Pro 400H, by Ritchie Roesch: https://fujixweekly.com/2021/05/16/fujifilm-x100v-x-trans-iv-film-simulation-recipe-fujicolor-pro-400h/
- Fujicolor Reala 100, by Ritchie Roesch: https://fujixweekly.com/2020/06/20/fujifilm-x100v-film-simulation-recipe-fujicolor-reala-100/
- Fujicolor Superia 100, by Ritchie Roesch: https://fujixweekly.com/2020/06/09/fujifilm-x100v-film-simulation-recipe-fujicolor-superia-100/
- Fujicolor Superia 1600, by Ritchie Roesch: https://fujixweekly.com/2020/06/29/fujifilm-x100v-film-simulation-recipe-fujicolor-superia-1600/
- Fujicolor Superia 800, by Ritchie Roesch: https://fujixweekly.com/2020/07/27/fujifilm-x100v-film-simulation-recipe-fujicolor-superia-800/
- GAF 500, by Ritchie Roesch: https://fujixweekly.com/2022/09/01/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-gaf-500/
- Ilford HP5 Plus 400, by Ritchie Roesch: https://fujixweekly.com/2022/03/23/fujifilm-x-trans-iv-film-simulation-recipe-ilford-hp5-plus-400/
- Ilford Pan F Plus 50, by Ritchie Roesch, after Anders Lindborg's recipe: https://fujixweekly.com/2022/01/02/fujifilm-x100v-film-simulation-recipe-ilford-pan-f-plus-50/
- Kentmere Pan 400, by Dan Allen: https://fujixweekly.com/2024/03/15/kentmere-pan-400-fujifilm-x100v-x-trans-iv-v-film-simulation-recipe/
- Kodachrome 1, by Ritchie Roesch: https://fujixweekly.com/2020/09/14/fujifilm-x100v-film-simulation-recipe-kodachrome-1/
- Kodachrome 25, by Ritchie Roesch: https://fujixweekly.com/2021/11/30/fujifilm-x-e4-film-simulation-recipe-kodachrome-25/
- Kodachrome 64, by Ritchie Roesch: https://fujixweekly.com/2020/05/27/my-fujifilm-x100v-kodachrome-64-film-simulation-recipe/
- Kodachrome Blue, by Ritchie Roesch: https://fujixweekly.com/2025/05/19/kodachrome-blue-fujifilm-x-e4-x-trans-iv-film-simulation-recipe/
- Kodachrome II, by Thomas Schwab: https://fujixweekly.com/2021/04/05/two-fujifilm-x-trans-iv-film-simulation-recipes-kodachrome-ii/
- Kodak Brilliance, by Thomas Schwab: https://fujixweekly.com/2022/03/29/fujifilm-x-trans-iv-film-simulation-recipe-kodak-brilliance/
- Kodak Ektar 100, by Ritchie Roesch: https://fujixweekly.com/2020/08/10/fujifilm-x100v-film-simulation-recipe-kodak-ektar-100/
- Kodak Gold v2, by Anders Lindborg: https://fujixweekly.com/2022/01/18/fujifilm-x-trans-iv-film-simulation-recipe-kodak-gold-v2/
- Kodak High Definition Plus 200, by Ritchie Roesch: https://fujixweekly.com/2021/12/14/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-kodak-high-definition-plus-200/
- Kodak Max 800, by Ritchie Roesch: https://fujixweekly.com/2022/08/23/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-kodak-max-800/
- Kodak Portra 160, by Ritchie Roesch: https://fujixweekly.com/2023/10/15/kodak-portra-160-fujifilm-x100v-x-trans-iv-film-simulation-recipe/
- Kodak Portra 400, by Ritchie Roesch: https://fujixweekly.com/2020/06/10/fujifilm-x100v-film-simulation-kodak-portra-400/
- Kodak Portra 400 v2, by Ritchie Roesch: https://fujixweekly.com/2020/12/30/fujifilm-x100v-film-simulation-recipe-kodak-portra-400-v2/
- Kodak Portra 400 Warm, by Ritchie Roesch: https://fujixweekly.com/2021/07/06/fujifilm-x-trans-iv-film-simulation-recipe-kodak-portra-400-warm/
- Kodak Portra 800, by Ritchie Roesch: https://fujixweekly.com/2020/11/03/fujifilm-x100v-film-simulation-recipe-kodak-portra-800/
- Kodak Portra 800 v2, by Thomas Schwab: https://fujixweekly.com/2021/05/17/fujifilm-x-trans-iv-film-simulation-recipe-kodak-portra-800-v2/
- Kodak Portra 800 v3, by Ritchie Roesch: https://fujixweekly.com/2024/02/14/kodak-portra-800-v3-fujifilm-x-t5-x-trans-v-x-e4-x-trans-iv-film-simulation-recipe/
- Kodak Portra do Sol, by Gilson Teixeira: https://fujixweekly.com/2025/04/23/kodak-portra-do-sol-fujifilm-x-trans-iv-film-simulation-recipe/
- Kodak Ultramax 400, by Ritchie Roesch: https://fujixweekly.com/2020/08/09/fujifilm-x100v-film-simulation-recipe-kodak-ultramax-400/
- KodaNeg NC, by Ritchie Roesch: https://fujixweekly.com/2022/10/13/four-fujifilm-x-trans-iv-film-simulation-recipes-kodaneg-vc-nc/
- KodaNeg VC, by Ritchie Roesch: https://fujixweekly.com/2022/10/13/four-fujifilm-x-trans-iv-film-simulation-recipes-kodaneg-vc-nc/
- Low Key, by Ritchie Roesch: https://fujixweekly.com/2022/06/15/fujifilm-x-trans-iv-film-simulation-recipe-low-key/
- Magenta Negative, by Ritchie Roesch: https://fujixweekly.com/2023/08/21/magenta-negative-fujifilm-x-e4-x-trans-iv-film-simulation-recipe/
- McCurry Kodachrome, by Anders Lindborg and John Sevigny: https://fujixweekly.com/2024/01/25/mccurry-kodachrome-a-fujifilm-x-trans-iv-film-simulation-recipe/
- Monochrome Negative, by Ritchie Roesch: https://fujixweekly.com/2021/08/25/fujifilm-x100v-x-trans-iii-x-trans-iv-film-simulation-recipe-monochrome-negative/
- Muted Color, by Ritchie Roesch: https://fujixweekly.com/2021/10/18/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-muted-color/
- Nostalgia Color, by Ritchie Roesch: https://fujixweekly.com/2022/04/04/fujifilm-x-trans-iv-film-simulation-recipe-nostalgia-color/
- Nostalgic Negative, by Ritchie Roesch: https://fujixweekly.com/2021/02/07/new-nostalgic-negative-film-simulation-x-trans-iv-nostalgic-negative-recipe/
- Nostalgic Print, by Ritchie Roesch: https://fujixweekly.com/2022/06/28/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-nostalgic-print/
- Old Ektachrome, by Ritchie Roesch: https://fujixweekly.com/2022/03/05/fujifilm-x-pro3-x-trans-iv-film-simulation-recipe-old-ektachrome/
- Pacific Blues, by Ritchie Roesch: https://fujixweekly.com/2022/08/04/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-pacific-blues/
- Positive Film, by Ritchie Roesch: https://fujixweekly.com/2021/06/01/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-positive-film/
- PRO Negative 160C, by Ritchie Roesch: https://fujixweekly.com/2024/03/28/pro-negative-160c-film-simulation-recipe-for-fujifilm-x-trans-iv-x-trans-v/
- Pure Negative, by Thomas Schwab: https://fujixweekly.com/2022/07/21/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-pure-negative/
- SantaColor, by Ritchie Roesch: https://fujixweekly.com/2022/06/29/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-santacolor/
- September Summer, by Ritchie Roesch: https://fujixweekly.com/2022/09/26/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-september-summer/
- Silver Summer, by Ritchie Roesch: https://fujixweekly.com/2021/10/13/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-silver-summer/
- Standard Provia, by Ritchie Roesch: https://fujixweekly.com/2022/02/17/fujifilm-x-pro3-x-trans-iv-film-simulation-recipe-standard-provia/
- Superia Premium 400, by Ritchie Roesch: https://fujixweekly.com/2020/12/07/fujifilm-x100v-film-simulation-recipe-superia-premium-400/
- Superia Summer, by Ritchie Roesch: https://fujixweekly.com/2023/03/09/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-superia-summer/
- Superia Xtra 400, by Thomas Schwab: https://fujixweekly.com/2020/11/10/fujifilm-x100v-film-simulation-recipe-superia-xtra-400/
- The Rockwell, by Ritchie Roesch: https://fujixweekly.com/2020/07/18/fujifilm-x100v-film-simulation-recipe-the-rockwell-velvia/
- Timeless Negative, by Ritchie Roesch: https://fujixweekly.com/2022/12/15/fujifilm-x100v-x-trans-iv-film-simulation-recipe-timeless-negative/
- Vibrant Velvia, by Ritchie Roesch: https://fujixweekly.com/2022/05/15/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-vibrant-velvia/
- Vintage Analog, by Ritchie Roesch: https://fujixweekly.com/2022/09/07/fujifilm-x-e4-x-trans-iv-film-simulation-recipe-vintage-analog/
- Vintage Color, by Ritchie Roesch: https://fujixweekly.com/2022/01/27/fujifilm-x100v-x-trans-iv-film-simulation-recipe-vintage-color/
- Vintage Color v2, by Ritchie Roesch: https://fujixweekly.com/2022/02/07/fujifilm-x-pro3-x-trans-iv-film-simulation-recipe-vintage-color-v2/
- Vintage Eterna, by Ritchie Roesch: https://fujixweekly.com/2024/02/05/vintage-eterna-fujifilm-x-trans-v-x-trans-iv-x-h1-film-simulation-recipes/
- Vintage Negative, by Ritchie Roesch: https://fujixweekly.com/2021/11/30/fujifilm-x-trans-iv-film-simulation-recipe-vintage-negative/
- Vintage Print, by Ritchie Roesch: https://fujixweekly.com/2024/01/12/vintage-print-fujifilm-x-e4-x-trans-iv-film-simulation-recipe/
- Vintage Vibes, by Ritchie Roesch: https://fujixweekly.com/2021/04/21/fujifilm-x-trans-iv-film-simulation-recipe-vintage-vibes/

## Bundled libraries

### Halation and Glow (spektrafilm optics), from darktable and spektrafilm
- Upstream: https://github.com/darktable-org/darktable, `src/common/spektra_core.c`, `src/common/spektra_core.h` and `data/kernels/spektrafilm.cl`, commit c96cf1d0de8fff468e9eddee28621e91f83bdf1a; the named still/strong and still/weak halation presets from https://github.com/andreavolpato/spektrafilm, `src/spektrafilm/runtime/params_builder.py`, commit 3bb2c2d2801ff68b92019cf1dbcbb133d60832bc
- Licence: GPL-3.0-or-later (darktable); GPL-3.0 (spektrafilm)
- Copyright: Copyright (C) 2026 darktable developers. Film modeling by spektrafilm, © Andrea Volpato.
- Ported to: `src/engine/optics.ts` (plans, strength curve, mixes), `src/engine/opticsgpu.ts` and `src/engine/shaders/opticsmap.frag.glsl` (the blurred fields), `src/engine/shaders/stages/optics.glsl` (`stageOpticsScene`). Upstream C fixtures: `tools/optics-reference`, `src/engine/fixtures/optics.json`.
- Changes: translated from C/OpenCL to TypeScript and GLSL. Halation is stage 2 of `sf_halation` only (three film-base bounces, weights 4/7, 2/7, 1/7, first sigma 65 µm, per-channel renormalization; emulsion scatter off) with the still/weak strengths for new adjustments (v3), retaining still/strong for saved v2 edits; the 0–100 slider maps to upstream's 0–8 amount. Glow is one of darktable's four diffusion filter families (`SF_FAMILY_BPM`, `_GLIMMERGLASS`, `_PRO_MIST`, `_CINEBLOOM`, from spektrafilm's `model/diffusion.py` `_DIFFUSION_FILTER_SHAPES` / `_DIFFUSION_FAMILY_TOTAL_GAIN`): nine Gaussians each, with the family's group weights, gain and base halo warmth, user warmth 0, and darktable's strength curve times the family's gain; 0–100 maps to strength 0–2. Black Pro-Mist is the default and the only filter before the choice was added. Each family's plan is checked against the pinned C (`diffusionFamilies` in the fixture), and its impulse and step at 20 µm pixels stay within 1% of the halo's peak. Size (20–400%) is upstream's spatial scale on a 36 mm virtual frame. Diffusion runs before halation, as upstream. Approved deviations (Oli, 2026-11-10): (1) both run in Emulsion's scene-linear working RGB after the tone equalizer, independent of the Look, instead of on spectral film-layer exposures; (2) each component is a truncated (3σ) separable Gaussian on a box-downsampled pyramid level instead of darktable's FIR/Young–van Vliet/decimated blurs, with the fields made at most 2048 px on the long edge. Measured against the pinned upstream C on impulse and step patches at 20 µm and 6 µm pixels (`tools/browser-tests/optics.ts`): the halo stays within 3.2% of its peak at every pixel; impulse energy within 1%; step tails 3–7% short (the 3σ truncation). Edits saved with the original Halation or Glow active keep the original renderer (`halationVersion`/`glowVersion` absent) until the effect is set to 0 or its Size is changed. Saved v2 Halation also retains its still/strong coefficients until cleared or resized. A mask's Glow and Glow size are a second diffusion instance after the photo's optics, as darktable runs a module's masked instance: the same plan, strength curve and mix on its own input (the photo's optics and the earlier masks' Glow applied), with its own field made over the whole photo, blended normally by the mask's value (`stageMaskGlow` in `stages/masks.glsl`, `OpticsGpu.renderMasked`), so a bright area outside the mask still glows into it and the halo stops at the mask's edge.

### Film stage bake tool and film scatter (spektrafilm), from darktable and spektrafilm
- Upstream: https://github.com/darktable-org/darktable, `src/common/spektra_sim.c`, `src/common/spektra_sim.h`, `src/common/spektra_core.c`, `src/common/spektra_core.h`, `data/kernels/grain.h`, two functions of `src/common/gaussian.c` (`dt_gaussian_yvv_coeffs`, `dt_gaussian_kernel_1d`) and the coupler diffusion block of `src/iop/spektrafilm.c` `process()`, commit c247126f9a7a2c3cdfc0f675a7698c24710438ca; data pack 0.3.3 from https://github.com/darktable-org/darktable-spektrafilm, commit b15cfe18fb35ec15084f78c986b0ebc730338e6e
- Licence: GPL-3.0-or-later (darktable code); GPL-3.0 (spektrafilm); CC BY-SA 4.0 with the spektrafilm preamble (data pack and anything baked from it)
- Copyright: Copyright (C) 2012-2026 darktable developers. Film modeling powered by spektrafilm, © Andrea Volpato.
- Ported to: `tools/spektrabake/` (fetches the pinned sources and pack, compiles the engine unmodified with three small header shims, bakes lattices and renders references); `src/engine/film.ts` and `src/engine/shaders/stages/film.glsl` (the Film stage: `sf_sim_develop_corr`, `sf_sim_develop` and `interp_curve_uniform_f` translated to TypeScript and GLSL, between the baked lattices); `public/looks/film/*.film` (every film in pack 0.3.3: 20 films and Portra 800's measured push +1 and +2, CC BY-SA 4.0; the Spectral Film collection); `src/engine/scatter.ts` (stage 1 of `sf_halation`, the in-emulsion scatter, with `dt_gaussian_kernel_1d`); `src/engine/filmdev.ts`, `src/engine/filmdevgpu.ts` and `src/engine/shaders/filmdev.frag.glsl` (Film softness and Film edges)
- Changes: the bake runs darktable's engine with the module's default parameters, except that it takes Emulsion's working space (linear Rec.2020, D65 white) through the engine's own Rec.2020 setters rather than darktable's D50-adapted working profile. It writes two 65³ lattices per stock: scene light (log2-shaped) to film log exposure, and film density to the print (sRGB-encoded linear Rec.2020), with the film's density curves applied exactly between them, as darktable's split of `sf_sim_develop_corr` and `sf_sim_develop` allows. Measured against the engine per pixel over 200,000 scene colours: mean 0.05 of an 8-bit step, worst 0.8–1.6. The scatter reference uses the direct Gaussian at every size (darktable switches to a Young–van Vliet recursion above 3 px). Film softness and Film edges (approved by Oli, 2026-11-27, as two controls for every look) act on the photo's light after retouch rather than inside the film's development; Film edges applies only the couplers' spatial part (the correction minus its spread) as a log exposure change per channel, solved on a film stock so its own per-pixel couplers land on darktable's result (within 1.3 8-bit steps of darktable's render on an edge fixture), and takes Portra 400's data under other looks; the spread's wide components run on a box-downsampled pyramid.

### Spectral Film scanner sharpening (spektrafilm), from darktable
- Upstream: https://github.com/darktable-org/darktable, `src/common/spektra_core.c` (`sf_unsharp_mask3`, the direct Gaussian of `_sf_blur`, `_sf_gauss_convolve_row`/`_cols`, `SF_GAUSS_MIN_SIGMA`), `src/common/gaussian.c` (`dt_gaussian_kernel_1d`) and `src/iop/spektrafilm.c` (`scan_usm_sigma`, `scan_usm_amount`, their defaults and the preview scale), commit c247126f9a7a2c3cdfc0f675a7698c24710438ca
- Licence: GPL-3.0-or-later
- Copyright: Copyright (C) 2012-2026 darktable developers. Film modeling powered by spektrafilm, © Andrea Volpato.
- Ported to: `src/engine/scanusm.ts`, `src/engine/shaders/scanusm.frag.glsl` and `src/engine/shaders/stages/film.glsl` (`stageFilmPrint`)
- Changes: translated from C to TypeScript and GLSL. The scanner's unsharp mask at darktable's defaults (σ 0.7 px times the source's scale, never past 1:1; amount 0.7; nothing below σ 0.3), on the linear scan, behind one on/off checkbox instead of darktable's radius and strength sliders; on when a stock is chosen, off in edits saved before it. The scan reaches it sRGB-encoded from Emulsion's baked film tables, so the change is added to it decoded and the result encoded again (linear below 0, so negatives pass unclamped, as upstream). It runs before Emulsion's own Whites, Blacks and Amount on the stock's print.

- Film version 2 tables (Oli, 2026-11-28): `public/looks/film/v2/` (`tools/spektrabake/bake-v2.mjs`) are baked by the same pinned engine with darktable's automatic scanner black/white correction for the five slide stocks, and at 97³ for Vision3 200T/500T. No film or paper curves are retuned.

### LibRaw 0.22.3
- Upstream: https://www.libraw.org/data/LibRaw-0.22.3.tar.gz (SHA-256 789f3c33466210a1a0907f747a97c715d21bbf4af712f257fcbbd90111b227e4)
- Licence: LGPL-2.1, chosen from LibRaw's LGPL-2.1 or CDDL-1.0 dual licence
- Copyright: Copyright (C) 2008-2025 LibRaw LLC (http://www.libraw.org, info@libraw.org). LibRaw uses code from dcraw.c, copyright 1997-2018 Dave Coffin, and the DCB demosaic and FBDD denoise, Copyright (C) 2010 Jacek Gozdz (BSD-like 3-clause)
- Location: `src-tauri/vendor/libraw`, with its `COPYRIGHT`, `LICENSE.LGPL` and `LICENSE.CDDL`
- Changes: `jxl_dng_load_raw_placeholder` in `src/decoders/dng.cpp` is filled in to decode DNG 1.7 JPEG XL tiles through Emulsion's `src-tauri/src/jxl.rs` (jxl-oxide) instead of the DNG SDK, storing samples as LibRaw's `adobe_copy_pixel` does, and `src/utils/decoder_info.cpp` no longer marks that loader unsupported. Both edits are marked "Emulsion:". Only the library sources (`src`, `libraw`, `internal`) are included; samples, build files and RawSpeed/DNG SDK integrations are left out. It is compiled into Emulsion by `src-tauri/build.rs`
- The OM-3 colour matrix in `src-tauri/src/raw.rs` is LibRaw's OM-1 entry from `src/tables/colordata.cpp`

### Adobe XMP Toolkit SDK (XMP sidecars, embedded XMP and export metadata)
- Upstream: https://github.com/adobe/XMP-Toolkit-SDK, compiled into Emulsion through the `xmp_toolkit` crate 1.12.1 (https://github.com/adobe/xmp-toolkit-rs), which vendors it
- Licence: BSD-3-Clause (the SDK, Copyright (c) 2020, Adobe. All rights reserved.); MIT OR Apache-2.0 (the crate)
- Used by: `src-tauri/src/xmp.rs`, to read and write `<name>.xmp` sidecars (Lightroom Classic's convention) and to read XMP embedded in photos; `src-tauri/src/export_meta.rs`, to read a photo's camera EXIF (as XMP) and to embed metadata in exported JPEG, TIFF and PNG files, where the SDK's handlers also write it as EXIF/TIFF tags and IPTC-IIM
- Changes: none. The SDK is what Lightroom and exiv2 build on; Emulsion only chooses which fields it reads and writes (`xmp:Rating`, `xmp:Label`, `dc:subject`, `lr:hierarchicalSubject`, the IPTC Core fields of Lightroom Classic's IPTC panel in `dc:`, `photoshop:`, `Iptc4xmpCore:` and `xmpRights:`, listed in `FIELDS` in `xmp.rs`, and `xmp:MetadataDate`)

### LLVM OpenMP runtime (macOS parallel RAW builds)
- Upstream: https://github.com/llvm/llvm-project/tree/main/openmp
- Licence: Apache-2.0 WITH LLVM-exception; full text in `src-tauri/vendor/openmp/LICENSE.TXT`
- Location: linked statically from the builder's `libomp` installation when available (tested with LLVM 23.1.4). No runtime binary is checked into this repository
- Changes: none. Enables LibRaw's existing OpenMP loops; the shim caps each decode at four threads. The RAW demosaic algorithm and quality settings are unchanged

### Local Fuji LUT conversion utility
- Input encoding specification: [FUJIFILM F-Log2 Data Sheet v1.1](https://dl.fujifilm-x.com/technical-data/F-Log2_DataSheet_E_Ver.1.1.pdf), section 2-3; F-Gamut primaries in section 3. The [GFX ETERNA White Paper v1.01](https://dl.fujifilm-x.com/support/lut/GFX_ETERNA_WhitePaper_260206_v101.pdf), page 13, recommends BT.709 / D65 / gamma 2.2 **monitor settings**; revision 1 incorrectly treated monitor gamma as the signal transfer. Revision 2 uses the standard Gamma Rec709 RGB profile for this photo adaptation.
- In: `tools/luts/bake-fuji.mjs` and `tools/luts/fuji-transform.ts`, a local conversion experiment, using the already credited darktable sigmoid inverse/tetrahedral references unchanged. Rec.709 decode translated from `src/common/colorspaces.c`, `_colorspaces_create_gamma_rec709_rgb_profile`, at darktable commit `20891f6c6fa7be995e5bf9dff9d1ee5062051773`, Copyright (C) 2010-2026 darktable developers, GPL-3.0-or-later; the profile’s piecewise parametric tone curve is evaluated directly, verified against native LittleCMS. No Fujifilm source code copied; the published encoding equation is implemented directly.
- User-supplied official LUTs and generated adaptations remain separately copyrighted assets; this tool’s GPL does not license them. No original/converted Fuji LUTs are bundled in the app or repository. See `docs/plans/lut-source-verification.md`.

## Bundled assets

### Geist typeface
- Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font)
- Licence: SIL Open Font License 1.1, bundled through `@fontsource-variable/geist`

### Lucide icons
- Source: https://lucide.dev, through `lucide-react` 1.66.0
- Licence: ISC, Copyright (c) 2026 Lucide Icons and Contributors

### t3mujinpack look pack
- Source: https://github.com/t3mujin/t3mujinpack, `haldcluts/`, commit 0b421f3e25209ed78253d1724a29cc6255c5e7fe; eight of its Hald CLUTs, unmodified
- Licence: MIT, Copyright (c) 2017 João Almeida (`public/looks/t3mujinpack/LICENSE.txt`)
- In: `public/looks/t3mujinpack/`


### G’MIC / Pat David film LUT collection
- Source: [YahiaAngelo/Film-Luts](https://github.com/YahiaAngelo/Film-Luts/tree/af957b631a304e6be94778b96cb3395de3438e9f), pinned at `af957b631a304e6be94778b96cb3395de3438e9f`; original [Pat David collection](https://patdavid.net/2015/03/film-emulation-in-rawtherapee/).
- Credits: Pat David; original collection also credits Pavlov Dmitry and Michael Ezra. G’MIC Cube conversion/distribution and YahiaAngelo repository.
- Asset licence: CC BY-SA 4.0 for the original film collection and its Cube adaptations; the repository’s MIT notice (copyright © 2024 Yahia) is retained separately. Asset terms remain separate from app code.
- Bundled: 121 unchanged 13-point `.cube` files in `public/looks/gmic-film/` (black & white, colour negative, newer and older negative); original collection README, repository README/MIT notice, full CC licence and source note accompany them. Colour slide and instant collections left out by choice; print and Fuji X-Trans III excluded pending provenance/input verification. File hashes in `src/film/lut-catalogue.json`.

## Main dependencies

These are used as libraries, not copied, and keep their own licences.

| Dependency | Licence |
| --- | --- |
| Tauri and its plugins | Apache-2.0 OR MIT |
| `image` crate | MIT OR Apache-2.0 |
| `jxl-oxide` (JPEG XL DNG tiles) | MIT OR Apache-2.0 |
| `moxcms` (embedded ICC profiles) | BSD-3-Clause OR Apache-2.0 |
| `rayon`, `half`, `serde`, `percent-encoding` | MIT OR Apache-2.0 |
| `walkdir` | Unlicense OR MIT |
| `natord` | MIT |
| `kamadak-exif`, `mutate_once` | BSD-2-Clause |
| `xmp_toolkit` (Adobe XMP Toolkit SDK, above) | MIT OR Apache-2.0; SDK BSD-3-Clause |
| `cc` (build only) | MIT OR Apache-2.0 |
| `blake3` | CC0-1.0 OR Apache-2.0 |
| `rusqlite` (library catalog), with SQLite compiled in | MIT; SQLite is in the public domain |
| React, React DOM | MIT |
| zustand | MIT |

## Trademarks

Film stock and scanner names (Kodak Portra, Gold, Ektar, Tri-X; Fujifilm Superia, Pro 400H, Frontier; CineStill; Ilford HP5; Noritsu; Epson) are trademarks of their owners. Emulsion's looks are approximations inspired by these products and are not affiliated with or endorsed by their makers.
