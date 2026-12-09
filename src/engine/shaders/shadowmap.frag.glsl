#version 300 es
// SPDX-License-Identifier: GPL-3.0-or-later
// Shadows' base on the map (shadowmap.ts, mirroring shadowllf.ts): the passes around darktable's
// local Laplacian filter (llcurve, llreduce, llcollapse), by uMode.
// 0: box mean along uDir, radius uR, of all four channels (edges clamped).
// 1: the filter's input from the map's level q (.b of uA): (shadowInput(q), 0, 0, 0).
// 2: the base from q (uA.b) and the filter's change at the finest level (uB.r), and the guided
//    filter's products: (q, base, q², q * base).
// 3: the guided filter's coefficients from the box means of mode 2: (a, b, 0, 0).
precision highp float;
precision highp int;
out vec4 outColor;
uniform sampler2D uA;
uniform sampler2D uB;
uniform int uMode;
uniform ivec2 uDir;
uniform int uR;
uniform float uUnit;
uniform float uOrigin;
uniform float uEps;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (uMode == 0) {
    ivec2 mx = textureSize(uA, 0) - 1;
    vec4 s = vec4(0.0);
    for (int d = -uR; d <= uR; d++) s += texelFetch(uA, clamp(p + uDir * d, ivec2(0), mx), 0);
    outColor = s / float(2 * uR + 1);
  } else if (uMode == 1) {
    outColor = vec4((texelFetch(uA, p, 0).b - uOrigin) / uUnit, 0.0, 0.0, 0.0);
  } else if (uMode == 2) {
    float q = texelFetch(uA, p, 0).b;
    float base = q + uUnit * texelFetch(uB, p, 0).r;
    outColor = vec4(q, base, q * q, q * base);
  } else {
    vec4 m = texelFetch(uA, p, 0);
    float a = (m.w - m.x * m.y) / (m.z - m.x * m.x + uEps);
    outColor = vec4(a, m.y - a * m.x, 0.0, 0.0);
  }
}
