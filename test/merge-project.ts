/** Shared by the asf merge tests: a project with an origin, finished work on its branch, and scripts/replay/gh.mjs in place
 * of GitHub. Importing it sets a fresh one up before each test. */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach } from 'vitest';
import { openPr, readHost, setChecks } from '../scripts/replay/host.ts';
import { runGate } from '../src/gates.ts';
import { type MergeOptions, mergeKey } from '../src/merge/merge.ts';
import type { SessionSpec } from '../src/session.ts';
import { baseConfig, findProject } from '../src/store.ts';
import { REPO, commit, git, makeRepo, tmpdir, write } from './helpers.ts';

/** This test's project, and what a test may change. */
export const t = {} as {
  root: string;
  origin: string;
  host: string;
  /** the clock, in ms; a sleep moves it on */
  now: number;
  /** the rating sessions started */
  specs: SessionSpec[];
  onSleep: () => void;
  onRate: () => void;
  /** what a rating session answers */
  rating: string;
  opts: MergeOptions;
};

export const KEY = 'A-1';
export const BRANCH = 'feat/A-1-x';

export const config = (merge: string, more = '') => `version: 1\ngit:\n  provider: github\ngates:\n  merge: ${merge}\n  final:\n    - "test ! -f broken.txt"\n${more}`;
export const plan = `# ${KEY} Work\nstatus: done\nsize: normal\nrisk: medium\nbranch: ${BRANCH}\nticket: none\n`
  + 'approved: Owner, 2026-12-25\n\n## Tasks\n- [x] 1. Task\n';
/** A clean review of the commit that is checked out. */
export const clean = () => `# ${KEY} review round 1\nverdict: no blocking findings\ncommit: ${git(t.root, 'rev-parse', 'HEAD')}\n`
  + 'date: 2026-12-25 10:00\nrisk: medium\n\n## Reviewers\n\n## Kept\n\n## Dropped\n';
export const gate = async () => {
  const p = findProject(t.root);
  const { cfg, base } = baseConfig(p);
  await runGate(p, cfg, KEY, new Date(t.now), base);
};
export const decide = (over: Partial<MergeOptions> = {}) => mergeKey(findProject(t.root), KEY, { ...t.opts, ...over });
export const mainFiles = () => git(t.origin, 'ls-tree', '--name-only', 'main').split('\n');
export const pr = () => readHost(t.host)[0];

/** A commit on origin's main, made elsewhere. */
export function onMain(file: string, text: string): void {
  const other = path.join(tmpdir(), 'other');
  git(t.root, 'clone', '-q', t.origin, other);
  git(other, 'config', 'user.name', 'Other');
  git(other, 'config', 'user.email', 'other@example.com');
  write(other, file, text);
  git(other, 'add', '-A');
  git(other, '-c', 'commit.gpgsign=false', 'commit', '-qm', `Add ${file}`);
  git(other, 'push', '-q', 'origin', 'HEAD:main');
}

/** Finished work on its branch, reviewed, gated and pushed, with a green PR. */
export async function finished(cfg = config('auto'), files: Record<string, string> = { 'new.ts': 'export {};\n' }): Promise<void> {
  write(t.root, 'asf.config.yaml', cfg);
  commit(t.root, 'Add config');
  git(t.root, 'push', '-q', 'origin', 'main');
  git(t.root, 'switch', '-qc', BRANCH);
  write(t.root, `work/${KEY}/plan.md`, plan);
  for (const [f, text] of Object.entries(files)) write(t.root, f, text);
  commit(t.root, 'Build it');
  write(t.root, `work/${KEY}/review-1.md`, clean());
  commit(t.root, 'Finish the review');
  await gate();
  git(t.root, 'push', '-q', 'origin', BRANCH);
  const { number } = openPr(t.host, BRANCH, 'A-1: Work', git(t.root, 'rev-parse', 'HEAD'));
  setChecks(t.host, number, 'pass');
}

/** Set `text` as the config on origin's main, from elsewhere. */
export const configOnMain = (text: string) => onMain('asf.config.yaml', text);

beforeEach(() => {
  const tmp = tmpdir();
  t.root = makeRepo(path.join(tmp, 'main'));
  t.origin = path.join(tmp, 'origin.git');
  git(t.root, 'init', '-q', '--bare', '-b', 'main', t.origin);
  git(t.root, 'remote', 'add', 'origin', t.origin);
  git(t.root, 'push', '-q', '-u', 'origin', 'main');
  t.host = path.join(tmp, 'host.json');
  fs.mkdirSync(path.join(tmp, 'bin'));
  fs.symlinkSync(path.join(REPO, 'scripts', 'replay', 'gh.mjs'), path.join(tmp, 'bin', 'gh'));
  t.now = new Date(2026, 11, 25, 12, 0).getTime();
  t.specs = [];
  t.onSleep = () => {};
  t.onRate = () => {};
  t.rating = 'RISK: medium — a new module';
  t.opts = { claudeBin: '/usr/bin/true', clock: () => new Date(t.now), log: () => {},
    env: { ...process.env, PATH: `${path.join(tmp, 'bin')}${path.delimiter}${process.env.PATH}`, ASF_REPLAY_HOST: t.host },
    sleep: async (s) => { t.now += s * 1000; t.onSleep(); },
    start: async function* (spec) {
      t.specs.push(spec);
      t.onRate();
      yield { type: 'result', subtype: 'success', is_error: false, result: t.rating, total_cost_usd: 0.25 };
    } };
});
