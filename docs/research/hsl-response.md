# HSL slider response measured against Capture One

The reference is the eight individual bands in Capture One 16.8.0.32's Basic Color Editor. Its Hue range is ±30, Saturation ±80, and Lightness ±50. Emulsion keeps its own displayed ranges and compares equal fractions of travel from zero. For example, Capture One's Saturation +40 is compared with Emulsion's +50. [Capture One AppleScript documentation](https://support.captureone.com/hc/en-us/articles/360002681418-Capture-One-Workflow-Automation-with-AppleScript)

## Measurement

Capture One exported a neutral reference and 96 uncompressed 16-bit sRGB TIFFs from a scratch session. Each edit used one band, one axis and one position at ±50% or ±100% of travel. AppleScript readback verified the selected band and value. The chart has 864 patches at 5° sRGB HSL hue intervals, four lightness levels and three saturation levels. The comparison uses the center of each patch.

REA decoded a byte-identical copy of the shipped Color Editor NIB. Evidence `ev_ebd083e5a37d63b332f266f40e05e1a9ce36b4b523e251b1b98cefcb118956fd` identifies the Basic Hue, Saturation and Lightness control outlets. The archived graph has partial hierarchy coverage. The exports establish pixel behavior independently of the archived UI.

The bands differ in width and center. At half-travel positive Hue, Capture One's response was above half its peak over about 30° of sampled sRGB hue for red, orange, yellow, and cyan, compared with about 100° for green and 45° for blue. Widths are derived from the median color difference across the four lightness levels at the chart's middle saturation. Equal slider strength alone cannot reproduce those selection boundaries.

## Emulsion calibration

The calibrated controls keep darktable's guided chromaticity and use the same eight reference swatches for Hue, Saturation and Brightness. Each input hue blends between the two bracketing swatches, with a smooth falloff. This limits distant-band spill without shifting the hue centers based on a particular image. Fits used six chart bands and reserved orange and cyan to check generalization.

| Adjustment | Original at full travel | Calibrated at full travel |
| --- | ---: | ---: |
| Hue shift in UCS degrees | ±36° | ±24° |
| Saturation parameter in the equalizer | 0.50 to 1.50 | 0.40 to 1.80 before gamut taper |

Actual color changes depend on the pixel and how much it lies within the band. A positive Saturation correction is weighted by the squared remaining fraction of the working-gamut saturation limit. This gives a larger boost to subdued colors and eases off near the boundary. The taper applies to increases, so desaturation can still take vivid colors to gray.

For each app, the chart comparison subtracts the color of its zero-adjustment reference in OKLab and compares those changes. Emulsion uses the actual TypeScript equalizer over uniform patches, after converting the Capture One reference to scene-linear Rec.2020. This isolates the HSL adjustment from RAW profiling, film looks and the rest of the display pipeline. It does not verify full RAW renders, mixed adjustments, or the Advanced and Skin Tone tools.

| Adjustment | All patches, original → calibrated | Orange and cyan, original → calibrated | Strongly affected patches, original → calibrated |
| --- | ---: | ---: | ---: |
| Hue | 1.689 → 0.957 | 0.747 → 0.490 | 4.598 → 4.040 |
| Saturation | 1.948 → 0.943 | 1.127 → 0.770 | 4.366 → 2.462 |
| Brightness | 3.758 → 2.179 | 1.860 → 1.760 | 12.454 → 6.826 |

The numbers are RMS differences in the change vector, with OKLab scaled by 100. A strongly affected patch is at or above half the peak response for its particular band, axis and slider position. All three controls improved across the chart and on the two reserved bands.

## Hue and Saturation follow-up

An initial preview changed just the slider strengths for Hue and Saturation. Against that preview, using the reference hue bands and the positive Saturation taper reduced whole-chart error by 36% for Hue and 46% for Saturation. On the reserved bands, error fell 26% and 22% respectively. On the most strongly affected patches, error fell 12% for Hue and 42% for Saturation.

## Brightness response

The first preview reduced Brightness's original gain, bringing the chart error from 3.758 to 3.653. Its error on strongly affected patches rose from 12.454 to 12.672. In Capture One's chart, for example, Green Lightness +25 raised the medium-saturation green patch by 7.3 L* in the shadows, 15.1 L* in the brighter midtones and 8.1 L* in the highlights. The equalizer's original brightness gain applies a different relationship between tone and chroma.

The revised Brightness uses the same guided filters as the equalizer. Its selection blends neighboring reference swatches drawn from the sRGB hue wheel, expressed in darktable UCS. An equal offset in the three perceptually encoded Rec.2020 channels varies with their spread and a smooth midtone weight. This gives chromatic midtones more adjustment and tapers the effect near black, white and gray. The choice of response was evaluated on the chart and calibrated on the same six training bands. Against the first preview, whole-chart Brightness error fell by 40%, and error on the most strongly affected patches fell by 46%. Orange and cyan were held out and improved by 6%. At half travel on the brighter green midtone, Capture One moved +15.1 L*, the first preview moved +6.3 L*, and the revised preview moved +14.0 L*.

New HSL edits use the calibrated response from their first adjustment. Edits and looks saved before the calibration retain the original rendering. Edits made in the development preview use the revised HSL response. Resetting HSL clears the saved adjustment so the next edit uses the calibration.
