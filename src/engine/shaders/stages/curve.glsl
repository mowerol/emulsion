// SPDX-License-Identifier: GPL-3.0-or-later
// Point curve on the display image: the master curve, then each channel's own.
// The lookup table holds (master, red, green, blue) for 256 input steps; it is
// sampled from darktable's monotone spline in src/film/curve.ts. It is a uniform array, read
// linearly between steps as a filtered texture was, so the develop pass keeps a texture unit
// for Film structure (16 is the limit).

uniform float uCurveOn;
uniform vec4 uCurve[256];

float curveAt(float v, int k) {
  float p = clamp(v, 0.0, 1.0) * 255.0;
  int i = int(floor(p));
  vec4 t = mix(uCurve[i], uCurve[min(i + 1, 255)], p - float(i));
  return t[k];
}

vec3 stageCurve(vec3 d) {
  if (uCurveOn < 0.5) return d;
  return vec3(curveAt(curveAt(d.r, 0), 1), curveAt(curveAt(d.g, 0), 2), curveAt(curveAt(d.b, 0), 3));
}
