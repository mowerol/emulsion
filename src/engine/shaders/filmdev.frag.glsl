#version 300 es
// Copyright (C) 2026 darktable developers.
// Film softness and Film edges on the photo's light (engine/filmdevgpu.ts): darktable spektrafilm's
// in-emulsion scatter (src/common/spektra_core.c sf_halation stage 1) and the spatial part of its
// DIR couplers (sf_sim_develop_corr, and the coupler field's diffusion in src/iop/spektrafilm.c
// process()), at c247126f9a7a2c3cdfc0f675a7698c24710438ca. Mirrors engine/scatter.ts and
// engine/filmdev.ts (deviations listed there). Film modeling powered by spektrafilm, GPLv3,
// © Andrea Volpato.
// SPDX-License-Identifier: GPL-3.0-or-later
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
#include "stages/filmcore.glsl"

uniform sampler2D uSource;
uniform sampler2D uOther;
uniform sampler2D uThird;
// 0 scatter, across: per-channel kernel. 1 scatter, down, into the mix. 2 the coupler correction.
// 3 a spread component's blur along uDir. 4 a spread component into the mix. 5 the result.
// 6 the result as an offset from the input light (Film structure, film version 2). 7 the film's
// layers' raw exposure from the light (10^e, darktable's sf_sim_expose).
uniform int uMode;
uniform vec3 uK[49];
uniform int uRadius;
uniform float uKs[20];
uniform ivec2 uDir;
uniform vec3 uWeight;
uniform float uReset;
uniform float uScatter;
// The light that exposes the film: the photo's white balance and exposure.
uniform mat3 uWb;
uniform mat3 uWbInv;
uniform float uGain;
uniform float uEdges;
uniform float uStock;
// Film version 2 on a stock: uSource holds the layers' raw exposure (mode 7, scattered by Film
// softness), the edges' change is made in its log (sf_sim_lograw), and the light is found by
// inverting lattice A (exposedFor) from the original light in uThird.
uniform float uRaw;
vec3 lograw(vec3 raw) { return log2(max(raw, vec3(0.0)) + 1e-10) * 0.3010299956639812; }

vec4 fetch(sampler2D t, ivec2 p) {
  ivec2 s = textureSize(t, 0);
  return texelFetch(t, clamp(p, ivec2(0), s - 1), 0);
}

// sf_sim_develop's receiver term (reversal films): the correction a layer takes in.
vec3 received(vec3 corr) {
  return uFilmCouplers.w > 0.5 ? corr * (uFilmReceiverK + uFilmReceiverCref) / (uFilmReceiverK + corr) : corr;
}
vec3 filmTaken(vec3 e) { return received(filmCorrection(e)); }

// darktable's coupler spread on a film stock: delta - (G(e + delta) - G(e)) = spatial, G what its
// own per-pixel couplers subtract, by Newton's method on I - R'(c) M s'(e + delta), R the receiver
// term (engine/filmdev.ts stockDelta).
vec3 stockDelta(vec3 e, vec3 spatial) {
  vec3 ge = filmTaken(e), d = spatial;
  const float h = 1e-3;
  for (int it = 0; it < 4; it++) {
    vec3 at = e + d;
    vec3 c = filmCorrection(at);
    vec3 f = d - (received(c) - ge) - spatial;
    vec3 ds = (filmSilver(at + h) - filmSilver(at - h)) / (2.0 * h);
    vec3 rp = uFilmCouplers.w > 0.5 ? uFilmReceiverK * (uFilmReceiverK + uFilmReceiverCref) / ((uFilmReceiverK + c) * (uFilmReceiverK + c)) : vec3(1.0);
    mat3 J = mat3(1.0) - mat3(uFilmM[0] * ds.x * rp, uFilmM[1] * ds.y * rp, uFilmM[2] * ds.z * rp);
    d -= inverse(J) * f;
  }
  return d;
}

// The light whose film exposure is target: lattice A inverted by Newton's method in log10 light
// from guess (engine/filmdev.ts exposedFor). A Jacobian singular for its size (a black and white
// film's three identical layers) steps along grey instead: its determinant comes out just
// non-zero here (fused multiply-adds), and inverting it made white and black dots.
vec3 exposedFor(vec3 target, vec3 guess) {
  const float h = 1e-3, LOG2_10 = 3.321928094887362, SINGULAR = 1e-4, MAX_STEP = 1.0, LIGHT_MAX = 4.0;
  vec3 l = log2(max(guess, vec3(1e-6))) / LOG2_10;
  for (int it = 0; it < 3; it++) {
    vec3 e0 = filmExposure(exp2(l * LOG2_10));
    mat3 J = mat3((filmExposure(exp2((l + vec3(h, 0.0, 0.0)) * LOG2_10)) - e0) / h,
                  (filmExposure(exp2((l + vec3(0.0, h, 0.0)) * LOG2_10)) - e0) / h,
                  (filmExposure(exp2((l + vec3(0.0, 0.0, h)) * LOG2_10)) - e0) / h);
    vec3 f = e0 - target;
    if (abs(determinant(J)) <= SINGULAR * length(J[0]) * length(J[1]) * length(J[2])) {
      vec3 grey = J[0] + J[1] + J[2];
      float gg = dot(grey, grey);
      if (gg < 1e-12) break;
      l = min(l - vec3(clamp(dot(f, grey) / gg, -MAX_STEP, MAX_STEP)), vec3(LIGHT_MAX));
      continue;
    }
    vec3 step = inverse(J) * f;
    float m = max(max(abs(step.x), abs(step.y)), abs(step.z));
    l = min(l - step * (m > MAX_STEP ? MAX_STEP / m : 1.0), vec3(LIGHT_MAX));
  }
  return exp2(l * LOG2_10);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (uMode == 0 || uMode == 1) {
    ivec2 step = uMode == 0 ? ivec2(1, 0) : ivec2(0, 1);
    vec3 c = uK[0] * fetch(uSource, p).rgb;
    for (int i = 1; i <= uRadius; i++) c += uK[i] * (fetch(uSource, p + step * i).rgb + fetch(uSource, p - step * i).rgb);
    if (uMode == 0) { outColor = vec4(c, 1.0); return; }
    vec4 original = fetch(uThird, p);
    vec3 base = uReset > 0.5 ? (1.0 - uScatter) * original.rgb : fetch(uOther, p).rgb;
    outColor = vec4(base + uWeight * c, original.a);
  } else if (uMode == 2) {
    vec3 x = max(uWb * fetch(uSource, p).rgb * uGain, vec3(0.0));
    outColor = vec4(filmCorrection(uRaw > 0.5 ? lograw(fetch(uSource, p).rgb) : filmExposure(x)), 1.0);
  } else if (uMode == 3) {
    vec3 c = uKs[0] * fetch(uSource, p).rgb;
    for (int i = 1; i <= uRadius; i++) c += uKs[i] * (fetch(uSource, p + uDir * i).rgb + fetch(uSource, p - uDir * i).rgb);
    outColor = vec4(c, 1.0);
  } else if (uMode == 4) {
    vec3 c = uWeight * texture(uSource, vUv).rgb;
    if (uReset < 0.5) c += fetch(uOther, p).rgb;
    outColor = vec4(c, 1.0);
  } else if (uMode == 7) {
    vec3 x = max(uWb * fetch(uSource, p).rgb * uGain, vec3(0.0));
    outColor = vec4(exp2(filmExposure(x) * 3.321928094887362), 1.0);
  } else if (uMode == 6) {
    outColor = vec4(fetch(uSource, p).rgb - fetch(uOther, p).rgb, 1.0);
  } else {
    vec4 src = fetch(uSource, p);
    vec3 x = max(uWb * src.rgb * uGain, vec3(0.0));
    vec3 e = uRaw > 0.5 ? lograw(src.rgb) : filmExposure(x);
    vec3 d = vec3(0.0);
    if (uEdges > 0.0) {
      vec3 own = filmCorrection(e), spread = fetch(uOther, p).rgb;
      vec3 spatial = uStock > 0.5 ? received(own) - received(spread) : own - spread;
      d = uStock > 0.5 ? stockDelta(e, spatial) : spatial;
    }
    if (uRaw > 0.5) {
      vec4 o = fetch(uThird, p);
      vec3 orig = max(uWb * o.rgb * uGain, vec3(0.0)), target = e + uEdges * d;
      vec3 moved = exposedFor(target, orig * exp2((target - filmExposure(orig)) * 3.321928094887362));
      outColor = vec4(uWbInv * moved / uGain, o.a);
      return;
    }
    vec3 moved = x * exp2(uEdges * d * 3.321928094887362);
    outColor = vec4(uWbInv * moved / uGain, src.a);
  }
}
