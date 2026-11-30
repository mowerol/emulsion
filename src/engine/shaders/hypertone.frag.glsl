#version 300 es
// SPDX-License-Identifier: GPL-3.0-or-later
// Hypertone's map (engine/hypertonegpu.ts, reference engine/hypertone.ts): the whole photo's
// luminance of the scanned film's levelled density, blurred by a 1 mm Gaussian, then written into
// the alpha of the develop pass's unit 5 as Yblur − Y0 (stages/filmcore.glsl scanFinish reads it).
// uMode 0: Eq. 2's luminance of the light the film sees (tap 15, rendered at the map's size).
// uMode 1: one direction of the separable Gaussian, edges clamped (hypertone.ts blur).
// uMode 2: the map at each pixel of the region being rendered, minus Y0, into alpha alone.
uniform sampler2D uSrc;
#include "common.glsl"
#include "stages/filmcore.glsl"
uniform float uMode;
uniform vec3 uLevelsA;
uniform vec3 uLevelsB;
uniform ivec2 uDir;
uniform int uRadius;
// The kernel's centre and right half (gaussianKernel), up to radius 32.
uniform float uK[33];
uniform vec4 uRoi;
uniform float uY0;

float lumaAt(ivec2 p) {
  vec3 x = max(texelFetch(uSrc, p, 0).rgb, vec3(0.0));
  vec3 e = filmExposure(x);
  vec3 d = uLevelsA * filmLatticeB(e, filmCorrection(e)) + uLevelsB;
  return dot(vec3(0.3, 0.59, 0.11), d);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (uMode < 0.5) {
    outColor = vec4(lumaAt(p), 0.0, 0.0, 1.0);
  } else if (uMode < 1.5) {
    ivec2 last = textureSize(uSrc, 0) - 1;
    float s = uK[0] * texelFetch(uSrc, p, 0).r;
    for (int t = 1; t <= 32; t++) {
      if (t > uRadius) break;
      s += uK[t] * (texelFetch(uSrc, clamp(p + t * uDir, ivec2(0), last), 0).r + texelFetch(uSrc, clamp(p - t * uDir, ivec2(0), last), 0).r);
    }
    outColor = vec4(s, 0.0, 0.0, 1.0);
  } else {
    // Bilinear by hand: a float32 map need not filter.
    vec2 size = vec2(textureSize(uSrc, 0));
    vec2 f = (uRoi.xy + vUv * uRoi.zw) * size - 0.5;
    ivec2 i = ivec2(floor(f)), last = textureSize(uSrc, 0) - 1;
    vec2 w = f - floor(f);
    float a = texelFetch(uSrc, clamp(i, ivec2(0), last), 0).r, b = texelFetch(uSrc, clamp(i + ivec2(1, 0), ivec2(0), last), 0).r;
    float c = texelFetch(uSrc, clamp(i + ivec2(0, 1), ivec2(0), last), 0).r, d = texelFetch(uSrc, clamp(i + ivec2(1, 1), ivec2(0), last), 0).r;
    outColor = vec4(0.0, 0.0, 0.0, mix(mix(a, b, w.x), mix(c, d, w.x), w.y) - uY0);
  }
}
