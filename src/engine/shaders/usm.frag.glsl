#version 300 es
// Copyright (c) 2004-2010 Gabor Horvath <hgabor@rawtherapee.com>
// Ported from RawTherapee rtengine/ipsharpen.cc (ImProcFunctions::sharpening, unsharp mask),
// rtengine/params/threshold.h and rtengine/rt_algo.cc (buildBlendMask) at commit
// b2ee504c47e5e6d5e054395aa12bf1fe43bd1c3c. Translated from C++ to GLSL; borders clamp.
// Modes 3 and 4: darktable's sharpen threshold (src/iop/sharpen.c at commit
// 45980b69bf45617097508ffc25bb575b0199b0e1, Copyright (C) 2009-2026 darktable developers) over a
// neighbourhood (Kowalski, Siedenburg and Doerfler 2013); usm.ts says why.
// Modes 5 to 9: an edge mask from the morphological gradient (Lee, Haralick and Shapiro 1987; Rivest,
// Soille and Beucher 1993) and Perona and Malik's edge function (1990); usm.ts says why.
// Mirrors unsharpMask() in src/engine/usm.ts.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Sharpening, one step per draw (uMode), on the print's lightness (0 to 1,
// L* / 100) in RawTherapee's units (× 32768):
//  0 from uIn.r = L: writes L, the raw contrast mask, and L blurred along x by uG
//  1 from mode 0: writes L, the mask blurred along x by 2 px (uM), and L blurred along y by uG
//  2 from mode 1: the mask blurred along y, then .r the change in lightness (0 to 1 scale), .g the mask
// With the neighbourhood threshold (uNear) two steps follow 0 and 1 instead of mode 2:
//  3 from mode 1: writes L minus its blur, and that difference squared (in L*) blurred along x by uM
//  4 from mode 3: the square blurred along y and thresholded, then the output of mode 2
// With the edge mask (uEdge) five steps, uM being the mask's own blur:
//  5 from uIn.r = L: writes L, L blurred along x by uM, and L blurred along x by uG
//  6 from mode 5: writes L, that blur along y as encoded brightness, and L blurred along y by uG
//  7 from mode 6: writes L minus its blur, and the edge function of the 3 x 3 gradient
//  8 from mode 7: the same with the mask blurred along x
//  9 from mode 8: the mask blurred along y, then the output of mode 2
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;

uniform int uMode;
uniform sampler2D uIn;
// RawTherapee's contrast threshold / 100; 0 sharpens everywhere.
uniform float uThreshold;
// The neighbourhood threshold in L*.
uniform float uNear;
// 1 / the edge function's K.
uniform float uEdge;
// RawTherapee's amount / 100.
uniform float uAmount;
// The lightness blur (RawTherapee's gaussianBlur for the radius) and the mask's blur, 1D.
uniform float uG[25];
uniform int uGHalf;
uniform float uM[13];
uniform int uMHalf;

const float L_SCALE = 32768.0;

ivec2 gMax;
vec4 at(ivec2 p) { return texelFetch(uIn, clamp(p, ivec2(0), gMax), 0); }

// rt_algo.cc's calcBlendFactor.
float blendFactor(float val, float threshold) {
  float x = -16.0 + (16.0 / threshold) * val;
  return 0.5 * (1.0 + x / sqrt(1.0 + x * x));
}

// buildBlendMask's local contrast, from neighbours one and two away; the outer two rows and columns copy inwards.
float contrastAt(ivec2 p) {
  p = clamp(p, ivec2(2), gMax - 2);
  float a = at(p + ivec2(1, 0)).r - at(p - ivec2(1, 0)).r;
  float b = at(p + ivec2(0, 1)).r - at(p - ivec2(0, 1)).r;
  float c = at(p + ivec2(2, 0)).r - at(p - ivec2(2, 0)).r;
  float d = at(p + ivec2(0, 2)).r - at(p - ivec2(0, 2)).r;
  return sqrt(a * a + b * b + c * c + d * d) * L_SCALE * 0.0625 / 327.68;
}

// Threshold<int>::multiply with RawTherapee's default (20, 80, 2000, 1200).
float thresholdMultiply(float x, float yMax) {
  if (x >= 2000.0) return 0.0;
  if (x > 1200.0) return yMax * (1.0 - (x - 1200.0) / 800.0);
  if (x >= 80.0) return yMax;
  if (x > 20.0) return yMax * (x - 20.0) / 60.0;
  return 0.0;
}

// Lightness to sRGB-encoded brightness (encodedBrightness in usm.ts).
float encodedBrightness(float l) {
  l = max(l, 0.0);
  float c = (l + 0.16) / 1.16;
  float y = l > 0.08 ? c * c * c : l * 100.0 / 903.2963;
  return y > 0.0031308 ? 1.055 * pow(y, 1.0 / 2.4) - 0.055 : 12.92 * y;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  gMax = textureSize(uIn, 0) - 1;
  vec4 here = texelFetch(uIn, p, 0);
  if (uMode == 0) {
    float s = 0.0;
    for (int i = -uGHalf; i <= uGHalf; i++) s += uG[i + uGHalf] * at(p + ivec2(i, 0)).r;
    float mask = uThreshold == 0.0 ? 1.0 : blendFactor(contrastAt(p), uThreshold);
    outColor = vec4(here.r, mask, s, 1.0);
  } else if (uMode == 1) {
    float m = 0.0;
    for (int i = -uMHalf; i <= uMHalf; i++) m += uM[i + uMHalf] * at(p + ivec2(i, 0)).g;
    float s = 0.0;
    for (int j = -uGHalf; j <= uGHalf; j++) s += uG[j + uGHalf] * at(p + ivec2(0, j)).b;
    outColor = vec4(here.r, m, s, 1.0);
  } else if (uMode == 3) {
    float s = 0.0;
    for (int i = -uMHalf; i <= uMHalf; i++) {
      vec4 v = at(p + ivec2(i, 0));
      float d = (v.r - v.b) * 100.0;
      s += uM[i + uMHalf] * d * d;
    }
    outColor = vec4(here.r - here.b, s, 0.0, 1.0);
  } else if (uMode == 4) {
    float s = 0.0;
    for (int j = -uMHalf; j <= uMHalf; j++) s += uM[j + uMHalf] * at(p + ivec2(0, j)).g;
    float mask = s > 0.0 ? max(1.0 - uNear / sqrt(s), 0.0) : 0.0;
    float diff = here.r * L_SCALE;
    outColor = vec4(mask * thresholdMultiply(min(abs(diff), 2000.0), uAmount * diff) / L_SCALE, mask, 0.0, 1.0);
  } else if (uMode == 5) {
    float m = 0.0;
    for (int i = -uMHalf; i <= uMHalf; i++) m += uM[i + uMHalf] * at(p + ivec2(i, 0)).r;
    float s = 0.0;
    for (int i = -uGHalf; i <= uGHalf; i++) s += uG[i + uGHalf] * at(p + ivec2(i, 0)).r;
    outColor = vec4(here.r, m, s, 1.0);
  } else if (uMode == 6) {
    float m = 0.0;
    for (int j = -uMHalf; j <= uMHalf; j++) m += uM[j + uMHalf] * at(p + ivec2(0, j)).g;
    float s = 0.0;
    for (int j = -uGHalf; j <= uGHalf; j++) s += uG[j + uGHalf] * at(p + ivec2(0, j)).b;
    outColor = vec4(here.r, encodedBrightness(m), s, 1.0);
  } else if (uMode == 7) {
    float lo = here.g, hi = here.g;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      float v = at(p + ivec2(i, j)).g;
      lo = min(lo, v); hi = max(hi, v);
    }
    float g = (hi - lo) * uEdge;
    outColor = vec4(here.r - here.b, 1.0 - exp(-g * g), 0.0, 1.0);
  } else if (uMode == 8) {
    float m = 0.0;
    for (int i = -uMHalf; i <= uMHalf; i++) m += uM[i + uMHalf] * at(p + ivec2(i, 0)).g;
    outColor = vec4(here.r, m, 0.0, 1.0);
  } else if (uMode == 9) {
    float mask = 0.0;
    for (int j = -uMHalf; j <= uMHalf; j++) mask += uM[j + uMHalf] * at(p + ivec2(0, j)).g;
    float diff = here.r * L_SCALE;
    outColor = vec4(mask * thresholdMultiply(min(abs(diff), 2000.0), uAmount * diff) / L_SCALE, mask, 0.0, 1.0);
  } else {
    float mask = 0.0;
    for (int j = -uMHalf; j <= uMHalf; j++) mask += uM[j + uMHalf] * at(p + ivec2(0, j)).g;
    float diff = (here.r - here.b) * L_SCALE;
    float delta = thresholdMultiply(min(abs(diff), 2000.0), uAmount * diff);
    // intp(blend, L + delta, L)
    outColor = vec4(mask * delta / L_SCALE, mask, 0.0, 1.0);
  }
}
