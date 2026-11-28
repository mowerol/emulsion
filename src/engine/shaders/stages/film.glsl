// Copyright (C) 2026 darktable developers.
// Film stage: a spektrafilm stock from scene light, in place of the neutral sigmoid (the lookups
// are in stages/filmcore.glsl). Mirrors src/engine/film.ts.
// SPDX-License-Identifier: GPL-3.0-or-later

// The stock's print, blended by Amount with the camera profile's (as a look's Amount does).
uniform float uFilmPrintReady;
vec3 blendFilmPrint(vec3 x, vec3 film) {
  return uFilmAmount >= 1.0 ? film : mix(stageToneProfile(x), film, uFilmAmount);
}
// The original per-pixel seam is also used by the standalone shader probe.
vec3 stageFilmPrint(vec3 x) { return blendFilmPrint(x, stageFilm(x)); }
// Film stocks reuse the halation sampler for the film print: their optics run inside it.
#ifdef FILM_PRINT_TEX
vec3 stageFilmPrint(vec3 x, vec2 uv) {
  if (uFilmPrintReady > 1.5)
    return blendFilmPrint(x, filmDevelop(filmExposure(x) + texture(FILM_PRINT_TEX, uv).rgb, vec3(0.0)));
  vec3 film = uFilmPrintReady > 0.5 ? texture(FILM_PRINT_TEX, uv).rgb : stageFilm(x);
  return blendFilmPrint(x, film);
}
#endif
