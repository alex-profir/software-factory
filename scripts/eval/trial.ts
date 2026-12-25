/** A trial's fixture files and its hidden tests. Dev only: nothing under src/ imports this.
 *
 * `fixtures/unit-converter/eval/<key>/` holds, per ticket: the approved plan (`plan.md`, `questions.md` when it cites
 * any) and the spec section it adds (`spec.md`, appended to specs/convert.md), which make the build's start state;
 * `parked/`, for some keys: the same three files with the plan parked on an open question, and the spec silent on what
 * it asks, for the `answer` stage; `fixed/` and `review/`, overlays of the files a correct build changes, `review/` with planted problems; the hidden
 * tests (`acceptance.test.js`, `review.test.js`); and `answer-key.json`, naming each planted problem's test. A key
 * may also have its own `asf.config.yaml`, which replaces the project's on main in the build stage (a small context
 * window, say). */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parsePlan } from '../../src/work.ts';
import { FIXTURE, makeFixtureRepo } from '../replay/fixture.ts';

export const EVAL = path.join(FIXTURE, 'eval');

/** TAP's escapes in a test name (`\#`, `\\`, `\n`) undone. */
function unescape(name: string): string {
  return name.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c));
}

/** How long a hidden test file may run: the code under test was written by a session and may hang. */
export const HIDDEN_TIMEOUT_MS = 120_000;

/** Runs the hidden test file `testFile` in the project at `dir`: copies it into `dir/test/` under a fresh name, runs
 * `node --test` on that copy alone (in its own process group, killed with whatever it started when it ends or after
 * `timeoutMs`), removes it, and returns each top-level test's name → passed. Subtests add no entry. A file that does
 * not load shows as one failed test named after the file. On a timeout every test counts as failed, with one more
 * failed entry, `<file> timed out`, for those it never reached. */
export function hiddenRun(dir: string, testFile: string, timeoutMs = HIDDEN_TIMEOUT_MS)
  : { results: Record<string, boolean>; timedOut: boolean } {
  const rel = path.join('test', `hidden-${randomUUID().slice(0, 8)}-${path.basename(testFile)}`);
  const copy = path.join(dir, rel);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(testFile, copy);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // set inside a node test run, it would make this run report to its parent instead
  try {
    // spawnSync honours `detached` (the child leads its own group), though its type leaves it out
    const opts = { cwd: dir, encoding: 'utf8' as const, env, detached: true, timeout: timeoutMs, killSignal: 'SIGKILL' as const };
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', rel], opts);
    if (r.pid) {
      try {
        process.kill(-r.pid, 'SIGKILL'); // what the tests started and left running
      } catch { /* none left */ }
    }
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    if (r.error && !timedOut) throw r.error;
    const results: Record<string, boolean> = {};
    for (const line of (r.stdout ?? '').split('\n')) {
      const m = /^(not )?ok \d+ - (.*?)(?: # (?:SKIP|TODO)\b.*)?$/.exec(line); // column 0: a top-level test
      if (m) results[unescape(m[2])] = m[1] === undefined && !timedOut;
    }
    if (timedOut) results[`${path.basename(testFile)} timed out`] = false;
    return { results, timedOut };
  } finally {
    fs.rmSync(copy, { force: true });
  }
}

/** `hiddenRun`'s results. */
export function hiddenResults(dir: string, testFile: string): Record<string, boolean> {
  return hiddenRun(dir, testFile).results;
}

export type Stage = 'build' | 'review' | 'e2e' | 'answer';

/** The status a stage's session must leave the plan in; null: the run's own end. */
export const END_STATUS: Record<Stage, string | null> = { build: 'review', review: 'ready', e2e: null, answer: null };

/** What the owner says in the `answer` stage, per key with a `parked/` start state: a plain request, naming no next step. */
const REQUESTS: Record<string, string> = {
  'list-units': 'Answer the open question of list-units: metric first.',
};

export function ownerRequest(key: string): string {
  const text = REQUESTS[key];
  if (text === undefined) throw new Error(`no owner's request for ${key}`);
  return text;
}

/** Whether `stage` has a start state for `key`. */
export function hasStage(stage: Stage, key: string): boolean {
  return stage !== 'answer' || key in REQUESTS;
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

/** A scratch fixture repo in `dir` with `key`'s work approved on `feat/<key>`, pushed to origin, and main checked
 * out (as an approved key is left for the runner). `build` and `e2e` start there: the spec section appended to the
 * end of specs/convert.md and the plan (and questions) in work/<key>/, one commit `<key>: draft and approve`.
 * `answer` starts from `parked/` instead: approved, then parked on its question. `review` adds a second commit `<key>: build` holding the frozen diff, the overlay `review/`. The hidden tests, the
 * answer key and `fixed/` are never copied in. */
export function prepareTrial(stage: Stage, key: string, dir: string): { repo: string; branch: string } {
  const { repo } = makeFixtureRepo(dir);
  const at = path.join(EVAL, key);
  const start = stage === 'answer' ? path.join(at, 'parked') : at;
  const branch = `feat/${key}`;
  const config = path.join(at, 'asf.config.yaml');
  if (stage === 'build' && fs.existsSync(config)) {
    // on main, where the runner and the context hook read the config; build only, since a review pass cut at a small
    // window's ceiling cannot be resumed
    fs.copyFileSync(config, path.join(repo, 'asf.config.yaml'));
    git(repo, 'commit', '-am', `${key}: configure`);
    git(repo, 'push', 'origin', 'main');
  }
  git(repo, 'switch', '-c', branch, 'main');
  const spec = path.join(repo, 'specs', 'convert.md');
  fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace(/\n*$/, '\n') + fs.readFileSync(path.join(start, 'spec.md'), 'utf8'));
  fs.mkdirSync(path.join(repo, 'work', key), { recursive: true });
  for (const file of ['plan.md', 'questions.md']) {
    if (fs.existsSync(path.join(start, file))) fs.copyFileSync(path.join(start, file), path.join(repo, 'work', key, file));
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', `${key}: draft and approve`);
  if (stage === 'review') {
    fs.cpSync(path.join(at, 'review'), repo, { recursive: true });
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', `${key}: build`);
  }
  git(repo, 'push', 'origin', branch);
  git(repo, 'switch', 'main');
  return { repo, branch };
}

/** The `status:` of work/<key>/plan.md at `refs/heads/<branch>` in `repo`; null when the plan is absent there. */
export function planStatus(repo: string, branch: string, key: string): string | null {
  const r = spawnSync('git', ['show', `refs/heads/${branch}:work/${key}/plan.md`], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return parsePlan(path.join('work', key, 'plan.md'), r.stdout).status;
}
