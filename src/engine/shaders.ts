// SPDX-License-Identifier: GPL-3.0-or-later
import { assemble } from './glsl';

import quadVert from './shaders/quad.vert.glsl?raw';
import common from './shaders/common.glsl?raw';
import previewmap from './shaders/stages/previewmap.glsl?raw';
import develop from './shaders/develop.frag.glsl?raw';
import extract from './shaders/extract.frag.glsl?raw';
import blur from './shaders/blur.frag.glsl?raw';
import down from './shaders/down.frag.glsl?raw';
import tone from './shaders/stages/tone.glsl?raw';
import input from './shaders/stages/input.glsl?raw';
import exposure from './shaders/stages/exposure.glsl?raw';
import colorbalance from './shaders/stages/colorbalance.glsl?raw';
import masks from './shaders/stages/masks.glsl?raw';
import brushVert from './shaders/brush.vert.glsl?raw';
import brushFrag from './shaders/brush.frag.glsl?raw';
import objectFrag from './shaders/object.frag.glsl?raw';
import regionFrag from './shaders/region.frag.glsl?raw';
import viewsource from './shaders/viewsource.frag.glsl?raw';
import retouchstand from './shaders/retouchstand.frag.glsl?raw';
import resample from './shaders/resample.frag.glsl?raw';
import toneequalizer from './shaders/stages/toneequalizer.glsl?raw';
import blacks from './shaders/stages/blacks.glsl?raw';
import toneeqmask from './shaders/toneeqmask.frag.glsl?raw';
import toneanalysis from './shaders/toneanalysis.frag.glsl?raw';
import scanauto from './shaders/scanauto.frag.glsl?raw';
import hypertone from './shaders/hypertone.frag.glsl?raw';
import sample from './shaders/sample.frag.glsl?raw';
import lenscorrect from './shaders/lenscorrect.frag.glsl?raw';
import lens from './shaders/stages/lens.glsl?raw';
import optics from './shaders/stages/optics.glsl?raw';
import output from './shaders/stages/output.glsl?raw';
import grain from './shaders/stages/grain.glsl?raw';
import scanner from './shaders/stages/scanner.glsl?raw';
import finish from './shaders/stages/finish.glsl?raw';
import curve from './shaders/stages/curve.glsl?raw';
import clarity from './shaders/stages/clarity.glsl?raw';
import dehaze from './shaders/stages/dehaze.glsl?raw';
import dehazePass from './shaders/dehaze.frag.glsl?raw';
import dehazeGf from './shaders/dehazegf.frag.glsl?raw';
import maskFold from './shaders/maskfold.frag.glsl?raw';
import lab from './shaders/stages/lab.glsl?raw';
import detaillog from './shaders/stages/detaillog.glsl?raw';
import texture from './shaders/stages/texture.glsl?raw';
import usmStage from './shaders/stages/usm.glsl?raw';
import usm from './shaders/usm.frag.glsl?raw';
import colorequal from './shaders/stages/colorequal.glsl?raw';
import greymix from './shaders/stages/greymix.glsl?raw';
import lut from './shaders/stages/lut.glsl?raw';
import film from './shaders/stages/film.glsl?raw';
import filmcore from './shaders/stages/filmcore.glsl?raw';
import filmdev from './shaders/filmdev.frag.glsl?raw';
import ce from './shaders/ce.frag.glsl?raw';
import maskrefine from './shaders/maskrefine.frag.glsl?raw';
import eq from './shaders/eq.frag.glsl?raw';
import cs from './shaders/cs.frag.glsl?raw';
import llcurve from './shaders/llcurve.frag.glsl?raw';
import llreduce from './shaders/llreduce.frag.glsl?raw';
import llcollapse from './shaders/llcollapse.frag.glsl?raw';
import llboundary from './shaders/llboundary.frag.glsl?raw';
import llkeep from './shaders/llkeep.frag.glsl?raw';

export const SHADER_FILES: Record<string, string> = {
  'common.glsl': common,
  'stages/previewmap.glsl': previewmap,
  'lenscorrect.frag.glsl': lenscorrect,
  'stages/tone.glsl': tone,
  'stages/input.glsl': input,
  'stages/exposure.glsl': exposure,
  'stages/colorbalance.glsl': colorbalance,
  'stages/masks.glsl': masks,
  'stages/toneequalizer.glsl': toneequalizer,
  'stages/blacks.glsl': blacks,
  'stages/lens.glsl': lens,
  'stages/optics.glsl': optics,
  'stages/output.glsl': output,
  'stages/grain.glsl': grain,
  'stages/scanner.glsl': scanner,
  'stages/finish.glsl': finish,
  'stages/curve.glsl': curve,
  'stages/clarity.glsl': clarity,
  'stages/dehaze.glsl': dehaze,
  'stages/lab.glsl': lab,
  'stages/detaillog.glsl': detaillog,
  'stages/texture.glsl': texture,
  'stages/usm.glsl': usmStage,
  'stages/colorequal.glsl': colorequal,
  'stages/greymix.glsl': greymix,
  'stages/lut.glsl': lut,
  'stages/film.glsl': film,
  'stages/filmcore.glsl': filmcore,
};

export const SHADERS = {
  vertex: quadVert,
  lenscorrect: assemble(lenscorrect, SHADER_FILES),
  develop: assemble(develop, SHADER_FILES),
  filmdev: assemble(filmdev, SHADER_FILES),
  dehaze: assemble(dehazePass, SHADER_FILES),
  dehazeGf: assemble(dehazeGf, SHADER_FILES),
  maskFold: assemble(maskFold, SHADER_FILES),
  extract: assemble(extract, SHADER_FILES),
  toneeqmask: assemble(toneeqmask, SHADER_FILES),
  toneanalysis: assemble(toneanalysis, SHADER_FILES),
  scanauto: assemble(scanauto, SHADER_FILES),
  hypertone: assemble(hypertone, SHADER_FILES),
  sample: assemble(sample, SHADER_FILES),
  blur,
  down,
  llcurve,
  llreduce,
  llcollapse,
  llboundary,
  llkeep,
  eq,
  cs,
  usm,
  ce: assemble(ce, SHADER_FILES),
  maskrefine: assemble(maskrefine, SHADER_FILES),
  brushVert,
  brushFrag,
  objectFrag,
  regionFrag,
  viewsource,
  retouchstand,
  resample,
};
