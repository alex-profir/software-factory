/** Turns fixtures/unit-converter into a scratch git repo with a bare origin, the merged feature already in its
 * history. Used by the replay, and by the evals later. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURE = path.join(ROOT, 'fixtures', 'unit-converter');

const FEATURE = 'feat/convert-length';
const FEATURE_WORK = path.join('work', 'convert-length');

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
}

function copy(from: string, to: string, skip: (rel: string) => boolean = () => false): void {
  fs.cpSync(from, to, { recursive: true, filter: (src) => !skip(path.relative(from, src)) });
}

/** `dir/origin.git` (bare) and `dir/unit-converter` on main: the base commit, then the feature
 * `feat/convert-length` merged with `--no-ff`. The repo is marked `asf.fixture`, and main and the feature
 * branch are pushed to origin. The base has CONV-001 to CONV-004 and no `work/convert-length`; the feature
 * adds the imperial units (`base/` holds the two code files as they were before it) and CONV-005 and CONV-006. */
export function makeFixtureRepo(dir: string): { repo: string; origin: string } {
  const origin = path.join(dir, 'origin.git');
  const repo = path.join(dir, 'unit-converter');
  fs.mkdirSync(origin, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  git(origin, 'init', '--bare', '-b', 'main');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Factory Replay');
  git(repo, 'config', 'user.email', 'replay@example.test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', ''); // the developer's global hooks never run on the scratch repo

  const project = path.join(FIXTURE, 'project');
  copy(project, repo, (rel) => rel === FEATURE_WORK);
  copy(path.join(FIXTURE, 'base'), repo);
  const spec = path.join(repo, 'specs', 'convert.md');
  const text = fs.readFileSync(spec, 'utf8');
  fs.writeFileSync(spec, text.slice(0, text.indexOf('## Imperial lengths')).trimEnd() + '\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'Add the unit converter');

  git(repo, 'switch', '-c', FEATURE);
  copy(project, repo);
  git(repo, 'add', 'src', 'test', 'specs');
  git(repo, 'commit', '-m', 'Convert imperial lengths and between the two systems');
  git(repo, 'add', 'work');
  git(repo, 'commit', '-m', 'Record the convert-length work');
  git(repo, 'switch', 'main');
  git(repo, 'merge', '--no-ff', FEATURE, '-m', `Merge pull request #1 from ${FEATURE}`);

  git(repo, 'config', '--local', 'asf.fixture', 'unit-converter');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', 'origin', 'main', FEATURE);
  return { repo, origin };
}
