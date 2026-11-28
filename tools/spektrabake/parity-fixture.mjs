// SPDX-License-Identifier: GPL-3.0-or-later
// Independent upstream renders, including spatial processing and scanner optics; no grain.
// Run after build.sh: node tools/spektrabake/parity-fixture.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '../../src/engine/fixtures');
const W = 64, H = 40, pixelUm = 50;
const image = new Float32Array(W * H * 3);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const ramp = 0.18 * 2 ** (-7 + 12 * x / (W - 1));
  let c = [ramp, ramp, ramp];
  if (y >= 12 && y < 32) c = x < 16 ? [1.2, .03, .01] : x < 32 ? [.01, .5, .02] : x < 48 ? [.02, .03, 1.2] : [.002, .002, .002];
  if (y >= 32) c = x % 2 ? [1.2, .04, .03] : [.03, .05, .8];
  image.set(c, 3 * (y * W + x));
}
writeFileSync(join(dir, 'film-parity.in.f32'), Buffer.from(image.buffer));
const cases = [];
for (const film of readdirSync(join(here, '../../public/looks/film')).filter(f => f.endsWith('.film')).map(f => f.slice(0, -5)).sort()) {
  for (const optics of [false, true]) {
    const file = `film-parity.${film}.${optics ? 'optics' : 'base'}.f32`;
    const args = ['render-v2', join(here, '.cache/pack'), film, join(dir, 'film-parity.in.f32'), String(W), String(H), join(dir, file), '--pixel-um', String(pixelUm), '--scatter', '--scanner'];
    if (optics) args.push('--halation', '1', '--glow', '.5');
    execFileSync(join(here, '.cache/spektrabake'), args, { stdio: 'inherit' });
    cases.push({ film, file, optics, pixelUm, family: 0, origin: [0, 0] });
  }
}
// Full-resolution film pitch exercises per-channel YvV scatter and wide, grid-aligned
// coupler/diffusion blurs. Every diffusion family is checked against C, including boundaries.
for (const [film, family] of [['kodak_gold_200', 0], ['fujifilm_provia_100f', 0], ['kodak_doublex', 0], ['kodak_gold_200', 1], ['kodak_gold_200', 2], ['kodak_gold_200', 3]]) {
  const file = `film-parity.${film}.wide${family}.f32`;
  execFileSync(join(here, '.cache/spektrabake'), ['render-v2', join(here, '.cache/pack'), film, join(dir, 'film-parity.in.f32'), String(W), String(H), join(dir, file), '--pixel-um', '6', '--scatter', '--scanner', '--halation', '1', '--glow', '.5', '--family', String(family), '--origin-x', '7', '--origin-y', '11'], { stdio: 'inherit' });
  cases.push({ film, file, optics: true, pixelUm: 6, family, origin: [7, 11] });
}
// Export only the pack's stock-specific optics, without copying grain or profile datasets.
const pack = JSON.parse(readFileSync(join(here, '.cache/pack/pack.json'), 'utf8'));
const halation = Object.fromEntries(Object.entries(pack.film_render_defaults).map(([film, d]) => [film, { strength: d.halation.strength, sigmaUm: d.halation.first_sigma_um[0] }]));
writeFileSync(join(here, '../../src/film/spectral-optics.json'), JSON.stringify({ source: 'darktable-spektrafilm b15cfe18fb35ec15084f78c986b0ebc730338e6e, pack 0.3.3, CC BY-SA 4.0 (Andrea Volpato)', stocks: halation }, null, 2) + '\n');
writeFileSync(join(dir, 'film-parity.json'), JSON.stringify({ source: 'darktable c247126f9a7a2c3cdfc0f675a7698c24710438ca; pack 0.3.3; Rec.2020 setters; no grain, boost, glare or print diffusion; scanner USM 0.7/0.7; auto slide levels', W, H, pixelUm, cases }, null, 2) + '\n');
