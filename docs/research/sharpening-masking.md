# Sharpening's Masking, measured

Masking decides how much of the sharpening faint detail and noise receive. This records why it moved
from RawTherapee's contrast mask to darktable's soft threshold over a neighbourhood (0.4.0), and from that to
an edge mask, which new edits use. The first sections are about the soft threshold; see "An edge mask" for today's.

## Measurement

Capture One 16.8.0.32's Sharpening Threshold (0 to 12), from exports only: 16-bit sRGB TIFFs at full
size, every other detail tool at 0. A 156-patch grey chart (edges, 4 and 8 px sines, noise, and a hard edge
through noise, at sRGB codes 60, 120 and 190) at 10 thresholds, and nine 768 px crops of four OM-3 raws at 6.
The number compared is the **share of the sharpening kept**: the change at a threshold projected on
the change at threshold 0.

What the exports show:

- The share depends on the ratio of local detail to the threshold. Doubling both gives the same share.
- It eases from nothing to nearly everything over more than a tenfold range of detail; it does not switch.
- It is the same at all three brightness levels.

## Candidates

Lightness is CIE L*. Each candidate got its best single scale.

| Mask | Chart, share error (RMS points) | Photos, mean p95 error (L*) | Photos, worst p95 (L*) |
| --- | ---: | ---: | ---: |
| RawTherapee's contrast mask, as it was | 18.7 | 1.11 | 6.34 |
| The same at its best scale (fitted separately for each) | 17.3 | 1.11 | 6.34 |
| darktable's sharpen threshold, per pixel | **2.6** | 0.97 | 4.05 |
| Neighbourhood shrinkage, squared (James-Stein) | 9.7 | 0.96 | 3.94 |
| Neighbourhood shrinkage, linear | 5.3 | **0.45** | **2.19** |

RawTherapee's mask is a steep switch, so no slider mapping fixes it. darktable's threshold has the right
curve but treats each pixel alone. The linear shrinkage is the same threshold applied to a neighbourhood
(Kowalski, Siedenburg and Doerfler 2013) and is what ships. Its window is the 2 px Gaussian the old mask
was blurred by; windows from 2 to 3 px score the same. At other radii its share error stayed at 4.4 to 5.8
points, against 15.5 to 31.6 for the old mask.

## Slider and default

*As shipped in 0.4.0. New edits no longer use it.*

Masking 100 is a threshold of 4.2 L*, so equal fractions of both sliders' travel match at equal blur. The
default went from 10 to 4. Emulsion's default radius (0.5 px) is finer than Capture One's OM-3 default, so the
differences it measures are smaller; 4 keeps the share Capture One's default keeps, to 5 points RMS:

| Share kept | Cat's face, high ISO | Fur | Siding | Branches | Dark street | Sky |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Capture One's OM-3 default | 0.74 | 0.71 | 0.85 | 0.90 | 0.15 | 0.07 |
| Masking 4, now | 0.73 | 0.68 | 0.80 | 0.87 | 0.24 | 0.02 |
| Masking 10, before | 0.90 | 0.84 | 0.94 | 0.97 | 0.38 | 0.03 |

## An edge mask

In use the soft threshold felt too strong. It takes something off every pixel, so strong edges dim along with
noise, and it was matched at a 1.19 px blur: at Emulsion's 0.5 px default most of the sharpening was gone by
Masking 20. Scaling the threshold with the radius fixed the second problem but not the first. So Masking was
measured again against a second reference raw developer, whose masking leaves edges alone: exports of the same
nine crops at Amount 100, radius 1.0 and six masking settings.

Error in L* when each mask is applied to that developer's own sharpening, p95 as mean / worst crop:

| Masking | 10 | 25 | 50 | 75 | 100 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Soft threshold (0.4.0) | 2.25 / 3.14 | 4.26 / 6.16 | 5.64 / 9.03 | 4.72 / 10.26 | 2.49 / 8.49 |
| Edge mask, as shipped | 0.35 / 0.58 | 0.47 / 0.98 | 0.63 / 1.34 | 0.59 / 1.18 | 0.37 / 0.82 |

RawTherapee's mask with an extra blur, at its best scale for each setting, had mean errors of 0.77, 1.12 and
1.19 at 25, 50 and 75.

The mask is built from published parts: a 1.2 px blur, the morphological gradient (largest minus smallest value
in 3 x 3 pixels; Lee, Haralick and Shapiro 1987, Rivest, Soille and Beucher 1993) of sRGB-encoded brightness,
Perona and Malik's edge function 1 - exp(-(g / K)^2) (1990), and the same blur again. Three values are fitted:
the blur, and the two in the slider's curve K = 0.036 t / (1 - 0.76 t), t being Masking / 100.

In a reduced source the blur is scaled down and K up. At half size the mask then differs from the full-size one
by 0.05 to 0.08 RMS, against 0.16 to 0.20 with K left alone; at a quarter, 0.12 to 0.20 against 0.29 to 0.37.

## Defaults

Radius 0.8, Sharpening 15, Masking 0. Capture sharpening already restores the finest detail on RAWs, so the
unsharp mask is judged on top of it. Amplitude gained over the unsharpened photo in four detailed crops, by spatial
frequency (cycles per pixel), with the p99 change in L*:

| | 0.1-0.2 | 0.2-0.3 | 0.3-0.4 | 0.4-0.5 | p99 change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Second reference's default | 1.34 | 1.87 | 2.35 | 2.63 | 9.7 |
| Capture alone | 1.15 | 1.48 | 2.04 | 2.59 | 6.6 |
| 0.4.0: 20 at 0.5 px, Masking 4 | 1.30 | 1.93 | 3.06 | 4.28 | 11.1 |
| **15 at 0.8 px, Masking 0** | 1.35 | 2.03 | 3.13 | 4.26 | 9.1 |
| 20 at 0.8 px, Masking 0 | 1.42 | 2.21 | 3.51 | 4.89 | 10.5 |
| 10 at 1.0 px, Masking 0 | 1.30 | 1.84 | 2.70 | 3.57 | 7.6 |

15 at 0.8 px is as strong as 0.4.0's default in fine detail with smaller extremes at edges, and is closest to the
reference in the detail that shows at normal viewing. Capture was run on luminance from the reference's
unsharpened export, not on the camera data, so read the table as a comparison and not as exact gains.

## Limits

- Only Masking was matched. Amount, Radius and the way strong edges are treated are still RawTherapee's.
- Deep shadows keep somewhat more sharpening than in Capture One (the street crop).
- One camera was measured. With Masking at 0, high-ISO noise is sharpened a little more than in 0.4.0.
- Edits keep the mask they were saved with: RawTherapee's before 0.4.0, the soft threshold from 0.4.0.
