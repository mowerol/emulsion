// SPDX-License-Identifier: GPL-3.0-or-later
// Reproduce the versioned tables without changing any original film files.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../../public/looks/film/v2');
mkdirSync(out, { recursive: true });
for (const [grid, films] of [[65, ['fujifilm_provia_100f', 'fujifilm_velvia_100', 'kodak_ektachrome_100', 'kodak_kodachrome_64', 'kodak_trix']], [97, ['kodak_vision3_200t', 'kodak_vision3_500t']]]) {
  execFileSync(join(here, 'build.sh'), { env: { ...process.env, SPEKTRA_GRID: String(grid) }, stdio: 'inherit' });
  for (const film of films) execFileSync(join(here, '.cache/spektrabake'), ['bake-v2', join(here, '.cache/pack'), film, join(out, film)], { stdio: 'inherit' });
}
