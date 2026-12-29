# Sharpening's Masking, measured against Capture One

Masking decides how much of the sharpening faint detail and noise receive. This records why it moved
from RawTherapee's contrast mask to darktable's soft threshold over a neighbourhood.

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

*As first shipped, in 0.4.0. The next section replaces the default and the fixed threshold.*

Masking 100 is a threshold of 4.2 L*, so equal fractions of both sliders' travel match at equal blur. The
default went from 10 to 4. Emulsion's default radius (0.5 px) is finer than Capture One's OM-3 default, so the
differences it measures are smaller; 4 keeps the share Capture One's default keeps, to 5 points RMS:

| Share kept | Cat's face, high ISO | Fur | Siding | Branches | Dark street | Sky |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Capture One's OM-3 default | 0.74 | 0.71 | 0.85 | 0.90 | 0.15 | 0.07 |
| Masking 4, now | 0.73 | 0.68 | 0.80 | 0.87 | 0.24 | 0.02 |
| Masking 10, before | 0.90 | 0.84 | 0.94 | 0.97 | 0.38 | 0.03 |

## Following Radius

The fixed threshold matched Capture One only at a similar blur. A finer radius leaves much smaller differences,
so at the default radius of 0.5 px Masking removed most of the sharpening by 20 and nearly all of it by 50.
From `sharpenVersion` 3 the threshold is scaled by how strongly the radius responds to a natural image, whose
amplitude falls as 1 / f^1.2 (Tolhurst, Tadmor and Chao 1992), relative to the 1.19 px blur measured for Capture
One's default radius. Nothing is fitted.

Share-kept error against Capture One's nine raw crops, over six thresholds at equal slider travel (RMS points):

| Radius | 0.4 | 0.5 | 0.6 | 0.8 | 1.0 | 1.19 | 1.5 | 2.0 | 3.0 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed threshold | 51.9 | 34.3 | 23.9 | 13.5 | 7.8 | 5.6 | 7.4 | 11.7 | 16.6 |
| Following Radius | 11.0 | 10.2 | 9.2 | 7.2 | 5.9 | 5.6 | 6.4 | 8.2 | 10.5 |
| Best scale for each radius | 7.6 | 7.1 | 6.5 | 5.6 | 5.3 | 5.5 | 6.4 | 7.9 | 9.8 |

The radius is taken at the source's scale. On the crops at half size, radius 0.8 and a light mask, the full size
keeps 65% of its sharpening; the scaled threshold keeps 70% and one for the full-size radius 26%.

The default Radius went from 0.5 to 0.8 px, and the default Masking to 12: Capture One's OM-3 default is 12.5%
of its slider, and 12.5 is also where the shares agree best at 0.8 px (4 points RMS). Edits from 0.4.0 keep their
radius, and their Masking is converted to the same threshold, rounded to a whole step.

## Limits

- Only Masking was matched. Amount, Radius and the way strong edges are treated are still RawTherapee's.
- Deep shadows keep somewhat more sharpening than in Capture One (the street crop).
- One camera was measured. Edits sharpened before this keep RawTherapee's mask.
