# Spectral Film processing 2

Derived from Andrea Volpato's spektrafilm profiles, through darktable's engine at
`c247126f9a7a2c3cdfc0f675a7698c24710438ca` and the official data pack 0.3.3 at
`b15cfe18fb35ec15084f78c986b0ebc730338e6e`.

Film modeling powered by spektrafilm, © Andrea Volpato:
https://github.com/andreavolpato/spektrafilm.
These modified files remain **CC BY-SA 4.0 with the spektrafilm preamble**;
the complete, unchanged licence is [../LICENSE](../LICENSE).

Changes by Emulsion: the five reversal films use darktable's automatic scanner
black/white correction when a positive stock is selected. Vision3 200T and 500T
use 97³ lattices instead of 65³ to reduce interpolation error on saturated edges
after spatial processing and scanner sharpening. No film or paper curves were
retuned. Other films reuse the original tables in the parent directory.

Reproduce with `node tools/spektrabake/bake-v2.mjs` from the repository root.
The original files remain available for saved processing-1 edits.
