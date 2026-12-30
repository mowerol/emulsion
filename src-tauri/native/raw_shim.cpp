// SPDX-License-Identifier: GPL-3.0-or-later
// A narrow C interface over LibRaw for raw.rs. LibRaw white balances and demosaics
// (Bayer sensors with darktable's RCD, below); the colour conversion is left to Rust
// so it can be tested there.

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>

#include <ctime>
#include "cacorrect.h"
#include "libraw/libraw.h"

extern "C" void emu_rcd_demosaic(float *out, const float *in, int width, int height, uint32_t filters,
                                 float scaler);

// Full-size decodes demosaic 3-colour Bayer data with darktable's RCD (Ratio Corrected Demosaicing,
// vendor/darktable-demosaic, darktable's default) in place of LibRaw's AHD. Measured on OM-3 and ZV-1
// frames against ground truth binned from real mosaics, it beat AHD on every frame: about 0.8 dB less
// error, 6% less false colour, a third to half less invented high-frequency energy, and more fine
// texture kept, with every measured sample unchanged (maximum-detail research, Stage 2, 2026-12-14).
// It runs through LibRaw's own demosaic hook, so black, white balance, clipping and output stay LibRaw's.
// LibRaw calls the hook before making its own choice, so everything RCD doesn't cover keeps that choice
// (dcraw_process.cpp, quality 2 + !fuji_width): VNG for 4-colour and irregular patterns, PPG for Fuji
// SuperCCD. X-Trans has its own hook, left unset, and half-size previews have no demosaic step.
class EmuRaw : public LibRaw {
public:
  EmuRaw() : LibRaw(0) { callbacks.interpolate_bayer_cb = interpolate_bayer; }
  // Set when RCD's buffers could not be allocated; the decode then fails as out of memory.
  bool out_of_memory = false;

  // Call after unpack, before the mosaic is repaired or replaced. LibRaw takes the brightest value as
  // white when it is over three quarters of the listed white (adjust_maximum), so a denoised or repaired
  // mosaic, whose brightest value differs, came out up to a third darker or brighter than the file's
  // own. This reads that white from the file's mosaic, as raw2image_ex and adjust_maximum would, and
  // develops the changed mosaic with it.
  void keep_white() {
    libraw_decoder_info_t decoder;
    get_decoder_info(&decoder);
    libraw_colordata_t *saved = new (std::nothrow) libraw_colordata_t(imgdata.color);
    if (!saved || !imgdata.rawdata.raw_image) {
      delete saved;
      return;
    }
    adjust_bl();
    unsigned short black[4];
    for (int c = 0; c < 4; c++) black[c] = (unsigned short)imgdata.color.cblack[c];
    const unsigned listed = imgdata.color.maximum - imgdata.color.black;
    imgdata.color = *saved;
    delete saved;
    const libraw_image_sizes_t &s = imgdata.sizes;
    unsigned short brightest = 0;
    for (int row = 0; row < s.height && row + s.top_margin < s.raw_height; row++) {
      const unsigned short *line = imgdata.rawdata.raw_image + (size_t)(row + s.top_margin) * s.raw_pitch / 2 + s.left_margin;
      for (int col = 0; col < s.width && col + s.left_margin < s.raw_width; col++) {
        const unsigned short b = black[fcol(row, col)];
        if (line[col] > b && line[col] - b > brightest) brightest = line[col] - b;
      }
    }
    const bool lower = !(decoder.decoder_flags & LIBRAW_DECODER_FIXEDMAXC) && brightest < listed &&
                       brightest > listed * LIBRAW_DEFAULT_ADJUST_MAXIMUM_THRESHOLD;
    white = lower ? (double)brightest / listed : 1.0;
    imgdata.params.adjust_maximum_thr = 0;
    callbacks.pre_scalecolors_cb = set_white;
  }

private:
  // The file's white as a share of the listed one, so it holds for a mosaic scaled up by store_cfa.
  double white = 1.0;
  static void set_white(void *data) {
    EmuRaw *raw = static_cast<EmuRaw *>(static_cast<LibRaw *>(data));
    raw->imgdata.color.maximum = (unsigned)(raw->imgdata.color.maximum * raw->white + 0.5);
  }
  static void interpolate_bayer(void *data) { static_cast<EmuRaw *>(static_cast<LibRaw *>(data))->interpolate(); }

  void interpolate() {
    const int colors = imgdata.idata.colors;
    int real_colors = colors, bad_bayer = 0;
    for (int r = 0; r < 4; r++)
      for (int c = 0; c < 8; c++) {
        real_colors = COLOR(r, c) + 1 > real_colors ? COLOR(r, c) + 1 : real_colors;
        bad_bayer += FC(r, c) == FC(r + 1, c);
        bad_bayer += FC(r, c) == FC(r, c + 1);
      }
    if (colors > 3 || real_colors > 3 || bad_bayer)
      vng_interpolate();
    else if (libraw_internal_data.internal_output_params.fuji_width)
      ppg_interpolate();
    else
      rcd();
  }

  // darktable's units: white-balanced values with white at 1 before white balance, and the largest
  // white-balance multiplier as RCD's scaler (dt_iop_get_processed_maximum). LibRaw's image is that
  // times 65535 (its multipliers are normalised to the smallest), so in = image / 65535 and the scaler is
  // the largest normalised multiplier; the result goes back as round(65535 x out), clipped to 16 bits.
  // Like darktable's demosaic.c when memory is short, it runs in strips of rows that overlap by more
  // than RCD's border and keeps each strip's middle, which gives the same pixels as one pass: a 102 MP
  // frame would otherwise need 2 GB of floats. Strip starts are multiples of 8, the period of LibRaw's
  // filters pattern, so each strip reads the pattern from its own first row.
  void rcd() {
    const int width = imgdata.sizes.iwidth, height = imgdata.sizes.iheight;
    const uint32_t filters = imgdata.idata.filters;
    const float *mul = imgdata.color.pre_mul;
    const float scaler = mul[0] > mul[1] ? (mul[0] > mul[2] ? mul[0] : mul[2]) : (mul[1] > mul[2] ? mul[1] : mul[2]);
    const int valid = 512, overlap = 16;
    const size_t rows = (size_t)valid + 2 * overlap;
    float *in = new (std::nothrow) float[rows * width];
    float *out = new (std::nothrow) float[rows * width * 4];
    if (!in || !out) {
      delete[] in;
      delete[] out;
      out_of_memory = true;
      return;
    }
    ushort(*image)[4] = imgdata.image;
    for (int group = 0; group < height; group += valid) {
      const int top = group - overlap > 0 ? group - overlap : 0;
      const int bottom = group + valid + overlap < height ? group + valid + overlap : height;
      const int strip = bottom - top;
#ifdef LIBRAW_USE_OPENMP
#pragma omp parallel for schedule(static)
#endif
      for (int row = 0; row < strip; row++)
        for (int col = 0; col < width; col++)
          in[(size_t)row * width + col] = image[(size_t)(top + row) * width + col][FC(top + row, col)] / 65535.0f;
      emu_rcd_demosaic(out, in, width, strip, filters, scaler);
      const int last = group + valid < height ? group + valid : height;
#ifdef LIBRAW_USE_OPENMP
#pragma omp parallel for schedule(static)
#endif
      for (int row = group; row < last; row++)
        for (int col = 0; col < width; col++) {
          const float *px = out + ((size_t)(row - top) * width + col) * 4;
          ushort *dst = image[(size_t)row * width + col];
          for (int c = 0; c < 3; c++) {
            const long v = lrintf(px[c] * 65535.0f);
            dst[c] = (ushort)(v < 0 ? 0 : v > 65535 ? 65535 : v);
          }
        }
    }
    delete[] in;
    delete[] out;
  }
};

extern "C" {

struct EmuRawInfo {
  int width;
  int height;
  // Camera from XYZ (D65), as in DNG ColorMatrix2. All zero when LibRaw has no data for the camera.
  float cam_xyz[3][3];
  // As-shot white balance multipliers for R, G, B. All zero when the file has none.
  float cam_mul[3];
  // Size of a full decode, oriented.
  int full_width;
  int full_height;
  char make[64];
  char model[64];
  float iso;
  float shutter;
  float aperture;
  float focal_length;
  float focal_length35;
  // Nonzero for a DNG, whose own matrix cam_xyz holds.
  int dng;
  int left_margin;
  int top_margin;
  int flip;
  // The camera's own white balance presets, as multipliers for R, G, B (all zero when absent):
  // Daylight (Fujifilm's Fine), and its colour temperature table (Kelvin, R, G, B per row).
  float wb_daylight[3];
  float wbct[64][4];
  int wbct_count;
  // Fuji maker-note tags 0x1402 (mode), 0x1403 (manual %) and 0x140b (auto %).
  int fuji_dr[3];
  // The lens as the file names it (EXIF LensModel, else the maker notes), for the Library.
  char lens[128];
  // Nonzero when the camera has a built-in lens (LibRaw's mount is FixedLens).
  int fixed_lens;
  // Local capture time as YYYY-MM-DDTHH:MM:SS, empty when the file has none (LibRaw's EXIF timestamp).
  char date[20];
  // LibRaw's CFA filters word: 0 for a demosaiced or unknown sensor, 9 for X-Trans, > 1000 for Bayer.
  unsigned int filters;
};

struct EmuRawThumb {
  // 1 for JPEG bytes, 2 for 8-bit RGB pixels.
  int format;
  int width;
  int height;
  // LibRaw's flip code: 0 none, 3 180 degrees, 5 90 counter-clockwise, 6 90 clockwise.
  int flip;
  const unsigned char *data;
  size_t len;
};

// The undemosaiced sensor data of a Bayer or X-Trans file, for capture sharpening.
struct EmuRawMosaic {
  // Visible area, in sensor orientation (before `flip`).
  int width;
  int height;
  // LibRaw's flip code, as in EmuRawThumb.
  int flip;
  // Size of the colour pattern: 2 for Bayer, 6 for X-Trans, 0 for anything else.
  int pattern_size;
  // Colour of each pattern cell from the visible area's top left: 0 red, 1 green, 2 blue.
  unsigned char pattern[6][6];
  // Black level per colour (red, green, blue) and the white level.
  float black[3];
  float white;
  // LibRaw's daylight multipliers (pre_mul) for red, green, blue.
  float pre_mul[3];
  // Black level of each pattern cell, as LibRaw subtracts it: black, plus the cell's channel's cblack
  // (the second green of a Bayer pattern has its own, cblack[3]), plus the cblack[6...] pattern.
  // black[] above gives the first green's for both greens.
  float black_cell[6][6];
};

static void set_error(char *err, size_t len, const char *what, int code) {
  if (err && len) snprintf(err, len, "%s: %s", what, libraw_strerror(code));
}

static void copy_str(char *dst, const char *src, size_t len) {
  strncpy(dst, src, len - 1);
  dst[len - 1] = '\0';
}

// A DNG's own camera-from-XYZ matrix, built as LibRaw's identify() builds it for its
// cmatrix (src/metadata/identify.cpp): the D65 ColorMatrix, else another daylight-type one,
// times CameraCalibration and AnalogBalance. LibRaw keeps the result private and leaves
// color.cam_xyz to its own camera table, which has no entry for many DNG writers (Apple
// ProRAW, phones, converters). False when the file carries no usable matrix.
static bool dng_cam_xyz(LibRaw *raw, float out[3][3]) {
  const libraw_colordata_t &c = raw->imgdata.color;
  if (!raw->imgdata.idata.dng_version || raw->imgdata.idata.colors != 3) return false;
  int pick = -1;
  for (int i = 0; i < 2 && pick < 0; i++)
    if (c.dng_color[i].illuminant == LIBRAW_WBI_D65) pick = i;
  for (int i = 0; i < 2 && pick < 0; i++) {
    const int ill = c.dng_color[i].illuminant;
    if (ill == LIBRAW_WBI_Daylight || ill == LIBRAW_WBI_D55 || ill == LIBRAW_WBI_D75 || ill == LIBRAW_WBI_D50 ||
        ill == LIBRAW_WBI_Flash)
      pick = i;
  }
  if (pick < 0) return false;
  const libraw_dng_color_t &d = c.dng_color[pick];
  // LibRaw sets the parsed-field bits only on its per-IFD copies (tiff_ifd), never on these, so
  // presence is judged from the values: CameraCalibration is copied here only when the file has
  // one (otherwise all zero), and AnalogBalance defaults to 1. Apple ProRAW records its white
  // balance in AnalogBalance (AsShotNeutral 1, 1, 1); without it the as-shot white is far off.
  double cc[3][3];
  bool any = false, calibrated = false;
  for (int i = 0; i < 3; i++)
    for (int j = 0; j < 3; j++) {
      any |= d.colormatrix[i][j] != 0;
      calibrated |= d.calibration[i][j] != 0;
    }
  if (!any) return false;
  for (int i = 0; i < 3; i++)
    for (int j = 0; j < 3; j++) cc[i][j] = calibrated ? d.calibration[i][j] : (i == j);
  for (int i = 0; i < 3; i++) {
    const double ab = c.dng_levels.analogbalance[i] > 0 ? c.dng_levels.analogbalance[i] : 1.0;
    for (int j = 0; j < 3; j++) cc[i][j] *= ab;
  }
  for (int r = 0; r < 3; r++)
    for (int k = 0; k < 3; k++) {
      double v = 0;
      for (int j = 0; j < 3; j++) v += cc[r][j] * d.colormatrix[j][k];
      out[r][k] = float(v);
    }
  return true;
}

// darktable's crop for a camera whose whole sensor readout LibRaw kept (src/raw.rs).
int emu_camera_crop(const char *path, const char *make, const char *model, int raw_w, int raw_h, int *out);

// open_file, then darktable's crop where LibRaw has no size for the camera: it leaves the whole
// readout (no margins), which for a Sony ARW it doesn't know includes the black padding around
// the image. Set before unpack, which keeps these sizes for processing.
static int emu_open(LibRaw *raw, const char *path) {
  int rc = raw->open_file(path);
  if (rc != LIBRAW_SUCCESS) return rc;
  libraw_image_sizes_t &s = raw->imgdata.sizes;
  if (raw->imgdata.idata.dng_version || s.left_margin || s.top_margin || s.width != s.raw_width ||
      s.height != s.raw_height)
    return rc;
  int c[4];
  if (emu_camera_crop(path, raw->imgdata.idata.normalized_make, raw->imgdata.idata.normalized_model, s.raw_width,
                      s.raw_height, c) &&
      c[0] + c[2] <= s.raw_width && c[1] + c[3] <= s.raw_height) {
    s.left_margin = c[0];
    s.top_margin = c[1];
    s.width = c[2];
    s.height = c[3];
    s.iwidth = s.width;
    s.iheight = s.height;
  }
  return rc;
}

// Colour metadata, read after open_file.
static void fill_colour_info(LibRaw *raw, EmuRawInfo *info) {
  for (int i = 0; i < 3; i++) {
    for (int j = 0; j < 3; j++) info->cam_xyz[i][j] = raw->imgdata.color.cam_xyz[i][j];
    info->cam_mul[i] = raw->imgdata.color.cam_mul[i];
  }
  // For DNGs, LibRaw colours from the file's matrix, not its table: do the same.
  dng_cam_xyz(raw, info->cam_xyz);
  info->dng = raw->imgdata.idata.dng_version != 0;
  const libraw_fuji_info_t &fuji = raw->imgdata.makernotes.fuji;
  info->filters = raw->imgdata.idata.filters;
  info->fuji_dr[0] = fuji.DynamicRangeSetting;
  info->fuji_dr[1] = fuji.DevelopmentDynamicRange;
  info->fuji_dr[2] = fuji.AutoDynamicRange;
  // Fujifilm stores its Daylight preset as Fine Weather; other makes as Daylight.
  const int *day = raw->imgdata.color.WB_Coeffs[LIBRAW_WBI_FineWeather];
  if (day[0] <= 0 || day[1] <= 0 || day[2] <= 0) day = raw->imgdata.color.WB_Coeffs[LIBRAW_WBI_Daylight];
  for (int i = 0; i < 3; i++) info->wb_daylight[i] = day[0] > 0 && day[1] > 0 && day[2] > 0 ? (float)day[i] : 0.f;
  info->wbct_count = 0;
  for (int k = 0; k < 64; k++) {
    const float *row = raw->imgdata.color.WBCT_Coeffs[k];
    if (row[0] <= 0 || row[1] <= 0 || row[2] <= 0 || row[3] <= 0) continue;
    float *out = info->wbct[info->wbct_count++];
    out[0] = row[0]; out[1] = row[1]; out[2] = row[2]; out[3] = row[3];
  }
  const libraw_image_sizes_t &s = raw->imgdata.sizes;
  info->left_margin = s.left_margin;
  info->top_margin = s.top_margin;
  info->flip = s.flip;
  const bool turned = s.flip & 4;
  info->full_width = turned ? s.height : s.width;
  info->full_height = turned ? s.width : s.height;
  copy_str(info->make, raw->imgdata.idata.normalized_make, sizeof info->make);
  copy_str(info->model, raw->imgdata.idata.normalized_model, sizeof info->model);
  info->iso = raw->imgdata.other.iso_speed;
  info->shutter = raw->imgdata.other.shutter;
  info->aperture = raw->imgdata.other.aperture;
  info->focal_length = raw->imgdata.other.focal_len;
  info->focal_length35 = raw->imgdata.lens.FocalLengthIn35mmFormat;
  const libraw_lensinfo_t &lens = raw->imgdata.lens;
  copy_str(info->lens, lens.Lens[0] ? lens.Lens : lens.makernotes.Lens, sizeof info->lens);
  info->fixed_lens = lens.makernotes.CameraMount == LIBRAW_MOUNT_FixedLens || lens.makernotes.LensMount == LIBRAW_MOUNT_FixedLens;
  // LibRaw makes its timestamp from the EXIF local time with mktime, so localtime gives that time back.
  info->date[0] = '\0';
  time_t when = raw->imgdata.other.timestamp;
  struct tm taken;
  if (when > 0 && localtime_r(&when, &taken)) strftime(info->date, sizeof info->date, "%Y-%m-%dT%H:%M:%S", &taken);
}

// Make the calling thread an OpenMP root that stays registered. libomp tears down its
// runtime, including the lock behind LibRaw's allocator (`#pragma omp critical` in
// libraw_alloc.h), when the last root thread exits; the next LibRaw call from a new thread
// then takes a dangling lock and crashes in __kmp_acquire_ticket_lock. Our calls come from
// tokio's blocking threads, which exit when idle, so the app parks one thread here for good
// (raw::openmp_root). Reproduced and checked with short-lived threads, 2026-11-04.
//
// libomp reads its settings once, here at its first use. Its default lock is handed over strictly in
// turn: with more threads than cores, or at background priority, everyone spins until the one next
// in turn is scheduled, and decodes crawled (decodegate.rs, which also limits the threads). A
// test-and-set lock goes to any thread that is running. A KMP_LOCK_KIND already set wins, to compare.
void emu_omp_root(void) {
#ifdef LIBRAW_USE_OPENMP
  setenv("KMP_LOCK_KIND", "tas", 0);
#pragma omp parallel
  { (void)omp_get_thread_num(); }
#endif
}

// The colour pattern and levels of an unpacked Bayer or X-Trans file (everything in EmuRawMosaic).
// False for any other sensor, or when LibRaw kept no single-plane raw_image.
static bool mosaic_layout(LibRaw *raw, EmuRawMosaic *m) {
  const libraw_image_sizes_t &s = raw->imgdata.sizes;
  const libraw_colordata_t &c = raw->imgdata.color;
  const bool xtrans = raw->imgdata.idata.filters == 9;
  const bool bayer = raw->imgdata.idata.filters > 1000 && raw->imgdata.idata.colors == 3;
  if (!raw->imgdata.rawdata.raw_image || !(xtrans || bayer)) return false;
  m->width = s.width;
  m->height = s.height;
  m->flip = s.flip;
  m->pattern_size = xtrans ? 6 : 2;
  for (int i = 0; i < 6; i++)
    for (int j = 0; j < 6; j++) {
      int col = raw->COLOR(i, j);
      m->pattern[i][j] = (unsigned char)(col == 3 ? 1 : col);
    }
  for (int k = 0; k < 3; k++) {
    m->black[k] = (float)(c.black + c.cblack[k]);
    m->pre_mul[k] = c.pre_mul[k];
  }
  // A black pattern that doesn't repeat within the colour pattern can't be given per cell; it then
  // adds its mean, as LibRaw's black-level statistics do (colordata.cpp).
  const unsigned pr = c.cblack[4], pc = c.cblack[5];
  const bool tiles = pr && pc && m->pattern_size % pr == 0 && m->pattern_size % pc == 0;
  float pattern_mean = 0;
  if (pr && pc && !tiles) {
    for (unsigned k = 0; k < pr * pc && k < 4096; k++) pattern_mean += c.cblack[6 + k];
    pattern_mean /= pr * pc;
  }
  for (int i = 0; i < 6; i++)
    for (int j = 0; j < 6; j++) {
      const int ch = raw->COLOR(i, j);
      float b = (float)(c.black + c.cblack[ch >= 0 && ch < 4 ? ch : 0]);
      if (tiles) b += c.cblack[6 + (i % pr) * pc + j % pc];
      else b += pattern_mean;
      m->black_cell[i][j] = b;
    }
  m->white = (float)c.maximum;
  return true;
}

// The as-shot white balance, green = 1, as darktable's modules after its white balance see it.
static void as_shot_gains(const LibRaw *raw, float mul[3]) {
  const float *cam = raw->imgdata.color.cam_mul, *pre = raw->imgdata.color.pre_mul;
  const float *src = cam[0] > 0 && cam[1] > 0 && cam[2] > 0 ? cam : pre;
  for (int k = 0; k < 3; k++) mul[k] = src[0] > 0 && src[1] > 0 && src[2] > 0 ? src[k] / src[1] : 1.0f;
}

// Hot pixel repair on the visible area of the unpacked mosaic (hotpixels.rs), before LibRaw
// demosaics it or a denoiser reads it. Normalised with the as-shot white balance, green = 1, as
// darktable's hotpixels runs after its white balance. Returns how many sites were repaired.
int emu_hot_pixels(unsigned short *data, int w, int h, size_t stride, int size, const unsigned char (*pattern)[6],
                   const float (*black_cell)[6], float white, const float *mul);
static int fix_hot_pixels(LibRaw *raw) {
  EmuRawMosaic m;
  if (!mosaic_layout(raw, &m)) return 0;
  const libraw_image_sizes_t &s = raw->imgdata.sizes;
  float mul[3];
  as_shot_gains(raw, mul);
  const size_t stride = s.raw_pitch / 2;
  unsigned short *data = raw->imgdata.rawdata.raw_image + (size_t)s.top_margin * stride + s.left_margin;
  return emu_hot_pixels(data, m.width, m.height, stride, m.pattern_size, m.pattern, m.black_cell, m.white, mul);
}

// Replace the visible mosaic with `patch` (width × height raw counts with fractions). LibRaw's input
// is whole numbers, so the patch, black and white all go in multiplied by the largest whole factor
// that fits 16 bits (17 for 12-bit files, 4 for 14-bit); LibRaw divides by white - black, so only the
// rounding changes.
static void store_cfa(LibRaw *raw, const float *patch) {
  const libraw_image_sizes_t &s = raw->imgdata.sizes;
  unsigned short *dst = raw->imgdata.rawdata.raw_image;
  // dcraw_process starts again from rawdata.color. Phase One's own black tables can't be scaled.
  libraw_colordata_t &c = raw->imgdata.rawdata.color;
  const bool own_black = raw->imgdata.rawdata.ph1_cblack || raw->imgdata.rawdata.ph1_rblack;
  const unsigned fine = !own_black && c.maximum > 0 && c.maximum < 65535 ? 65535 / c.maximum : 1;
  c.maximum *= fine;
  c.black *= fine;
  for (int k = 0; k < 4; k++) c.cblack[k] *= fine;
  for (unsigned k = 0; k < c.cblack[4] * c.cblack[5] && 6 + k < LIBRAW_CBLACK_SIZE; k++) c.cblack[6 + k] *= fine;
  for (int row = 0; row < s.height; row++) {
    unsigned short *line = dst + (size_t)(row + s.top_margin) * s.raw_pitch / 2 + s.left_margin;
    const float *from = patch + (size_t)row * s.width;
    for (int col = 0; col < s.width; col++) {
      const float v = from[col] * fine + 0.5f;
      line[col] = v >= 65535.0f ? 65535 : v > 0.0f ? (unsigned short)v : 0;
    }
  }
}

// Lateral chromatic aberration on the mosaic (cacorrect.cpp), before LibRaw demosaics it.
// `measure`: find the shifts and keep them in `fit`; otherwise apply those already there.
// `done` tells whether the mosaic was corrected: not for X-Trans, nor where nothing could be measured.
typedef struct {
  int measure;
  int done;
  EmuCaFit fit;
} EmuCa;

// `patch` is a denoiser's mosaic in raw counts, or NULL for the file's own. The result is stored in
// the file's mosaic; false leaves that untouched.
static bool correct_ca(LibRaw *raw, const float *patch, EmuCa *ca) {
  ca->done = 0;
  EmuRawMosaic m;
  if (!mosaic_layout(raw, &m) || m.pattern_size != 2) return false;
  const libraw_image_sizes_t &s = raw->imgdata.sizes;
  float *cfa = static_cast<float *>(malloc(sizeof(float) * m.width * m.height));
  if (!cfa) return false;
  const unsigned short *data = raw->imgdata.rawdata.raw_image + (size_t)s.top_margin * s.raw_pitch / 2 + s.left_margin;
  for (int row = 0; row < m.height; row++)
    for (int col = 0; col < m.width; col++) {
      const float black = m.black_cell[row & 1][col & 1];
      const size_t i = (size_t)row * m.width + col;
      const float v = patch ? patch[i] : (float)data[(size_t)row * s.raw_pitch / 2 + col];
      cfa[i] = (v - black) / (m.white - black);
    }
  float mul[3];
  as_shot_gains(raw, mul);
  if (emu_ca_correct(cfa, m.width, m.height, m.pattern, mul, EMU_CA_AVOID_SHIFT, &ca->fit, !ca->measure)) {
    for (int row = 0; row < m.height; row++)
      for (int col = 0; col < m.width; col++) {
        const float black = m.black_cell[row & 1][col & 1];
        float &v = cfa[(size_t)row * m.width + col];
        v = v * (m.white - black) + black;
      }
    store_cfa(raw, cfa);
    ca->done = 1;
  }
  free(cfa);
  return ca->done != 0;
}

// Decode to 16-bit linear camera RGB, white balanced as shot and oriented.
// On success `*out` holds an image for emu_raw_free and its pixels start at `*pixels`.
int emu_raw_decode(const char *path, int half, int hot, EmuCa *ca, EmuRawInfo *info, void **out, const unsigned short **pixels,
                   char *err, size_t errlen) {
#ifdef LIBRAW_USE_OPENMP
  // Full X-Trans demosaicing benefits from the efficiency cores too. Keep small
  // preview decodes at four threads and bound full-size work to eight. This
  // setting belongs to the blocking worker and is restored after the decode.
  struct DecodeThreads {
    int previous;
    DecodeThreads(bool preview) : previous(omp_get_max_threads()) {
      const int limit = preview ? 4 : 8;
      omp_set_num_threads(previous > limit ? limit : previous);
    }
    ~DecodeThreads() { omp_set_num_threads(previous); }
  } threads(half != 0);
#endif
  EmuRaw *raw = new (std::nothrow) EmuRaw();
  if (!raw) return LIBRAW_UNSUFFICIENT_MEMORY;
  libraw_output_params_t &p = raw->imgdata.params;
  p.output_color = 0;  // stay in camera space
  p.output_bps = 16;
  p.gamm[0] = 1.0;
  p.gamm[1] = 1.0;
  p.no_auto_bright = 1;
  p.use_camera_wb = 1;
  p.half_size = half ? 1 : 0;
  p.highlight = 0;  // clip

  int rc = emu_open(raw, path);
  if (rc != LIBRAW_SUCCESS) {
    set_error(err, errlen, "open", rc);
    delete raw;
    return rc;
  }
  // LibRaw clears idata.filters while processing at half size, so the word read
  // back afterwards (fill_colour_info) would call every sensor "other" and the
  // panel would disable NoiseTamer. Capture it at open, when identify
  // has set it, and prefer it whenever it classifies (9 = X-Trans, >1000 = Bayer).
  const unsigned int open_filters = raw->imgdata.idata.filters;
  // The photo's size, read before processing: with half_size, dcraw_process shrinks
  // imgdata.sizes to the half-size image, and the preview then claimed the photo was
  // half as big as it is (so 100% zoom showed 50%).
  const libraw_image_sizes_t &opened = raw->imgdata.sizes;
  const int open_w = (opened.flip & 4) ? opened.height : opened.width;
  const int open_h = (opened.flip & 4) ? opened.width : opened.height;
  const int open_left = opened.left_margin, open_top = opened.top_margin, open_flip = opened.flip;
  if ((rc = raw->unpack()) != LIBRAW_SUCCESS) {
    set_error(err, errlen, "unpack", rc);
    delete raw;
    return rc;
  }
  if (hot || ca) raw->keep_white();
  if (hot) fix_hot_pixels(raw);
  if (ca) correct_ca(raw, NULL, ca);
  if ((rc = raw->dcraw_process()) == LIBRAW_SUCCESS && raw->out_of_memory) rc = LIBRAW_UNSUFFICIENT_MEMORY;
  if (rc != LIBRAW_SUCCESS) {
    set_error(err, errlen, "process", rc);
    delete raw;
    return rc;
  }
  libraw_processed_image_t *img = raw->dcraw_make_mem_image(&rc);
  if (!img) {
    set_error(err, errlen, "image", rc);
    delete raw;
    return rc;
  }
  if (img->type != LIBRAW_IMAGE_BITMAP || img->colors != 3 || img->bits != 16) {
    if (err && errlen) snprintf(err, errlen, "unexpected output format");
    LibRaw::dcraw_clear_mem(img);
    delete raw;
    return LIBRAW_UNSPECIFIED_ERROR;
  }

  info->width = img->width;
  info->height = img->height;
  fill_colour_info(raw, info);
  if (open_filters == 9 || open_filters > 1000) info->filters = open_filters;
  // A full decode is the photo's size; a half-size one takes it from before processing.
  info->left_margin = open_left;
  info->top_margin = open_top;
  info->flip = open_flip;
  info->full_width = half ? open_w : img->width;
  info->full_height = half ? open_h : img->height;

  *out = img;
  *pixels = reinterpret_cast<const unsigned short *>(img->data);
  delete raw;
  return LIBRAW_SUCCESS;
}

// Decode to 16-bit camera RGB from a CFA patched by a denoiser (NoiseTamer). The
// patch is the visible sensor area in sensor orientation, as emu_raw_mosaic
// returns it; LibRaw then white balances, demosaics and orients it exactly as
// emu_raw_decode does. The model runs on the mosaic, so this replaces the
// demosaic input rather than its output.
//
// The patch is in raw counts with fractions, kept as finely as 16 bits allow (store_cfa). With `ca`
// its colour fringes are corrected too: after the denoiser, whose noise model needs the sensor's own noise.
int emu_raw_decode_cfa(const char *path, const float *patch, int pw, int ph, EmuCa *ca, EmuRawInfo *info, void **out,
                       const unsigned short **pixels, char *err, size_t errlen) {
  if (!patch || pw <= 0 || ph <= 0) {
    if (err && errlen) snprintf(err, errlen, "invalid CFA patch");
    return LIBRAW_UNSPECIFIED_ERROR;
  }
  EmuRaw *raw = new (std::nothrow) EmuRaw();
  if (!raw) return LIBRAW_UNSUFFICIENT_MEMORY;
  libraw_output_params_t &p = raw->imgdata.params;
  p.output_color = 0;  // stay in camera space
  p.output_bps = 16;
  p.gamm[0] = 1.0;
  p.gamm[1] = 1.0;
  p.no_auto_bright = 1;
  p.use_camera_wb = 1;
  p.half_size = 0;
  p.highlight = 0;  // clip

  int rc = emu_open(raw, path);
  if (rc != LIBRAW_SUCCESS) {
    set_error(err, errlen, "open", rc);
    delete raw;
    return rc;
  }
  const unsigned int open_filters = raw->imgdata.idata.filters;
  const libraw_image_sizes_t &opened = raw->imgdata.sizes;
  const int open_left = opened.left_margin, open_top = opened.top_margin, open_flip = opened.flip;
  if ((rc = raw->unpack()) != LIBRAW_SUCCESS) {
    set_error(err, errlen, "unpack", rc);
    delete raw;
    return rc;
  }
  const libraw_image_sizes_t &s = raw->imgdata.sizes;
  if (!raw->imgdata.rawdata.raw_image || s.width != pw || s.height != ph) {
    if (err && errlen) snprintf(err, errlen, "CFA patch does not match the sensor image");
    delete raw;
    return LIBRAW_UNSPECIFIED_ERROR;
  }
  raw->keep_white();
  if (!ca || !correct_ca(raw, patch, ca)) store_cfa(raw, patch);
  if ((rc = raw->dcraw_process()) == LIBRAW_SUCCESS && raw->out_of_memory) rc = LIBRAW_UNSUFFICIENT_MEMORY;
  if (rc != LIBRAW_SUCCESS) {
    set_error(err, errlen, "process", rc);
    delete raw;
    return rc;
  }
  libraw_processed_image_t *img = raw->dcraw_make_mem_image(&rc);
  if (!img) {
    set_error(err, errlen, "image", rc);
    delete raw;
    return rc;
  }
  if (img->type != LIBRAW_IMAGE_BITMAP || img->colors != 3 || img->bits != 16) {
    if (err && errlen) snprintf(err, errlen, "unexpected output format");
    LibRaw::dcraw_clear_mem(img);
    delete raw;
    return LIBRAW_UNSPECIFIED_ERROR;
  }
  info->width = img->width;
  info->height = img->height;
  fill_colour_info(raw, info);
  if (open_filters == 9 || open_filters > 1000) info->filters = open_filters;
  info->left_margin = open_left;
  info->top_margin = open_top;
  info->flip = open_flip;
  info->full_width = img->width;
  info->full_height = img->height;
  *out = img;
  *pixels = reinterpret_cast<const unsigned short *>(img->data);
  delete raw;
  return LIBRAW_SUCCESS;
}

// Colour metadata only, without decoding: much faster than emu_raw_decode.
int emu_raw_info(const char *path, EmuRawInfo *info, char *err, size_t errlen) {
  LibRaw *raw = new (std::nothrow) LibRaw(0);
  if (!raw) return LIBRAW_UNSUFFICIENT_MEMORY;
  int rc = emu_open(raw, path);
  if (rc != LIBRAW_SUCCESS) {
    set_error(err, errlen, "open", rc);
    delete raw;
    return rc;
  }
  info->width = raw->imgdata.sizes.iwidth;
  info->height = raw->imgdata.sizes.iheight;
  fill_colour_info(raw, info);
  delete raw;
  return LIBRAW_SUCCESS;
}

// The largest preview embedded in the file. Free with emu_raw_free.
int emu_raw_thumb(const char *path, EmuRawThumb *thumb, void **out, char *err, size_t errlen) {
  LibRaw *raw = new (std::nothrow) LibRaw(0);
  if (!raw) return LIBRAW_UNSUFFICIENT_MEMORY;
  int rc = emu_open(raw, path);
  if (rc != LIBRAW_SUCCESS) {
    set_error(err, errlen, "open", rc);
    delete raw;
    return rc;
  }
  if ((rc = raw->unpack_thumb()) != LIBRAW_SUCCESS) {
    set_error(err, errlen, "preview", rc);
    delete raw;
    return rc;
  }
  libraw_processed_image_t *img = raw->dcraw_make_mem_thumb(&rc);
  if (!img) {
    set_error(err, errlen, "preview", rc);
    delete raw;
    return rc;
  }
  thumb->format = img->type == LIBRAW_IMAGE_JPEG ? 1 : (img->colors == 3 && img->bits == 8 ? 2 : 0);
  thumb->width = img->width;
  thumb->height = img->height;
  thumb->flip = raw->imgdata.sizes.flip;
  thumb->data = img->data;
  thumb->len = img->data_size;
  *out = img;
  delete raw;
  return LIBRAW_SUCCESS;
}

// The visible sensor data, unprocessed. On success `*data` is width × height
// values from malloc, for emu_raw_free_mosaic.
int emu_raw_mosaic(const char *path, int hot, EmuRawMosaic *m, unsigned short **data, char *err, size_t errlen) {
  LibRaw *raw = new (std::nothrow) LibRaw(0);
  if (!raw) return LIBRAW_UNSUFFICIENT_MEMORY;
  int rc = emu_open(raw, path);
  if (rc != LIBRAW_SUCCESS) {
    set_error(err, errlen, "open", rc);
    delete raw;
    return rc;
  }
  if ((rc = raw->unpack()) != LIBRAW_SUCCESS) {
    set_error(err, errlen, "unpack", rc);
    delete raw;
    return rc;
  }
  const libraw_image_sizes_t &s = raw->imgdata.sizes;
  if (!mosaic_layout(raw, m)) {
    if (err && errlen) snprintf(err, errlen, "not a Bayer or X-Trans file");
    delete raw;
    return LIBRAW_UNSPECIFIED_ERROR;
  }
  if (hot) fix_hot_pixels(raw);
  const unsigned short *src = raw->imgdata.rawdata.raw_image;
  unsigned short *out = static_cast<unsigned short *>(malloc(sizeof(unsigned short) * s.width * s.height));
  if (!out) {
    delete raw;
    return LIBRAW_UNSUFFICIENT_MEMORY;
  }
  for (int row = 0; row < s.height; row++)
    memcpy(out + (size_t)row * s.width, src + (size_t)(row + s.top_margin) * s.raw_pitch / 2 + s.left_margin, sizeof(unsigned short) * s.width);
  *data = out;
  delete raw;
  return LIBRAW_SUCCESS;
}

void emu_raw_free_mosaic(unsigned short *data) { free(data); }

void emu_raw_free(void *img) { LibRaw::dcraw_clear_mem(static_cast<libraw_processed_image_t *>(img)); }

}  // extern "C"
