// Copyright (C) 2018-2026 darktable developers.
// Copyright (C) 2019-2024 darktable developers (exposure-independent guided filter).
// Copyright (C) 2019-2023 darktable developers (luminance mask).
// Ported from darktable src/iop/toneequal.c, src/common/eigf.h and src/common/luminance_mask.h
// at commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773 (release 5.6.2). Translated from C to GLSL;
// the euclidean RGB norm and the exposure-independent guided filter without quantization or
// contrast boost, one iteration; the filter's averages come from a small blurred map
// (uTeqTex) made by toneeqmask.frag.glsl and the engine's blur. Mirrors
// src/engine/toneequalizer.ts, which solves the band factors.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tone equalizer, in scene light: exposure by brightness band through an
// edge-aware brightness map, for the Shadows and Highlights sliders.
// Adaptive negative Blacks is Emulsion endpoint policy; positive Blacks stays in tone.glsl's
// darktable sigmoid. No custom positive black-floor offset is applied here.
// Shadows, Highlights and Whites processing 3 (stageLocalTone): darktable's tone equalizer bands read
// at a local Laplacian base; sources and deviations are in src/engine/shadowllf.ts, highlightllf.ts
// and whitellf.ts, which it mirrors.

// 1 when Shadows or Highlights is set.
uniform float uTeqOn;
uniform float uTeqLegacy;
uniform float uToneOn;
uniform float uToneBlack;
// 128 log-lightness gains over -16..+8 EV, fitted to the whole photo's robust percentiles.
uniform vec4 uToneCurve[32];
// 1 to use the blurred map (edge-aware); 0 for a plain per-pixel correction.
uniform float uTeqLocal;
// Blurred maps: .r mean brightness, .g mean of brightness squared. An atlas of uTeqTiles maps
// side by side: tile 0 the photo's instance, then the masked instances' (masks.glsl). Below them,
// the local tone base's guide (.rg: a, b; shadowmap.ts), for Shadows and Highlights processing 3. uTeqAtlas: the tiles' width and height, then the
// gain map's, as fractions of the atlas.
uniform sampler2D uTeqTex;
uniform float uTeqTiles;
uniform vec4 uTeqAtlas;
// Weights of the 8 band Gaussians.
uniform vec4 uTeqF0;
uniform vec4 uTeqF1;
// x: exposure boost, y: feathering, z: 2 sigma^2 of the band Gaussians
uniform vec3 uTeqParams;

// Shadows and Highlights processing 3: their amounts, on above 0 (the amounts are in the factors).
uniform float uShadowLift;
uniform float uHighlightPull;
// Whites processing 3: its amount, -1 to 1, on the same instance (whitellf.ts).
uniform float uLocalWhites;
// Their shared instance's band factors (highlightllf.ts localToneFactors).
uniform vec4 uLocalToneF0;
uniform vec4 uLocalToneF1;

const float TEQ_MIN_FLOAT = 1.52587890625e-05; // 2^-16
const float SHADOW_GREY = -2.473931188332412; // log2(0.18)

// Brightness map value: euclidean RGB norm with the exposure boost.
float teqLuminance(vec3 x) { return max(uTeqParams.x * length(x), TEQ_MIN_FLOAT); }

float teqCorrection(float lum, vec4 f0, vec4 f1) {
  float ev = clamp(log2(lum), -8.0, 0.0);
  float r = 0.0;
  for (int i = 0; i < 8; i++) {
    float d = ev - float(-56 + 8 * i) / 7.0;
    float w = i < 4 ? f0[i] : f1[i - 4];
    r += exp(-d * d / uTeqParams.z) * w;
  }
  return clamp(r, 0.25, 4.0);
}

// The blurred map of atlas tile `tile` at uv.
vec4 teqMapAt(vec2 uv, float tile) {
  float tiles = max(uTeqTiles, 1.0);
  vec2 size = vec2(textureSize(uTeqTex, 0)) * uTeqAtlas.xy;
  vec2 inset = 0.5 * vec2(tiles, 1.0) / size;
  return texture(uTeqTex, vec2((tile + clamp(uv.x, inset.x, 1.0 - inset.x)) / tiles * uTeqAtlas.x, clamp(uv.y, inset.y, 1.0 - inset.y) * uTeqAtlas.y));
}

// Shadows' base guide at uv: the guided filter's (a, b), read bilinearly (shadowllf.ts shadowGuide).
vec2 shadowGuideAt(vec2 uv) {
  vec2 inset = 0.5 / (vec2(textureSize(uTeqTex, 0)) * uTeqAtlas.zw);
  vec2 t = clamp(uv, inset, 1.0 - inset);
  return texture(uTeqTex, vec2(t.x * uTeqAtlas.z, uTeqAtlas.y + t.y * uTeqAtlas.w)).rg;
}

// The instance's gain for x at uv, its map in atlas tile `tile` (EIGF, then the bands).
float teqGuide(vec3 x, vec2 uv, float tile) {
  float lum = teqLuminance(x);
  if (uTeqLocal > 0.5) {
    vec2 m = teqMapAt(uv, tile).rg;
    float avg = m.x;
    float nv = max(m.y - avg * avg, 0.0) / max(avg * lum, 1e-6);
    float a = nv / (nv + uTeqParams.y);
    lum = max(lum * a + (avg - a * avg), TEQ_MIN_FLOAT);
  }
  return lum;
}

float teqGain(vec3 x, vec2 uv, float tile, vec4 f0, vec4 f1) {
  return teqCorrection(teqGuide(x, uv, tile), f0, f1);
}

float adaptiveToneGain(float lum) {
  float p = clamp((log2(max(lum, TEQ_MIN_FLOAT)) + 16.0) / 24.0, 0.0, 1.0) * 127.0;
  int i = min(int(floor(p)), 126);
  float a = uToneCurve[i / 4][i % 4];
  float b = uToneCurve[(i + 1) / 4][(i + 1) % 4];
  return exp2(mix(a, b, p - float(i)));
}

// Luminance (Rec.2020 Y) in stops re grey: the brightness the local tone base is made of.
float shadowBrightness(vec3 x) {
  return log2(max(dot(x, vec3(0.2627, 0.6780, 0.0593)), TEQ_MIN_FLOAT)) - SHADOW_GREY;
}

// darktable's band curve (its Gaussians and factors) at base level b (stops re grey), as a change in
// stops, within +-3 EV (shadowllf.ts shadowBandLift).
float localBandLift(float b) {
  float ev = clamp(b + SHADOW_GREY - 1.57, -8.0, 0.0);
  float r = 0.0;
  for (int i = 0; i < 8; i++) {
    float c = (-56.0 + 8.0 * float(i)) / 7.0;
    float f = i < 4 ? uLocalToneF0[i] : uLocalToneF1[i - 4];
    r += exp(-(ev - c) * (ev - c) / 4.0) * f;
  }
  return log2(clamp(r, 0.125, 8.0));
}

// Raising Whites keeps colour (whitellf.ts whiteKeepColour): each channel keeps its ratio to the
// pixel's luminance in the neutral print, handing back to the print's own roll-off as the brightest
// channel nears white (display 0.85 to 1, linear).
vec3 whiteKeepColour(vec3 x, vec3 lifted, float b) {
  const vec3 Y = vec3(0.2627, 0.6780, 0.0593);
  float y = max(dot(x, Y), 1e-6), y1 = dot(lifted, Y);
  if (y1 <= y) return lifted;
  float k = sigmoid(y1, uSigN, 1.0) / max(sigmoid(y, uSigN, 1.0), 1e-12);
  vec3 t = k * vec3(sigmoid(max(x.r, 0.0), uSigN, 1.0), sigmoid(max(x.g, 0.0), uSigN, 1.0), sigmoid(max(x.b, 0.0), uSigN, 1.0));
  float w = smoothstep(-1.0, 0.0, b) * (1.0 - smoothstep(0.85, 1.0, max(t.r, max(t.g, t.b))));
  vec3 kept = vec3(sigmoidInverse(t.r, uSigN, 1.0), sigmoidInverse(t.g, uSigN, 1.0), sigmoidInverse(t.b, uSigN, 1.0));
  return mix(lifted, kept, w);
}

// Shadows and Highlights processing 3: the band change at the pixel's base (its guide from the map;
// the pixel's own level without one), as one multiplier on the sRGB-encoded channels (shadowllf.ts
// shadowLiftRgb).
vec3 stageLocalTone(vec3 x, vec2 uv) {
  float q = shadowBrightness(x);
  vec2 ab = uTeqLocal > 0.5 && uTeqAtlas.w > 0.0 ? shadowGuideAt(uv) : vec2(1.0, 0.0);
  float b = ab.x * q + ab.y;
  float v = exp2(b + SHADOW_GREY);
  float ratio = srgbOetf(vec3(v * exp2(localBandLift(b)))).r / max(srgbOetf(vec3(v)).r, 1e-12);
  vec3 lifted = max(srgbEotf(srgbOetf(max(x, vec3(0.0))) * ratio), vec3(0.0));
  return uLocalWhites > 0.0 ? whiteKeepColour(x, lifted, b) : lifted;
}

vec3 stageToneEqualizer(vec3 x, vec2 uv) {
  if (uTeqOn < 0.5) return x;
  float lum = teqGuide(x, uv, 0.0);
  if (uShadowLift > 0.0 || uHighlightPull > 0.0 || uLocalWhites != 0.0) x = stageLocalTone(x, uv);
  if (uToneOn < 0.5) return uTeqLegacy > 0.5 ? x * teqCorrection(lum, uTeqF0, uTeqF1) : x;
  float gain = uToneOn > 0.5 ? adaptiveToneGain(lum) : 1.0;
  if (uTeqLegacy > 0.5) gain *= teqCorrection(lum, uTeqF0, uTeqF1);
  x = max(x * gain, vec3(0.0));
  if (uToneOn > 0.5 && uToneBlack != 0.0) {
    float lumOut = uTeqParams.x * length(x);
    float target = max(0.0, lumOut + min(uToneBlack, 0.0));
    x = lumOut > 1e-20 ? x * (target / lumOut) : vec3(target / (uTeqParams.x * 1.7320508075688772));
  }
  return x;
}
