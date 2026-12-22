/** Where the kit's own files are: the references and assets folders, from the source tree or from the bundle. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** skills/guide/references: next to the bundle (skills/guide/scripts/) or under the repo (src/). */
export function referencesDir(): string {
  const candidates = [path.join(HERE, '..', 'references'), path.join(HERE, '..', 'skills', 'guide', 'references')];
  return candidates.find((d) => fs.existsSync(path.join(d, 'config-template.yaml'))) ?? candidates[1];
}

/** skills/guide/assets, where the board's page is: found as referencesDir is, by board.html. */
export function assetsDir(): string {
  const candidates = [path.join(HERE, '..', 'assets'), path.join(HERE, '..', 'skills', 'guide', 'assets')];
  return candidates.find((d) => fs.existsSync(path.join(d, 'board.html'))) ?? candidates[1];
}
