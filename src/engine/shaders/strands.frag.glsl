#version 300 es
// SPDX-License-Identifier: GPL-3.0-or-later
// Strand detail: steerable second-derivative filters (Freeman and Adelson 1991) steered by a
// structure tensor. TypeScript twin and provenance: engine/strands.ts; run by engine/strandsgpu.ts.
//
// One step per draw (uMode), images read with texelFetch, borders clamped:
//  0 luminance of uIn (camera RGB) with uLuma, in red
//  1 Gaussian blur of all channels of uIn along uDir, sigma uSigma, radius uRadius
//  2 contrast: uIn.r / max(uFloor, uAux.r)
//  3 tensor products of the central-difference gradient of uIn.r: (gx^2, gy^2, gx gy) times
//    uProductScale, so small gradients survive half floats (the tensor's ratios don't change)
//  4 tensor of the blurred products in uIn: (cos 2t, sin 2t, coherence)
//  5 one scale along x of uIn.r: (g, d1, d2) correlations, taps uG, uD1, uD2 for offsets 0..uRadius
//  6 the same scale along y of uIn (step 5's output) gives Ixx, Ixy, Iyy; steered by the tensor in
//    uAux, weighted (uWeights: faithful across, along, matched across, along) and multiplied by
//    the coherence, added to uAcc (rg: faithful, matched) unless uFirst
//  7 the Amount blend of uOriginal and uDenoised plus uAmount * (uMix.x F + uMix.y M) from uAcc:
//    at most 90% darker, added along the denoised colour fading to grey below uFloor (strandPixel)
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;

uniform int uMode;
uniform sampler2D uIn;
uniform sampler2D uAux;
uniform sampler2D uAcc;
uniform sampler2D uOriginal;
uniform sampler2D uDenoised;
uniform vec3 uLuma;
uniform ivec2 uDir;
uniform float uSigma;
uniform int uRadius;
uniform float uFloor;
uniform float uG[16];
uniform float uD1[16];
uniform float uD2[16];
uniform float uNorm;
uniform vec4 uWeights;
uniform int uFirst;
uniform float uAmount;
uniform vec2 uMix;
uniform float uProductScale;

ivec2 gMax;
vec4 at(sampler2D t, ivec2 p) { return texelFetch(t, clamp(p, ivec2(0), gMax), 0); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  gMax = textureSize(uIn, 0) - 1;
  if (uMode == 0) {
    outColor = vec4(dot(at(uIn, p).rgb, uLuma), 0.0, 0.0, 1.0);
  } else if (uMode == 1) {
    vec4 s = at(uIn, p);
    float total = 1.0;
    for (int x = 1; x <= uRadius; x++) {
      float w = exp(-float(x * x) / (2.0 * uSigma * uSigma));
      s += w * (at(uIn, p + x * uDir) + at(uIn, p - x * uDir));
      total += 2.0 * w;
    }
    outColor = s / total;
  } else if (uMode == 2) {
    outColor = vec4(at(uIn, p).r / max(uFloor, at(uAux, p).r), 0.0, 0.0, 1.0);
  } else if (uMode == 3) {
    float gx = 0.5 * (at(uIn, p + ivec2(1, 0)).r - at(uIn, p - ivec2(1, 0)).r);
    float gy = 0.5 * (at(uIn, p + ivec2(0, 1)).r - at(uIn, p - ivec2(0, 1)).r);
    outColor = uProductScale * vec4(gx * gx, gy * gy, gx * gy, 1.0);
  } else if (uMode == 4) {
    vec3 j = at(uIn, p).rgb;
    float lam = sqrt((j.x - j.y) * (j.x - j.y) + 4.0 * j.z * j.z);
    float safe = max(lam, 1e-12);
    outColor = vec4((j.x - j.y) / safe, 2.0 * j.z / safe, lam / max(j.x + j.y, 1e-12), 1.0);
  } else if (uMode == 5) {
    float c = at(uIn, p).r;
    vec3 s = vec3(uG[0] * c, 0.0, uD2[0] * c);
    for (int u = 1; u <= uRadius; u++) {
      float a = at(uIn, p + ivec2(u, 0)).r, b = at(uIn, p - ivec2(u, 0)).r;
      s += vec3(uG[u] * (a + b), uD1[u] * (a - b), uD2[u] * (a + b));
    }
    outColor = vec4(s, 1.0);
  } else if (uMode == 6) {
    vec3 c = at(uIn, p).rgb;   // (g, d1, d2) along x
    float ixx = uG[0] * c.z, ixy = 0.0, iyy = uD2[0] * c.x;
    for (int u = 1; u <= uRadius; u++) {
      vec3 a = at(uIn, p + ivec2(0, u)).rgb, b = at(uIn, p - ivec2(0, u)).rgb;
      ixx += uG[u] * (a.z + b.z);
      ixy += uD1[u] * (a.y - b.y);
      iyy += uD2[u] * (a.x + b.x);
    }
    vec3 t = at(uAux, p).rgb;  // cos 2t, sin 2t, coherence
    float across = -(0.5 * (1.0 + t.x) * ixx + t.y * ixy + 0.5 * (1.0 - t.x) * iyy) * uNorm;
    float along = -(0.5 * (1.0 - t.x) * ixx - t.y * ixy + 0.5 * (1.0 + t.x) * iyy) * uNorm;
    vec2 d = t.z * vec2(uWeights.x * across + uWeights.y * along, uWeights.z * across + uWeights.w * along);
    outColor = vec4((uFirst == 1 ? vec2(0.0) : at(uAcc, p).rg) + d, 0.0, 1.0);
  } else {
    vec3 original = at(uOriginal, p).rgb;
    vec3 den = at(uDenoised, p).rgb;
    vec3 blend = mix(original, den, uAmount);
    float yd = dot(den, uLuma);
    vec2 acc = at(uAcc, p).rg;
    float d = uAmount * (uMix.x * acc.x + uMix.y * acc.y);
    float y0 = max(yd, 0.0);
    d = max(d, -0.9 * y0);
    outColor = vec4(blend + d * (max(den, 0.0) + uFloor) / (y0 + uFloor), 1.0);
  }
}
