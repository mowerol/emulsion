// Copyright (C) 2026 darktable developers.
// Film stage: a spektrafilm stock from scene light, in place of the neutral sigmoid (the lookups
// are in stages/filmcore.glsl). Mirrors src/engine/film.ts.
// SPDX-License-Identifier: GPL-3.0-or-later

// The stock's print with positive Whites and Blacks (tone.glsl, blacks.glsl, as the camera profile's
// print takes them), blended by Amount with the camera profile's (as a look's Amount does).
// Mirrors film.ts filmPrintBlend.
// Spectral Film's scanner sharpening (engine/scanusm.ts scanUsmApply): spektrafilm's unsharp mask on
// the linear scan, before Emulsion's Whites, Blacks and Amount, as a change made over the whole source
// by the scanusm passes from tap 16. The scan is sRGB-encoded here, so the change is added to it
// decoded. It is read through the legacy scanner sharpness's sampler (uBlurTex, unit 1; the develop
// pass has no seventeenth), which params.ts turns off when this is on.
#ifndef BLUR_TEX_DECLARED
#define BLUR_TEX_DECLARED
uniform sampler2D uBlurTex;
#endif
uniform float uScanUsmOn;
// The sRGB encoding without srgbOetf1's clip at 0: below black it is linear, the exact inverse of
// srgbEotf1 there, so a scan that is already negative (a saturated colour) is unchanged where the
// mask changes nothing, and an overshoot stays unclamped, as upstream leaves it. No pow below 0.
float scanEncode(float l) { return l <= 0.0031308 ? l * 12.92 : 1.055 * pow(l, 1.0 / 2.4) - 0.055; }

vec3 stageFilmPrint(vec3 x, vec2 uv) {
  vec3 scan = stageFilm(x);
  if (uScanUsmOn > 0.5) {
    vec3 l = vec3(srgbEotf1(scan.r), srgbEotf1(scan.g), srgbEotf1(scan.b)) + texture(uBlurTex, uv).rgb;
    scan = vec3(scanEncode(l.r), scanEncode(l.g), scanEncode(l.b));
  }
  vec3 film = stageBlacks(stagePrintWhites(scan));
  return uFilmAmount >= 1.0 ? film : mix(stageToneProfile(x), film, uFilmAmount);
}
