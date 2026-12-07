# Spectral Film: how Emulsion runs spektrafilm

Spectral Film is Emulsion's set of film stocks rendered by
[spektrafilm](https://github.com/andreavolpato/spektrafilm), Andrea Volpato's spectral simulation
of film (GPLv3). Emulsion uses darktable's C port of it, the spektrafilm module
(`src/iop/spektrafilm.c`, `src/common/spektra_sim.c`, `spektra_core.c`) at darktable commit
`c247126f9a7a2c3cdfc0f675a7698c24710438ca`, with data pack 0.3.3. [NOTICE.md](../NOTICE.md) has
the credits.

This page explains how Emulsion runs it and lists every place where Emulsion differs from native
spektrafilm or from darktable, and why.

## What spektrafilm simulates

In order, the same in native spektrafilm, darktable and Emulsion:

1. **Exposure.** The scene's light reaches the film. Each of its three layers records an exposure
   through its own spectral sensitivity.
2. **Scatter and halation.** Inside the emulsion, light spreads a few micrometres sideways
   (scatter). Light that passes through the film reflects off its base and comes back as a red
   glow around highlights (halation).
3. **Development.** The exposure becomes density on the negative. The DIR couplers released where
   the film develops hold back development in the other layers (colour) and, as they spread
   through the emulsion, in the area around them (the adjacency effect: crisper edges).
4. **Grain.**
5. **Printing.** The negative is exposed onto print paper through the enlarger's light, and the
   paper is developed. A slide is not printed.
6. **Scanning.** The print, or the slide, is scanned to RGB. A lab scanner also sharpens (Emulsion's Scanner sharpening checkbox, on when you choose a stock).

Sizes on the film (scatter, coupler spread, grain) are in micrometres, so each image pixel's size
on the film comes from the frame's size (its long edge) and the image's long edge.

## How Emulsion runs it

**Baked tables, applied per pixel.** Emulsion does not run spektrafilm's spectral maths live.
[tools/spektrabake](../tools/spektrabake/README.md) runs darktable's code ahead of time and stores
each stock in a `.film` file:

- **Lattice A:** the scene's light → the film layers' exposure (step 1).
- The film's density curves and coupler data, for development (step 3).
- **Lattice B:** the negative's density → the finished print, including printing and scanning
  (steps 5 and 6). For a slide, B scans the film directly.

The develop pass on the GPU takes each pixel's light through lattice A, the film's own per-pixel
couplers, its density curves and lattice B, in darktable's order. On a crop of a real photo at
full resolution, this matches darktable's render within 0.37/255 on average; the small difference
is the tables' interpolation between grid points (65 points a side; 97 for Vision3 200T and 500T).

**Film structure** (one slider, 100 is the film's own) is steps 2 and 3's spatial part: the scatter
and the couplers' spread. Those depend on neighbouring pixels, so they run in a separate pass over
the whole image ([filmdev.ts](../src/engine/filmdev.ts), `filmdev.frag.glsl`), in darktable's
order on the film's layers. The pass hands its result to the develop pass as a change in light:
it turns the changed exposure back into light by inverting lattice A, and the develop pass takes
that light forwards as above, so the print is darktable's. On the same crop, the change Film
structure makes correlates 0.999 with darktable's.

Why a hand-off rather than one forward chain ([#77](https://github.com/mowerol/emulsion/pull/77)):

- **Speed.** A renderer that ran everything forwards on the film's layers was built first. It
  cost 1.6 to 1.8 s more each time the photo refined at 100%, and most of its extra detail turned
  out to be the scanner's sharpening (see below). The per-pixel renderer was kept.
- **Accuracy.** Film structure runs on the light the film sees, after every adjustment, as
  darktable runs spektrafilm after them. Before #77 it ran before them, and Highlights −31 took
  about 10% off the edge effect.
- **Smooth drags.** The pass's result is kept while other sliders move, and scaled while Film
  structure moves: dragging Film structure went from 16 to 42 fps at Fit.

Inverting lattice A is the one step native spektrafilm and darktable never take. Two failures came
from it and are guarded against: on a black and white film, whose three layers see the same light,
only the brightness can change; and where there is no light at all (at Fit, the Lanczos3 shrink to
screen size dips just below zero beside hard edges), each step is limited, so the pixel stays dark
instead of running off to white.

**The histogram marks the print's range.** A print can't reach past its paper's black and white
(Portra 400's are about 14 and 218 of 255; a slide's film reaches about 3 and 226), so the
histogram dims and hatches what lies beyond them, with a hairline at each edge, and names them
under it ("Paper 14–218", "Film 3–226" for a slide; its tooltip explains them) (`engine/film.ts`
`filmPrintRange`: the stock's print of no light and of the brightest light its tables take,
through Output, as the histogram's luma; Amount below 100 opens them towards 0 and 255). They are
the stock's own limits, for a neutral grey: Whites, Blacks and the curve can carry the photo past
them, and a saturated colour can cross them in one channel.

## Differences

Native spektrafilm's values are its interface's defaults at spektrafilm commit `28bf883`, as
copied in Negs (`data/presets/spektrafilm-gui-default-28bf883.json`). darktable's are its module's
defaults at `c247126`. Emulsion's are what a new edit with a Spectral Film stock gets.

| | Native spektrafilm | darktable | Emulsion | Why Emulsion differs |
| --- | --- | --- | --- | --- |
| Order of the stages | as above | as above | as above | |
| Film model (sensitivities, curves, couplers, papers) | live | live | darktable's code, baked into tables | Speed; matches darktable within 0.37/255 on a test crop |
| Coupler spread | 20 µm, tail 200 µm at 3% | same | same (Film structure 100) | |
| Scatter | on: core 2.2/2.0/1.6 µm, tail 9.3/9.7/9.1 µm | on (with halation) | on, darktable's per-film values (Film structure 100) | |
| How scatter and the coupler spread reach the print | forwards | forwards | a change in light, by inverting lattice A | Speed and smooth drags (above) |
| Frame size (long edge) | 35 mm | 36 mm | 36 mm | darktable's |
| Exposure | automatic, centre-weighted | 0 EV, none automatic | your Exposure, none automatic | darktable's |
| Print exposure normalisation | on | off | off | darktable's |
| Halation | on | on | Halation slider, darktable's model, off by default | Emulsion's rule: halation starts at 0 |
| Grain | on (spektrafilm's) | on (spektrafilm's) | Emulsion's own Film grain, off by default (built-in recipes apply their published grain) | Emulsion's rule: grain starts at 0 |
| Diffusion filter | off | off | the Glow slider (Black Pro-Mist), off by default | |
| Highlight boost | 0 | 0 | none | Off upstream too |
| Glare (viewing light on the print) | on, 3% | off | off | darktable's: a property of the viewing room, and it lifts every black point |
| Scanner sharpening | on, 0.7 px, 0.7 | on, 0.7 px, 0.7 | on, 0.7 px, 0.7 (the Scanner sharpening checkbox under the look; off in edits saved before it) | darktable's radius and strength sliders are one on/off checkbox. As in darktable, the radius is in the photo's pixels, so it shows at 100% and in exports and hardly at Fit |
| Slide scan black and white levels | off | off | on for slides (film version 2) | Slides scanned with darktable's automatic levels |
| Spectral upsampling adaptation | window on, surface off | bandwidth on, surface off | as darktable | |
| Gamut compression | on | on | as darktable, in the tables | |
| Size of a pixel on the film | frame ÷ image long edge | frame ÷ full image long edge, scaled with the zoom | same as darktable | |

Edits saved before film version 2 keep the original tables and Film structure's original
placement, on the light before the adjustments; see [ARCHITECTURE.md](ARCHITECTURE.md).
