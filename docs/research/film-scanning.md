# Lab scanning of a negative: what a Frontier or Noritsu does, and what "correct" means for a Scan mode

Research for Oli, 29 November 2026. Not legal advice. It builds on [spektrafilm.md](spektrafilm.md), [spektrafilm-2026-11.md](spektrafilm-2026-11.md) and [film-stock-options.md](film-stock-options.md), and does not repeat them.

**Short answer.** A lab scanner does not measure a standard density. It measures *scanner density*: the log of the light its own narrowband LEDs and sensor see through the negative. Frontier and Noritsu both use red, green, blue and infrared LEDs with CCD sensors, and neither publishes the LED spectra. From there, every documented inversion (Fuji's and Noritsu's patents, darktable's negadoctor, RawTherapee) works the same way. It subtracts the film base in density. It balances grey with a per-channel gain and offset in density, estimated per frame (and in Fuji's patents, pooled across the roll). Then it applies a tone table and a colour conversion. Fuji's patents add per-film-type tables that straighten the film's curve, and a dynamic range compression of large-area contrast. A grounded Scan mode can therefore compute scanner densities spectrally from spektrafilm's dye and base spectra. Use **ISO Status M** responsivities as the stand-in read, since the profiles' curves are Status M and Status M is the narrowband standard for negatives. Invert with **darktable's negadoctor**, with Dmin and D max taken from the stock's own data. That part rests on standards, patents and upstream code. What a Frontier or Noritsu adds on top (LED spectra, tone tables, colour matrices, auto-balance constants) is not published. It needs measured scans before any preset may carry those names. No spektrafilm, darktable or vkdt code inverts a negative the way a lab scanner does.

Sources, read at these commits or versions (unmarked links point at them):

- darktable [`c247126`](https://github.com/darktable-org/darktable/tree/c247126f9a7a2c3cdfc0f675a7698c24710438ca): `src/iop/negadoctor.c`, `src/iop/spektrafilm.c`, `src/common/spektra_sim.c`. Data pack darktable-org/darktable-spektrafilm [`b15cfe1`](https://github.com/darktable-org/darktable-spektrafilm/tree/b15cfe18fb35ec15084f78c986b0ebc730338e6e/packs/0.3.3/profiles) (packs/0.3.3).
- spektrafilm `main` [`3bb2c2d`](https://github.com/andreavolpato/spektrafilm/tree/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc), `dev` [`6cd00c8`](https://github.com/andreavolpato/spektrafilm/tree/6cd00c8d4f30b5b550f50f4bbd3753c9f2a48507), `experimental` [`28bf883`](https://github.com/andreavolpato/spektrafilm/tree/28bf883e1672e884307edc75852549376e13644e), and the initial public commit [`63e0b34`](https://github.com/andreavolpato/spektrafilm/tree/63e0b34ae30775266e8482ff05d7f6dc6758e34c) (for its densitometer tables).
- RawTherapee `dev` [`ed85e66`](https://github.com/Beep6581/RawTherapee/tree/ed85e6628fdc7a7ef305cb8c32c7075f70111abf); ART [`62b37f1`](https://github.com/artraweditor/ART/tree/62b37f16a819e0c6a0c0331152f968b3a611e1d9); vkdt [`b10a84a`](https://github.com/hanatos/vkdt/tree/b10a84a461d8193783023758137fdc2b3ffcae5b); Filmulator [`57fbaec`](https://github.com/CarVac/filmulator-gui/tree/57fbaec57555432d86d3aa632990cd8fa09114ad); colour-science [`136aa0b`](https://github.com/colour-science/colour/tree/136aa0beccd772355d7abbab17655c93b16a6b9f); torarin/fujirawconvert [`368e992`](https://github.com/torarin/fujirawconvert/tree/368e9924305cc7eea23e63bff6cc76c26e1a0702).
- Standards. These are free from SMPTE's public archive: [ST 2065-2:2020](https://pub.smpte.org/doc/st2065-2/20200527-pub/) (APD, PDF plus CSV tables), [ST 2065-3:2020](https://pub.smpte.org/doc/st2065-3/20200909-pub/) (ADX) and [RP 180-1999](https://pub.smpte.org/pub/rp180/rp0180-1999_stable2006.pdf) (printing density, archived 2006). ISO 5-3:2009 (Status A and M) is paywalled and was not read; its tables come here through a secondary copy (section 2).
- Patents (Google Patents). Fuji: [US5475493](https://patents.google.com/patent/US5475493A/en), [US6160634](https://patents.google.com/patent/US6160634A/en), [US6101273](https://patents.google.com/patent/US6101273A/en), [US6665434](https://patents.google.com/patent/US6665434B1/en), [US6791721](https://patents.google.com/patent/US6791721B1/en), [JP2000347321A](https://patents.google.com/patent/JP2000347321A/en), [US6987589](https://patents.google.com/patent/US6987589B2/en), [US6373992](https://patents.google.com/patent/US6373992B1/en), [US7039869](https://patents.google.com/patent/US7039869B2/en) (section 8). Fujifilm's [Crystal Archive Type CA datasheet](https://asset.fujifilm.com/www/br/files/2020-02/9251484a0eda6ebb4b47cc6fec73173a/Fujicolor_Crystal_Archive_Type-CA-Data-Specs.pdf) (section 8). Noritsu: [US7108399](https://patents.google.com/patent/US7108399B2/en), [CN100447813C](https://patents.google.com/patent/CN100447813C/en). Kodak: [US2571697](https://patents.google.com/patent/US2571697A/en), [US4945406](https://patents.google.com/patent/US4945406A/en).
- Manufacturer documents: the Fujifilm SP-3000 condition setup and maintenance manual ([ManualsLib](https://www.manualslib.com/manual/2228963/Fujifilm-Sp-3000.html)), the Fujifilm [Frontier SP500 specifications](https://www.fujifilm.com/us/en/business/photofinishing/digital-lab-solutions/frontier-sp500/specifications), the [Noritsu scanner page](https://www.noritsu.eu/hardware/noritsu-film-scanner.html) (EU distributor), and Kodak's [Portra 400 datasheet E-4050](https://www.freestylephoto.com/static/pdf/product_pdf/kodak/e4050_Kodak_Portra_400.pdf) (January 2025).
- Peer-reviewed: A. Plutino, "Color systems for motion picture film digitization: A critical review", *Color Research & Application*, 2024, [doi:10.1002/col.22946](https://doi.org/10.1002/col.22946).

## 1. How lab scanners read a negative

**Fujifilm Frontier.**

- *SP-3000* (the scanner of the Frontier 570 and LP5000-series lines). The manual lists the light source as a "High luminance LED type, diffusion box". The sensor is a "Newly developed Super CCD Honeycomb (Area type), with precision pixel shifting system" (manual, p. 46). The same manual has a colour balance set "for each input film type (negative, reversal or B/W negative)" and a "Special Film Channel Setting" (pp. 23-24).
- *SP-500.* Fujifilm's spec page lists an area CCD with a precision pixel shifting system and an LED light source.
- *What the patents describe.* Fuji's [US6791721](https://patents.google.com/patent/US6791721B1/en) (priority 1999) describes this design: a monochrome area CCD, and R, G, B and IR LEDs that are "separately lit in turn" through a diffusion box. No colour filters are used. Each LED's output is set from the prescan and held by feedback, through drive current or CCD integration time. IR flags dust and scratches. The patent gives no wavelengths. It is my inference, not documented, that this is the SP-3000's design. It matches the manual on every point the manual covers.
- *Log conversion.* [US6665434](https://patents.google.com/patent/US6665434B1/en) (Fuji, priority 1999) describes a dark correction, then a "density conversion to logarithmically convert the darkness corrected data into data representing density values", then shading correction. It also describes a prescan that sets the fine-scan conditions.
- *Raw data (secondary).* The SP-3000's raw CCD dump (service menu 2241) holds 10 bits per channel in one, two, four or eight pixel-shift fields ([fujirawconvert](https://github.com/torarin/fujirawconvert/blob/368e9924305cc7eea23e63bff6cc76c26e1a0702/fujiRawConvert.cpp#L196-L239)). That reverse-engineered tool *assumes* the codes are "units of 0.002 density, like Cineon" (its own comment). This is plausible given US6665434's log conversion, but unconfirmed.

**Noritsu.**

- *LED line light and line CCD.* [US7108399](https://patents.google.com/patent/US7108399B2/en) (Noritsu, priority 2003) describes linear LED arrays: green, blue, two red LED types "combined" over 620-750 nm, and IR at 830-950 nm. They light "a three-line type CCD line sensor" plus a one-line IR sensor. The text gives green as 400-480 nm and blue as 520-560 nm, which looks swapped. The negative light level is set "at or near the CCD's maximum usable level", higher than for slides. One mode setting holds for all channels; no per-channel feedback is described.
- *Area CCD and filter wheel.* [CN100447813C](https://patents.google.com/patent/CN100447813C/en) (Noritsu, priority 2003) describes a different reader: a two-dimensional CCD behind a motor-switched R/G/B filter, with 16-bit A/D.
- *Which product.* No Noritsu document I found ties either patent to the HS-1800, LS-600 or LS-1100. The distributor page lists only resolutions, capacity and Digital ICE. A secondary write-up calls the HS-1800 a line scanner "containing different lines for red, green, blue, and presumably infrared light" ([Lucky Box, 2023](https://luckybox.substack.com/p/mini-deep-dive-the-noritsu-hs-1800)), which fits US7108399.

**What quantity they measure.** It is *scanner density* in the sense of [ST 2065-2](https://pub.smpte.org/doc/st2065-2/20200527-pub/) Note 4: the log of the transmittance integrated against "the spectral responsivities of a scanner", normalised by the scanner alone. Fuji's patents subtract the base measured in the prescan from every pixel's density ([US5475493](https://patents.google.com/patent/US5475493A/en), priority 1993: "correction is performed by subtracting the base density of the negative film"). Noritsu "moves" its LUTs by the film base density (CN100447813C). Neither maker calls the quantity Status M, printing density or APD in anything I found. The LED spectra are not published. The often-quoted "630 nm red, 465 nm blue" for the SP-3000 ([scanlight](https://jackw01.github.io/scanlight/)) traces back to an unlabelled graph in a [pixls.us post](https://discuss.pixls.us/t/input-color-profile-to-use-for-negatives/20271/13) with no stated source. It carries little weight.

**Output depth (secondary, low weight).** Labs and owners report 8-bit JPEG/TIFF from a standard SP-3000 setup, and 8- or 16-bit TIFF from the HS-1800 ([arthurgphoto](https://arthurgphoto.com/film-scan-comparison-noritsu-vs-frontier/)). I found no manufacturer statement.

## 2. Which density standard models which read

| Metric | Models | Peaks (R, G, B) | Where the table is | Free? |
| --- | --- | --- | --- | --- |
| ISO 5-3 **Status M** | Materials "intended for printing" (RP 180's words); narrowband | about 642, 545, 451 nm* | ISO 5-3:2009. A digitised copy, cited to Giorgianni, Madden & Kriss, *Digital Color Management* (Wiley 2009) p. 335, is in spektrafilm's [initial commit](https://github.com/andreavolpato/spektrafilm/tree/63e0b34ae30775266e8482ff05d7f6dc6758e34c/agx_emulsion/data/densitometer) | No (ISO) |
| ISO 5-3 **Status A** | Prints and transparencies for viewing | about 624, 532, 442 nm* | Same | No |
| SMPTE **RP 180-1999** | Printing density of motion picture negatives and intermediates | 670, 530, 430 nm | Table 1, 360-740 nm at 10 nm | Yes |
| SMPTE **ST 2065-2** (APD) | Vision, Eterna and F-CP print films, B&H Model C lamp house, Wratten 2B | 692, 550, 466 nm (my reading of the CSV) | `st2065-2a-2020.csv`, 360-730 nm at 2 nm, with Eq. (1) | Yes |
| SMPTE **ST 2065-3** (ADX) | An encoding of Dmin-subtracted APD | — | ADX10 = round(k·(APD − APD_Dmin)·500 + 95), k = 1.00, 0.92, 0.95 (Eq. 2) | Yes |
| Kodak **Cineon** | Printing density of 1990s print stocks | — | 10 bits at 0.002 D per code; display white 685, black 95, 300 codes per decade (film gamma 0.6) in [colour-science](https://github.com/colour-science/colour/blob/136aa0beccd772355d7abbab17655c93b16a6b9f/colour/models/rgb/transfer_functions/cineon.py#L49-L99), citing Sony Imageworks | Spectra never published |

\* Read off the digitised tables, so only good to a few nm.

What the standards say about each other:

- *RP 180.* "Status M densities can only approximate printing densities for most materials." Its table "serves as an aim point for designing the spectral responses of film scanners". It defines printing density as PD = log10 of the responsivity-weighted transmittance ratio, relative to 100 % or to Dmin.
- *ST 2065-2.* Conversions between Status M, scanner density and APD "are product specific: a separate transformation needs to be determined for each sample". They take the form of a matrix plus offset, polynomials or 3D LUTs, and "will likely be imperfect" (Note 3).
- *Cineon.* Its "Cineon Printing Densities are based on film stocks that are no longer manufactured, and the corresponding spectral sensitivities were never fully specified". Its scanner was "designed to be very close to the printing density response" so that a recorded print matches an optical one (Plutino 2024, pp. 2-3). Kennel's Kodak note "Conversion of 10-bit Log Film Data to 8-bit Linear or Video Data for the Cineon Digital Film System" (v2.1, 1995) was not reachable. Its numbers here come from code and Plutino.

**Which one matches which reader.** *Print stock* sees printing density: its own spectral sensitivity times the printer lamp. RP 180 and APD are that for cinema print film. For RA-4 paper, spektrafilm's paper sensitivity times its enlarger lamp *is* that paper's printing density. Its Portra Endura red sensitivity peaks at 705 nm ([profile](https://github.com/darktable-org/darktable-spektrafilm/blob/b15cfe18fb35ec15084f78c986b0ebc730338e6e/packs/0.3.3/profiles/kodak_portra_endura.json)). A *minilab scanner* matches none of the standards. It reads three narrow LED bands. In kind, the nearest standard is Status M, the narrowband metric for printing negatives. That is my inference. Noritsu's two red LED types spanning 620-750 nm may be an attempt to reach toward the paper's deep-red sensitivity. That is also my inference.

**Is spektrafilm's data enough? Yes for Status M and APD, with one gap.**

- *What the profiles hold.* Negative profiles declare `"densitometer": "status_M"` and papers `"status_A"`. Kodak's datasheet curves are also "Densitometry: Status M" (E-4050). Each profile has dye spectra (`channel_density`) at 5 nm over 385-745 nm and a base spectrum (`base_density`).
- *The gap.* In the still negatives the base spectrum stops at 680-720 nm: Ektar at 680, Portra 400 and Gold at 700, Pro 400H at 715. Vision3 500T runs to 780. darktable's engine treats a missing wavelength as zero light ([spektra_sim.c L3087-3092](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/common/spektra_sim.c#L3080-L3099)).
- *Our check.* I applied Eq. (1) of ST 2065-2 with the digitised Status M tables to the pack's Portra 400 spectra (each unit dye alone, then the base). The numbers below are mine and not upstream's, so they should be re-run in the bake tool before anyone relies on them.

| Portra 400 | Status M R, G, B | APD R, G, B |
| --- | --- | --- |
| Unit cyan dye | 1.00, −0.01, 0.01 | 1.20, −0.02, 0.01 |
| Unit magenta dye | 0.01, 1.13, 0.00 | −0.01, 1.08, 0.01 |
| Unit yellow dye | 0.00, 0.00, 1.04 | 0.00, 0.01, 1.03 |
| Base | 0.19, 0.62, 0.80 | 0.21, 0.62, 0.79 |

- *Reading the table.* The profile's dye scale is Status M (cyan reads 1.00). APD's red reads the cyan dye about 20 % denser. Gold 200 and Pro 400H come out the same way (1.19). The base covers 99 % of Status M's red responsivity but only 84 % of APD's red for Portra 400 and Gold 200. Any red channel reading past 700 nm needs the base extrapolated, which would be a deviation from the data.

## 3. How lab scanners invert and render

The patents describe one pipeline in several pieces. They show what Fuji and Noritsu developed. They do not prove what current production firmware runs.

- **Film-type tables that straighten the film** (Fuji [JP2000347321A](https://patents.google.com/patent/JP2000347321A/en), priority 1999). Characteristics of each film type, "stored in advance", give a gradation correction table. It adjusts each channel's gamma over the linear part of the curve to fix grey balance. It also corrects the toe and shoulder "so as to correspond to the linear region". If the film's development is unknown, conditions come from image data such as average density. The order is then this table, colour gradation, "hypertone" and "hypersharpness". The SP-3000 manual's per-film channels are consistent with this, though that link is my inference.
- **Roll-pooled grey balance and scene balance** (Fuji [US6160634](https://patents.google.com/patent/US6160634A/en), Terashita, priority 1995).
  - The film type is read from a bar code or magnetic data.
  - Prescan pixels are sorted by green density. Near-neutral pixels' red and blue means are accumulated per level, per film type, across frames. Smoothing gives red-versus-green and blue-versus-green balance curves. A "standardizing curve" supplies "an average gray density balance of the negative film in general".
  - Highlight and shadow reference points are the maxima and minima, or the 5 % and 95 % points of the histogram. They map to fixed recording densities.
  - That table is composed with "gradation curve data", which "corresponds to the characteristic curve of a photographic film". It is then shifted per image so that "a main subject density Dp0 … is converted into a value Dpr", predetermined for each recording medium.
- **Grey axis fit** (Fuji [US6665434](https://patents.google.com/patent/US6665434B1/en), Yamaguchi, priority 1999).
  - Each channel is normalised by its frame's minimum and maximum density.
  - Highly saturated pixels and their hue neighbours are removed. The remaining grey candidates are weighted and pooled across the roll.
  - A weighted least-squares line is fitted as the grey axis in RGB density. Green is kept, and red and blue are corrected linearly: D_r' = α·D_r + β, and the same for blue.
  - A separate step corrects for tungsten or fluorescent light. The fit is kept linear on purpose.
- **Dynamic range compression** (Fuji [US6101273](https://patents.google.com/patent/US6101273A/en), Matama, priority 1995). This is the digital counterpart of dodging. A low-pass luminance of 0.5-2 mm on the film is compressed in density with a LUT that pivots near a flesh-tone level. The amount is set from the prescan's dynamic range, and it is zero below a threshold. Detail above the filter's band is kept. The goal is to fit the scene into the output material's range.
- **Noritsu** (CN100447813C). The film base is removed by shifting the LUTs. A grey balance extracts achromatic pixels and applies a gradation LUT. It also judges whether a frame was lit by another light source. I found no Noritsu patent that documents its automatic exposure and colour setup ([CN1638424A](https://patents.google.com/patent/CN1638424A/en) is operator-picked correction strengths).
- **Kodak's printer scene balance.**
  - Evans' [US2571697](https://patents.google.com/patent/US2571697A/en) (filed 1946) integrates the whole frame's light and sets the printer so it "prints as gray": the integrate-to-grey method.
  - Bartleson & Huboi, "Exposure determination methods for color printing: the concept of optimum correction level", *J. SMPTE* 65:205-215 (1956, [record](https://journal.smpte.org/periodicals/Journal%20of%20the%20SMPTE/65/4/6/)), frame full correction as a compromise across a population of negatives. They balance the colour casts that full correction removes against the subject failures it causes. I read only the abstract.
  - Cok's [US4945406](https://patents.google.com/patent/US4945406A/en) (Kodak, priority 1988) applies a printing-density scene balance to CCD scans. It averages 80 blocks, converts them to printing density with a 3×3 matrix and an offset, and balances along neutral, green-magenta and illuminant axes.

**What they share.** Every method works in density. Every method subtracts the base. Grey balance is a per-channel gain and offset in density (two points, or a fitted line). The automatic parts depend on each image, and on the roll in Fuji's case.

## 4. Open implementations

- **darktable negadoctor** ([negadoctor.c](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/negadoctor.c)).
  - *Purpose.* It inverts camera or scanner captures of negatives "based on Kodak Cineon densitometry algorithm", after input colour profiling ([L40-54](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/negadoctor.c#L40-L54)). It cites Kodak's sensitometry workbook, a Cineon PDF and an openexr-devel post for the soft clip.
  - *Model per pixel* ([L238-324](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/negadoctor.c#L238-L324)). With D = log10(Dmin/T), the density above the base: d = −D·wb_high/D_max + offset·wb_high·wb_low. The print is (exposure·(1 + black − 10^d))^gamma, then a soft clip above the "gloss" threshold.
  - *Parameters* ([L70-91](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/negadoctor.c#L70-L91)). Dmin is the base colour. wb_low and wb_high are shadow and highlight balance. D_max is the film's density range. Offset is "scan exposure bias", black is "paper black", gamma is "paper grade", soft_clip is "paper gloss" and exposure is "print exposure adjustment".
  - *Colour-film preset* ([L394-425](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/negadoctor.c#L394-L425)). Dmin (1.13, 0.49, 0.27), D_max 1.6, offset −0.05, grade 4, gloss 0.75, exposure 0.9245, black 0.0755.
  - *Pickers* ([L655-757](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/negadoctor.c#L655-L757)). They set D_max from the densest area, offset from the clearest area, and wb_low and wb_high so that a picked shadow and a picked highlight come out neutral. That is a two-point version of Fuji's per-channel affine balance.
  - *Limits.* It has no spectral model and no film data.
- **RawTherapee film negative** ([filmnegativeproc.cc L215-295](https://github.com/Beep6581/RawTherapee/blob/ed85e6628fdc7a7ef305cb8c32c7075f70111abf/rtengine/filmnegativeproc.cc#L215-L295), Alberto Romei 2019).
  - *Model.* out_c = m_c · in_c^(−p_c). The defaults are p_G = 1.5, p_R = 1.5·1.36 and p_B = 1.5·0.86 ([procparams.cc L2724-2731](https://github.com/Beep6581/RawTherapee/blob/ed85e6628fdc7a7ef305cb8c32c7075f70111abf/rtengine/procparams.cc#L2724-L2731)). The multipliers send a reference (the film base, or the channel medians) to a target. Medians go to 1/24 of full scale.
  - *In density terms.* It is linear in density with a per-channel slope, and has no toe or shoulder.
  - *ART* ([L230-300](https://github.com/artraweditor/ART/blob/62b37f16a819e0c6a0c0331152f968b3a611e1d9/src/engine/filmnegativeproc.cc#L230-L300)) has the same model.
- **vkdt.**
  - `negative` computes density = ln(Dmin/rgb) and output = 1 − e^(−density). Its own readme calls it "a quick hacky inversion" ([readme](https://github.com/hanatos/vkdt/blob/b10a84a461d8193783023758137fdc2b3ffcae5b/src/pipe/modules/negative/readme.md), [main.comp](https://github.com/hanatos/vkdt/blob/b10a84a461d8193783023758137fdc2b3ffcae5b/src/pipe/modules/negative/main.comp)).
  - `filmsim`'s "expose and scan negative" outputs the orange negative, not a positive ([readme](https://github.com/hanatos/vkdt/blob/b10a84a461d8193783023758137fdc2b3ffcae5b/src/pipe/modules/filmsim/readme.md)).
- **spektrafilm.**
  - *No branch has a lab-scan inversion.* `scan_film` on a negative scans it colorimetrically, base and all: the orange negative.
  - *`experimental`* adds "convert-film" routes ([params_schema.py L183-218](https://github.com/andreavolpato/spektrafilm/blob/28bf883e1672e884307edc75852549376e13644e/src/spektrafilm/runtime/params_schema.py#L183-L218), [L270-330](https://github.com/andreavolpato/spektrafilm/blob/28bf883e1672e884307edc75852549376e13644e/src/spektrafilm/runtime/params_schema.py#L270-L330)). They go the other way: a camera scan of a real negative is inverted back to film density, then printed. One route, `scan_minus_base`, drops the base ("base subtraction itself is WIP"; [scanning.py L115-147](https://github.com/andreavolpato/spektrafilm/blob/28bf883e1672e884307edc75852549376e13644e/src/spektrafilm/runtime/stages/scanning.py#L115-L147)). Its comments cite private "c40_film_inversion" studies.
  - *Discussions and issues.* Discussions are off. No issue mentions Frontier, Noritsu or scanner inversion.
- **darktable spektrafilm.** "Scan the film (skip print)" views the developed film with no inversion ([spektrafilm.c L173](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/spektrafilm.c#L173), [L226](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/iop/spektrafilm.c#L226)).
- **Filmulator** simulates development from RAW files and does not invert negatives ([README](https://github.com/CarVac/filmulator-gui/blob/57fbaec57555432d86d3aa632990cd8fa09114ad/README.md)). It is not relevant here.

## 5. How scans differ from optical prints

Grounded:

- **Latitude.** This is our calculation from the pack's curves, which spektrafilm fitted to datasheets.
  - Portra 400 spans about 3.9 log10 exposure (13 stops) between 2 % and 98 % of its density range. That range is 1.8-2.2 Status M above base, at a gamma of 0.60-0.69.
  - Portra Endura paper takes only 1.2-1.6 log10 exposure between its own 2 % and 98 % points, at Status A gammas of 2.5-3.2.
  - At a negative gamma of about 0.6, that window holds about 2.0-2.6 log10 of scene (7-8.5 stops). Everything else lands in the paper's toe and shoulder.
  - A scanner has no paper window. It reads the full density range. A 10-bit code at 0.002 D per code covers 2.05 D. Its tables then choose the mapping, and Fuji's compression (US6101273) squeezes large-area contrast into the output.
  - So a scan can hold highlights and shadows that a straight print clips. How much a given lab keeps is unknown.
- **Contrast.** A print's curve is the paper's characteristic curve (Status A gamma 2.5-3.2 against the negative's 0.6). A scan's curve is the lab's gradation table. In Fuji's patents that table first straightens the film's own curve per film type (section 3). So part of the stock's toe and shoulder that a print would show may be removed.
- **Colour.**
  - A print sees the paper's printing density; Endura's red peaks at 705 nm in the pack. A scanner sees its LED bands and then applies a colour conversion. Fuji lists "density and color conversion processings including gradation conversion and color conversion" (US6665434). The matrices are not published.
  - The same dye stack reads differently under the two: in our calculation, Portra's cyan dye reads 20 % denser in APD red than in Status M red. So the colour of a scan and of a print differ even before any lab styling.
  - Kodak itself says Portra 400 is "optimized for printing to" Endura papers, and is "Ideal for scanning" (E-4050).
- **Balance.** Both are balanced per frame. Printers have done it since Evans and Bartleson & Huboi, and scanners do it in density (section 3). Neither is a fixed transform, so a baked LUT can only stand for a "locked" setting.
- **Cinema is different by design.** The Cineon scanner was built to read printing density so that a digital print would match the optical one (Plutino 2024). Minilab scanners have no such goal in anything I found.

Opinion, not measured: Frontier scans are often called punchy, warm and saturated, and Noritsu scans flatter, more neutral and better at shadow detail ([arthurgphoto, 2025](https://arthurgphoto.com/film-scan-comparison-noritsu-vs-frontier/); [light leaks](https://lightleakss.substack.com/p/scanning-35mm-film-noritsu-vs-frontier)). Neither shows charts, and neither separates the scanner from the lab's settings. Emulsion's current Frontier and Noritsu finishes are eye-tuned along those lines ([scanners.ts](../../src/film/scanners.ts)).

## 6. What it takes to validate

- **Target and bracket.**
  - Shoot an X-Rite ColorChecker 24, ideally with a separate grey step chart, in daylight.
  - Use one roll per stock and bracket −3 to +5 stops in 1-stop steps at box speed. The negative's latitude is lopsided toward overexposure, and the frames will separate the film model from the scanner.
  - Shoot a RAW of the same scene and light on Oli's camera. That RAW is Emulsion's input, so the comparison runs end to end.
  - Leave unexposed frames for the base. A lab's normal C-41 is fine, but note the lab.
- **Two scans of the same roll.**
  - *Locked.* Auto setup off, one fixed correction for every frame, and hypertone, sharpening, DR compression and Digital ICE off. This shows the lab's fixed tone and colour tables, and the bracket shows its curve.
  - *Default.* The lab's normal auto scan, which is what people know.
  - Record the scanner model, the software (FDI or EZ Controller), the film channel or film type chosen, and the output colour space. Ask for 16-bit TIFF from a Noritsu. From an SP-3000, a raw menu-2241 dump read with fujirawconvert is worth asking for, but few labs can do it (secondary).
- **Measure the negative.** Read the base and the grey patches of each bracket frame with a Status M densitometer or a spectrophotometer. That checks spektrafilm's predicted densities on their own, before any scanner question.
- **Published datasets: none found.** I found no open Frontier or Noritsu scan set of a known target. Profile vendors use their own: Lumenary's library says it uses a Portra 400 chart negative scanned on a Frontier SP-500 ([Film Stock Library](https://lumenaryvision.com/pages/film-stock-library)). The one academic paired set has 41 CineStill 800T pairs with no scanner details ([arXiv 2411.15967](https://arxiv.org/pdf/2411.15967)).

## 7. Recommendation

- **Read model: Status M scanner density, computed spectrally.**
  - Lattice B's first step for Scan computes D_c = −log10(Σ S_c(λ)·10^−(base(λ) + Σ cmy_k·dye_k(λ)) / Σ S_c(λ)) from the profile's spectra. This is ST 2065-2's Eq. (1) with scanner responsivities, which is the standards' own definition of scanner density.
  - Use Status M for S_c. It is the documented scale of the profiles and of Kodak's curves. It is the narrowband standard for negatives, and Frontier and Noritsu read narrow LED bands.
  - Keep S_c as data, so that measured LED spectra can replace it later.
  - Don't use APD or RP 180 for the scan. They model print film, and spektrafilm's paper path already plays that part.
  - Get the exact Status M table from ISO 5-3 (paid) rather than the digitised figure.
- **Inversion: port darktable's negadoctor** (the default upstream, and the only open one with a print-like toe and shoulder).
  - Feed it the stock's own Dmin (the base as read above) and D max (the density at the top of the stock's curves), so nothing is picked by eye.
  - Use the colour-film preset's paper grade, gloss, black and exposure.
  - Set wb_low and wb_high once per stock, so a −2 stop grey and a +2 stop grey come out neutral. That stands for a locked lab scan.
  - Leave per-photo balance to Emulsion's own white balance. RawTherapee's power law is the simpler alternative, but it has no shoulder.
- **Deviations to decide with Oli first.** (1) negadoctor's input becomes a computed transmittance, not a camera capture. I think that is a mapping, not a deviation, but it needs his call. (2) The per-frame auto balance and the DR compression can't be baked. Leave them out, or do them as image-wide steps outside the lattice. (3) Should the red base be extrapolated past 700 nm if a red responsivity reaches there? With Status M it barely matters (99 % coverage).
- **Grounded without lab scans:** the spectral read, base subtraction, per-channel affine grey balance, a print-like tone table, and the existence (not the settings) of DR compression and film-type tables.
- **Needs measured scans:** the LED spectra, each lab's tone and colour tables, the effect of film channels, the auto-balance behaviour and the output encoding.
- **Naming.** Until a fitted comparison exists, call the mode "Scan". Don't call it "Frontier" or "Noritsu".

## 8. Frontier pipeline from documents: concrete values

Oli chose a Frontier-style Scan built from Fuji's patents and spektrafilm data, with no test roll, no paid data and no vendor tables. This section pulls every concrete number, formula and example from the documents. It does not use data from Fujifilm or Noritsu software. Google Patents text has no column numbers, so patents are cited by step, figure or equation; the JP text is a machine translation. Section 7's naming caution still applies: what follows is "built from Fuji's published methods", not a measured Frontier.

**The order of stages.** Two Fuji patents give the same chain.

- [US6101273](https://patents.google.com/patent/US6101273A/en): LUT 12, a "transmittance-to-image density conversion table". LUT 15, a "gray balance adjustment table", "brightness correction table" and "γ correction table … connected in series". MTX 16, colour correction. Then the dodging branch: MTX 17 for luminance, LPF 18, LUT 19 for compression, adder 20. Then LUT 21, "the gradation processing is carried out in accordance with the ultimate output medium". Last, AOM laser exposure of the paper.
- [US6987589](https://patents.google.com/patent/US6987589B2/en) (Fuji, priority 1996): LUT 70, MTX 72, unsharp-signal compression, an adder, then LUT 80, which converts "so that they are suitably corresponding to the color development of a photosensitive material".
- [JP2000347321A](https://patents.google.com/patent/JP2000347321A/en) puts its film-type table first, then "color gradation processing, hypertone processing, and hyper sharpness processing" ([0027] onward).

### 8.1 Film-type straightening table (JP2000347321A, [0027] onward, Figs. 3-4)

- **Data source.** Fuji used a control strip per film type, "exposed at predetermined different exposure amounts", developed in a known processor, with its R, G and B densities measured against log E (Fig. 3). Characteristics are stored per film type; the finished table "may be stored in advance for each type".
- **The construction.** "the linear portion of each of the three colors was changed in gray level by changing only the gamma characteristic (linear portion …), and the non-linear portions of the under-exposed area and the over-exposed area" are corrected "so as to correspond to the linear region". It is one LUT per channel (Fig. 4).
- **A variant.** It corrects processor drift by changing "the gamma characteristic of the linear portion … in inclination for each of the three colors", with the toe and shoulder "changed in accordance with" it.
- **Numbers: none.** There is no target gamma and no numerical definition of "linear region", toe or shoulder, and no example table.
- **A related patent.** [US6160634](https://patents.google.com/patent/US6160634A/en) keeps the film's curve as "gradation curve data", "a conversion table that corresponds to the characteristic curve of a photographic film" (Fig. 6), composed onto the balance table. It notes that "the toe and shoulder of the curve are not proportional", that "the shoulder range is rarely utilized", that toes are similar enough for "a generic conversion table", and that the curve "need not be so precise as the gradation balance data". So the two patents differ: JP2000347321A straightens toe and shoulder, while US6160634 keeps a curve shaped like the film's.

### 8.2 Grey balance (US6160634, US6665434)

- **US6160634 (Terashita, 1995). Accumulation.** Pixels are binned by green density in steps of 0.05 (0.01 or less for higher accuracy, or 0.1-0.5 for less). Mean red and mean blue are kept per bin, per film type (Fig. 2). Near-mean pixels are selected (Fig. 3) and the means are smoothed into balance curves (Fig. 4).
- **US6160634. Reference points.** DXG is the mean of the three colours' maximum densities, and DXR and DXB are read off the balance curves at DXG; DIi is the same with the minima. The alternative is "points at 5% and 95% of a density accumulation histogram".
- **US6160634. Combining the estimates.** Eq. (1) gives DNXi = KXi·DXi + Kxi·Dxi + αi, and Eq. (2) gives DNIi = KIi·DIi + Kni·Dni + βi, with KXi + Kxi = 1.0 and KIi + Kni = 1.0. The three detectors are weighted by k1:k2:k3, for example 0.2 : 0.5 : 0.3 with k1 + k2 + k3 = 1.0. For an underexposed negative the low-density reference is weighted less, because the minimum density "is equal to or affected by the base density".
- **US6160634. The standardizing curve.** It "relates mean density values of image data of a great number of images, which are accumulated for the media type … to reference density values". It "represents an average gray density balance of the negative film in general". No values are given.
- **US6160634. Output mapping.** Each channel's table is the straight line through (DXi, Dhi) and (DIi, Dsi), where Dhi and Dsi are a "highlight recording density" and "shadow recording densities" "predetermined for each color" (Fig. 5). No values are given; they sit in the recording condition memory and may be revised "according to the scene type or preference".
- **US6665434 (Yamaguchi, 1999). The fit.**
  - Each channel is normalised per frame: Dj′ = 100·(Dj − Djmin)/(Djmax − Djmin) (step 164).
  - Saturation is the distance from the grey axis on the plane R + G + B = 0, against a threshold Lth (no value given). Saturated pixels grow into their 8-neighbours of similar hue until nothing changes (steps 166-172).
  - Highlight and shadow points come from the grey candidates; if the per-channel ranges differ beyond "a predetermined allowable limit", one highlight is corrected so the ranges match (step 174).
  - Weights fall with distance from the highlight-shadow axis; the example converts one heavy pixel into 100 and 100 light ones into one (step 190). A weighted least-squares line is fitted, with a slope range that "decreases as the number of film images decreases" (step 188).
  - The correction is Dr = αrg·Dr + βrg and Db = αbg·Db + βbg, with green unchanged (step 192).
- **US6665434. Light-source correction.**
  - α = 0 when the hue-angle correlation T is below 0.2 or the highlight vector size H is below 0.15 (Fig. 12 example), and grows with T and H above those values.
  - The correction is C = α·HL, averaged over frames whose highlight vectors match.
  - In the examples, minimum cosines are about 0.6 for a frame under another light source, and about −1 and −0.4 for daylight frames prone to colour failure (Figs. 9-11).

### 8.3 Dynamic range compression, the hypertone stage (US6101273, US6987589)

- **Input.** Luminance from the colour-corrected signal, either the RGB mean or Y = 0.3R + 0.59G + 0.11B (Eq. 2), blurred by LPF 18.
- **Filter size.** For 135 film, "the diameter of the half-width of the mask size should preferably fall within the range of approximately 0.3 mm to approximately 3 mm on the film, and should more preferably fall within … approximately 0.5 mm to approximately 2 mm". Larger formats take a larger mask. US6987589 builds the filter as an IIR low-pass and gives no size.
- **LUT shape.** f(α) is "monotonously decreasing" with slope α around a pivot Y0, and α is negative. Y0 is "within the range of 0.50 to 0.70 and corresponds to approximately the same image density as the flesh color, preferably a value of 0.6". The units of the 0.6 are not stated. The total is ft = f(α) + fl(αl) + fd(αd) (Eq. 1). fl and fd are straight lines ending at Y0 and should be continuous in slope there to avoid artefacts (Figs. 3B-3E).
- **Strength.** αl is set so that values near Ymax compress to no more than Ymax′, and αd so that values near Ymin stay at or above Ymin′. Ymax′ and Ymin′ bound the range G of LUT 21 where detail survives on paper (Fig. 4). The global α(DR) is 0 below DRth and is clipped at αmax above DRmax (Fig. 8). No values are given for DRth, DRmax or αmax.
- **Recombination.** The compressed unsharp signal is added back (US6101273) or subtracted (US6987589, by its sign convention), and the LUT 19 output keeps "the maximum signal value and the minimum signal value … within the range between the minimum image density and the maximum image density of an image to be reproduced" (US6987589).
- **The only worked numbers.** A compression rate of 1/4 with γ = 1.5 in LUT 21, used to show 8-bit banding and the move to 10 bits (Figs. 11-12).
- **The machine's controls.** The SP-3000 manual's setup panel has Hypertone Process Yes/No, Highlight Level and Shadow Level in five steps from Lower to Higher, and Mode 1 or 2 ("Low Correction" and "Normal Hypertone Mode") (ManualsLib pp. 26 and 28). No defaults are shown in the extracted text.

### 8.4 Subject density mapping, Dp0 → Dpr (US6160634)

- **Finding Dp0.** It comes from "a known method of extracting a main subject or human face" (JPA 52-156624, 2-287531, 4-346332). Otherwise the table shifts along its vertical axis by the "image recording basic amount": means of the prescan over the whole frame or chosen areas, weighted means, or histogram points (JPA 55-26569, 61-223731, 2-90140, 3-53235, 5-289207, 5-100328).
- **Dpr.** It is "predetermined for each type of recording media, and stored in the recording condition memory". No value is given in the patent, and none in anything else I found.
- **A related number.** US6101273's pivot Y0 = 0.6 is tied to flesh-tone density and chosen so that compression "does not affect the brightness correction" there. That is consistent with a fixed flesh-tone aim, but it is not stated to be Dpr.

### 8.5 Output: what the Frontier is calibrated to

- **Prints.** The patents' last table targets the paper. In US6101273, LUT 21 relates signal to "print density" and feeds AOM-modulated narrowband R, G and B beams onto a photosensitive material (Fig. 13).
- **The colour matrix.** It targets the paper too. MTX 16 corrects signals "such that they may be reproduced in appropriate colors by the combination of the spectral characteristics of the film … and the spectral characteristics of the photosensitive material" (US6101273). In US6987589, MTX 72 is "set in accordance with the spectral characteristics of a film A, the spectral characteristics of a photosensitive material, the characteristics of development processing".
- **Fujifilm's paper datasheet** ([Crystal Archive Type CA](https://asset.fujifilm.com/www/br/files/2020-02/9251484a0eda6ebb4b47cc6fec73173a/Fujicolor_Crystal_Archive_Type-CA-Data-Specs.pdf), section 17) says "All Frontiers requires a dedicated LUT when printing". The paper type is set per magazine (Menu 451), and Frontier calibration is listed as "LUT + Target density RGB". The paper is designed for "the Frontier 5**/7** series". So a Frontier print is calibrated to target RGB densities on Fuji paper.
- **Is Crystal Archive Type II a legitimate target?** For a Frontier *print*, yes. spektrafilm's `fujifilm_crystal_archive_typeii` (Status A, viewed under D50) is the declared target print of X-TRA 400 and Pro 400H in the pack. Crystal Archive Type II is listed alongside Type CA in that datasheet's Frontier table. It is not Type CA itself.
- **Files.** A Fuji lab-software patent says the Frontier 350/370 writes scans as "FPX or Exif-JPG" ([US7039869](https://patents.google.com/patent/US7039869B2/en), Tables 1-3). Its DI Manager "performs color-space correction (SRGB)" on images *going to* the printer. No document says how the scanner's file output is encoded, or whether it matches the print. That a Frontier file equals "the print, viewed" is an inference.
- **The SP-3000 manual** adds only that negatives print "with condition of the Master "0" channel" and that "65 (0 + 64) custom conditions can be set up for each input type" (p. 26). The correction-level panel shows Full Correction Yes, Tone Fixing No, Condition Confirm No (p. 28); whether those are defaults is not stated. Tone Adjustment offers Standard, All Hard/Soft, and Highlight and Shadow Hard/Soft.

### 8.6 Sharpening (low priority)

[US6373992](https://patents.google.com/patent/US6373992B1/en) (Fuji, priority 1998) sharpens, then multiplies the edge-and-grain detail by a coefficient "equal or close to 1.0 in said edge region … gradually decreased … toward said grainy region", where it takes "a specified value ranging between 0.0-1.0". It gives no filter sizes or gains, and it does not use the name "hyper sharpness". No document ties it to the Frontier. It is not usable as a parameter source.

### 8.7 Stage by stage

| Stage | Documented, with values | Unknown | Proposed grounded default (source) |
| --- | --- | --- | --- |
| Read | Log conversion to density; base subtracted (US6665434, US5475493); monochrome area CCD with R, G, B, IR LEDs (US6791721) | LED spectra | Status M scanner density from spektrafilm spectra (section 7) |
| Film-type table | Per-type table from measured log E-density curves; straightens toe and shoulder to the linear part's gamma (JP2000347321A). The alternative keeps the film's curve (US6160634) | Target gamma, "linear region", which variant the Frontier uses | Build it from the stock's own spektrafilm curves, as the patent builds it from control-strip curves. Taking the linear-part gamma as the slope at spektrafilm's mid-grey exposure is **our choice; ask Oli** |
| Grey balance | Per-channel affine in density, green fixed (US6665434); 0.05 D bins, 5 %/95 % points, k = 0.2:0.5:0.3 (US6160634); light-source gate T ≥ 0.2, H ≥ 0.15 | Lth, slope limits, Dhi and Dsi values | The stock's exact neutral, from a simulated grey exposure ramp through spektrafilm: what US6160634's roll averaging estimates. Per-photo balance stays with Emulsion's white balance |
| Colour matrix | Set from film and paper spectral characteristics and development (US6101273, US6987589) | Coefficients | A 3×3 fitted per stock from scanner density (Status M) to the paper's printing density (paper sensitivity × enlarger lamp, from the pack): the job the patents give the matrix. The fit method is ours |
| DR compression | LPF half-width 0.5-2 mm on 135; pivot Y0 = 0.6 (0.50-0.70); α = 0 below DRth, clipped above DRmax; example rate 1/4; Hypertone on/off with 5-step levels | DRth, DRmax, αmax, the units of Y0, the Frontier's default | Off by default (α = 0 is the patent's state below threshold). If enabled: a 1 mm half-width on the film plane and a rate of 1/4, both patent values. It is spatial, so it can't go in the lattice |
| Subject mapping | Dp0 from face or area means; Dpr "predetermined for each type of recording media" | Dpr | Map 18 % grey to the paper density at which spektrafilm's print-exposure normalisation puts mid-grey (`normalize_print_exposure`, on in darktable's port: [spektra_sim.c L1712](https://github.com/darktable-org/darktable/blob/c247126f9a7a2c3cdfc0f675a7698c24710438ca/src/common/spektra_sim.c#L1712)) |
| Output | Final LUT to the paper's colour development; Frontiers calibrated by "LUT + Target density RGB" per paper (Fujifilm datasheet); paper designed for Frontier 5**/7** | File colour encoding; whether files match prints | Treat the LUT output as target dye densities on `fujifilm_crystal_archive_typeii`, then view them with spektrafilm's existing colorimetric scan (D50), as the print path does |
| Sharpening | Edge-preserving grain coefficient 1.0 to 0.0-1.0 (US6373992; not tied to the Frontier) | Everything | Leave to Emulsion's sharpening |

## Unknowns and open questions

- The LED emission spectra of the SP-3000, SP-500, LP-series, HS-1800 and LS-600. Nothing published was found, and the 630/465 nm figures are unsourced.
- Whether the SP-3000's raw codes really are density at 0.002 per code, and whether that scale is linear in log.
- The tone and colour tables behind Frontier film channels and Noritsu film types, and whether current firmware straightens the film's curve as JP2000347321A describes.
- Noritsu's automatic setup algorithm (I found no patent for it), and Fuji's production constants for grey-axis pooling and DR compression.
- What colour space and transfer function each scanner writes to its files.
- The full ISO 5-3 Status M table. Ours is digitised from a book figure.
- Spektrafilm's base spectra stop at 680-720 nm for most still negatives.
- Whether Andrea Volpato's private "c40_film_inversion" studies cover a lab-scan mode. It is worth asking him.
