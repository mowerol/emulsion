#version 300 es
// SPDX-License-Identifier: GPL-3.0-or-later
// Auto levels' prescan (engine/scanautogpu.ts): the whole photo as the camera exposed it (the
// input stage alone: Exposure 0, as-shot white balance, no scene adjustments) through a scanned
// film's lattice A, development and lattice B, giving the balanced scanner density per pixel
// (engine/scanauto.ts scanSample).
uniform sampler2D uSrc;
#include "common.glsl"
#include "stages/tone.glsl"
#include "stages/input.glsl"
#include "stages/filmcore.glsl"
// 1 when the target can't hold floats: density over [-0.5, 4] in 8 bits.
uniform float uEncode8;

void main() {
  vec3 x = max(stageInput(texture(uSrc, vUv)), vec3(0.0));
  vec3 e = filmExposure(x);
  vec3 b = filmLatticeB(e, filmCorrection(e));
  outColor = vec4(uEncode8 > 0.5 ? clamp((b + 0.5) / 4.5, 0.0, 1.0) : b, 1.0);
}
