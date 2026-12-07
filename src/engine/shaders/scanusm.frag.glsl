#version 300 es
// Copyright (C) 2012-2026 darktable developers.
// Ported from darktable src/common/spektra_core.c (sf_unsharp_mask3, the direct Gaussian of
// _sf_blur) and src/common/gaussian.c (dt_gaussian_kernel_1d, built on the CPU) at commit
// c247126f9a7a2c3cdfc0f675a7698c24710438ca. Translated from C to GLSL; borders clamp, as upstream.
// Mirrors scanUsmChange() in src/engine/scanusm.ts.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Spectral Film's scanner sharpening, one step per draw (uMode), on the linear scanned RGB
// (develop.frag tap 16):
//  0 from uIn = the scan: the scan blurred along x
//  1 from uIn = mode 0's output: blurred along y, then uAmount (scan − blur), the scan from uScan
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;

uniform int uMode;
uniform sampler2D uIn;
uniform sampler2D uScan;
uniform float uAmount;
// dt_gaussian_kernel_1d for the scanner's sigma (at most 0.7 px, radius 2).
uniform float uG[9];
uniform int uGHalf;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 gMax = textureSize(uIn, 0) - 1;
  ivec2 dir = uMode == 0 ? ivec2(1, 0) : ivec2(0, 1);
  vec3 acc = vec3(0.0);
  for (int i = -uGHalf; i <= uGHalf; i++)
    acc += uG[i + uGHalf] * texelFetch(uIn, clamp(p + i * dir, ivec2(0), gMax), 0).rgb;
  if (uMode == 0) { outColor = vec4(acc, 1.0); return; }
  outColor = vec4(uAmount * (texelFetch(uScan, p, 0).rgb - acc), 1.0);
}
