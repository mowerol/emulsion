#version 300 es
// Copyright (C) 2026 darktable developers.
// darktable spektra_core.c _sf_blur / _wide_down3 / _wide_up3 at c247126f9a7a2c3cdfc0f675a7698c24710438ca.
// The causal impulse-response evaluation is described in engine/filmblur.ts.
// SPDX-License-Identifier: GPL-3.0-or-later
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uKernel;
uniform int uMode; // 0 filter, 1 box rows, 2 box columns, 3 interpolate back
uniform ivec2 uDir;
uniform vec3 uCausal;
uniform int uReverse;
uniform int uRadius;
uniform int uBlock;
uniform ivec2 uOffset;
uniform vec2 uLowSize;
vec3 at(ivec2 p) { return texelFetch(uSource, clamp(p, ivec2(0), textureSize(uSource, 0) - 1), 0).rgb; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (uMode == 1 || uMode == 2) {
    int axis = uMode == 1 ? 0 : 1;
    int start = max(0, p[axis] * uBlock - uOffset[axis]);
    int end = min(textureSize(uSource, 0)[axis], (p[axis] + 1) * uBlock - uOffset[axis]);
    vec3 sum = vec3(0.0);
    for (int i = start; i < end; i++) { ivec2 q = p; q[axis] = i; sum += at(q); }
    outColor = vec4(sum / float(end - start), 1.0);
  } else if (uMode == 3) {
    vec2 q = ((vec2(p + uOffset) + .5) / float(uBlock)) / uLowSize;
    outColor = vec4(texture(uSource, q).rgb, 1.0);
  } else {
    ivec2 first = p;
    if (uDir.x != 0) first.x = uDir.x > 0 ? 0 : textureSize(uSource, 0).x - 1;
    if (uDir.y != 0) first.y = uDir.y > 0 ? 0 : textureSize(uSource, 0).y - 1;
    vec3 seed = at(first), center = at(p);
    vec3 k = texelFetch(uKernel, ivec2(0, 0), 0).rgb;
    vec3 c = mix(k * center, seed + k * (center - seed), uCausal);
    bool causal = all(equal(uCausal, vec3(1.0)));
    for (int i = 1; i <= uRadius; i++) {
      k = texelFetch(uKernel, ivec2(i, 0), 0).rgb;
      vec3 left = at(p - uDir * i);
      // A causal sweep never reads ahead. Avoid that unused fetch on every tap.
      if (causal) c += k * (left - seed);
      else c += k * mix(left + at(p + uDir * i), left - seed, uCausal);
    }
    if (uReverse == 1) c = mix(center, c, uCausal);
    outColor = vec4(c, 1.0);
  }
}
