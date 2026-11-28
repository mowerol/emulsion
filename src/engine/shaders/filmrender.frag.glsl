#version 300 es
// Copyright (C) 2026 darktable developers.
// Ported from spektrafilm.c process and spektra_sim/core.c at c247126f9a7a2c3cdfc0f675a7698c24710438ca.
// Same layer-domain order and equations; table interpolation as in film.ts.
// SPDX-License-Identifier: GPL-3.0-or-later
#include "common.glsl"
precision highp sampler3D;
#include "stages/filmcore.glsl"
uniform sampler2D uSource;
uniform sampler2D uOther;
uniform sampler2D uThird;
uniform int uMode; // 0 expose, 1 correction, 2 develop/print, 3 bank mix, 4 halation, 5 scanner, 6 held spatial change
uniform vec3 uWeight;
uniform float uBase;
uniform float uEdges;
uniform int uFirst;
vec3 at(sampler2D t) { return texelFetch(t, ivec2(gl_FragCoord.xy), 0).rgb; }
vec3 lograw(vec3 raw) { return log2(max(raw, vec3(0.0)) + 1e-10) * 0.3010299956639812; }
void main() {
  vec3 x = at(uSource), outv;
  if (uMode == 0) outv = max(vec3(0.0), exp2(filmExposure(x) * 3.321928094887362) - 1e-10);
  else if (uMode == 1) outv = filmCorrection(lograw(x));
  else if (uMode == 2) {
    vec3 e = lograw(x), own = filmCorrection(e), spread = at(uOther);
    outv = srgbEotf(filmDevelop(e, own + uEdges * (spread - own)));
  } else if (uMode == 6) {
    vec3 e = lograw(x), own = filmCorrection(e);
    vec3 corr = own + uEdges * (at(uOther) - own);
    if (uFilmCouplers.w > .5) corr = corr * (uFilmReceiverK + uFilmReceiverCref) / (uFilmReceiverK + corr);
    // A live drag holds the expensive spatial/development change, and still exposes
    // the CURRENT scene. The settle rebuilds the complete print, including scanner optics.
    outv = e - corr - filmExposure(at(uThird));
  } else if (uMode == 3) {
    vec3 base = uFirst == 1 ? uBase * at(uThird) : at(uOther);
    outv = base + uWeight * x;
  } else if (uMode == 4) outv = (x + uWeight * at(uOther)) / (vec3(1.0) + uWeight);
  else outv = srgbOetf(max(vec3(0.0), x + .7 * (x - at(uOther))));
  outColor = vec4(outv, 1.0);
}
