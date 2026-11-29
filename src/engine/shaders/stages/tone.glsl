// Copyright (C) 2020-2026 darktable developers.
// Ported from darktable src/iop/sigmoid.c at commit 20891f6c6fa7be995e5bf9dff9d1ee5062051773
// (release 5.6.2). Translated from C to GLSL; the per-channel log-logistic curve, plus an exact
// inverse of it and sRGB encoding of the output. Mirrors src/engine/tone.ts, which computes the
// curve constants.
// Adaptive Blacks' encoded 0–60 toe range is Emulsion policy requested by Oli, wrapping
// the unchanged sigmoid and its neutral inverse instead of changing the upstream curve.
// The positive slider reduces upstream contrast with display black fixed at zero, opening
// near-black tones while retaining pure black rather than raising a grey floor.
// Blacks processing 3 (current) is RawTherapee's Exposure Black on the finished print (blacks.glsl).
// Deviation (same values): darktable's isnan check on the curve's result is replaced by holding
// the film term below float overflow, the only way that NaN arises (see sigmoid below).
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Tone: scene-linear light to a display-encoded print.

// Curves as (paper exposure, film fog, film power, paper power).
// Neutral curve, magnitude 1: the input stage's inverse and the original.
uniform vec4 uSigN;
// The print's curve: the neutral curve under the Whites and Blacks display targets.
uniform vec4 uSigS;
// Display white the print's curve approaches (1 = 100%).
uniform float uSigMag;
// Adaptive Whites stretches the upper print around middle grey to a measured clipping point.
uniform float uToneWhite;
// Adaptive positive Blacks: (encoded upper edge, scale onto the sigmoid's grey anchor).
// Edge 0 bypasses the toe exactly. The curve has display magnitude 1.
uniform vec2 uBlackToe;
uniform vec4 uBlackToeCurve;

float srgbEotf1(float v) { return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4); }
float srgbOetf1(float l) { l = max(l, 0.0); return l <= 0.0031308 ? l * 12.92 : 1.055 * pow(l, 1.0 / 2.4) - 0.055; }

#include "stages/blacks.glsl"

// darktable replaces a NaN result with the magnitude ("very large floats": film overflows, and
// inf / inf is NaN). Here film is held below the overflow instead, which gives the same values:
// at 1e30 film / (paper exposure + film) is already 1 in floats. isnan is not used because, on
// ANGLE's Metal backend, one isnan in the develop shader made the whole pass ~2.7× slower.
float sigmoid(float x, vec4 c, float magnitude) {
  float film = min(pow(c.y + max(x, 0.0), c.z), 1e30);
  return magnitude * pow(film / (c.x + film), c.w);
}

float sigmoidInverse(float y, vec4 c, float magnitude) {
  float r = pow(min(max(y, 0.0) / magnitude, 1.0 - 1e-7), 1.0 / c.w);
  float film = c.x * r / (1.0 - r);
  return max(pow(film, 1.0 / c.z) - c.y, 0.0);
}

// Display-encoded value to scene light: the exact inverse of the neutral curve.
float toneInverse(float e) { return sigmoidInverse(srgbEotf1(clamp(e, 0.0, 1.0)), uSigN, 1.0); }

float blackToeLift(float e) {
  if (e <= 0.0 || e >= uBlackToe.x) return e;
  float scene = toneInverse(e * uBlackToe.y);
  return srgbOetf1(sigmoid(scene, uBlackToeCurve, 1.0)) / uBlackToe.y;
}

// The original: the neutral curve per channel, so input and output round-trip.
vec3 stageToneNeutral(vec3 x) {
  return vec3(srgbOetf1(sigmoid(x.r, uSigN, 1.0)), srgbOetf1(sigmoid(x.g, uSigN, 1.0)), srgbOetf1(sigmoid(x.b, uSigN, 1.0)));
}

// Contrast S-curve on [0, 1], pivoting on p. Used by the scanner stage.
float sCurve(float v, float c, float p) {
  v = clamp(v, 0.0, 1.0);
  return v < p ? p * pow(v / p, c) : 1.0 - (1.0 - p) * pow((1.0 - v) / (1.0 - p), c);
}

// Adaptive positive Whites: the print stretched above middle grey (adaptivetone.ts
// adaptiveWhiteValue). A film stock's print takes it too (stages/film.glsl).
vec3 stagePrintWhites(vec3 e) {
  if (uToneWhite <= 1.0) return e;
  float pivot = srgbOetf1(sigmoid(0.18, uSigN, 1.0));
  return e + max(e - pivot, vec3(0.0)) * (uToneWhite - 1.0);
}

// The camera profile's print: the neutral curve per channel, with the Whites and Blacks targets.
vec3 stageToneProfile(vec3 x) {
  vec3 e = vec3(srgbOetf1(sigmoid(x.r, uSigS, uSigMag)),
              srgbOetf1(sigmoid(x.g, uSigS, uSigMag)),
              srgbOetf1(sigmoid(x.b, uSigS, uSigMag)));
  if (uBlackToe.x > 0.0) e = vec3(blackToeLift(e.r), blackToeLift(e.g), blackToeLift(e.b));
  return stageBlacks(stagePrintWhites(e));
}
