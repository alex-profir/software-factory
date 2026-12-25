import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { openPr, setChecks } from '../scripts/replay/host.ts';
import { runGate } from '../src/gates.ts';
import { link } from '../src/home.ts';
import { mergeKey } from '../src/merge/merge.ts';
import { findProject } from '../src/store.ts';
import { commit, git, tmpdir, write } from './helpers.ts';
import { BRANCH, KEY, clean, config, decide, finished, configOnMain, mainFiles, onMain, plan, pr, t } from './merge-project.ts';

test('a base that moved is brought in, gated and checked again before the merge', async () => {
  await finished();
  onMain('theirs.ts', 'export {};\n');
  const before = git(t.root, 'rev-parse', 'HEAD');
  const r = await decide();
  expect(r.merged).toBe(true);
  expect(r.commit).not.toBe(before);
  expect(git(t.root, 'show', `HEAD:work/${KEY}/gates.md`)).toContain(`commit: ${git(t.root, 'rev-parse', 'HEAD~1')}`);
  expect(mainFiles()).toEqual(expect.arrayContaining(['new.ts', 'theirs.ts']));
});

test('gates that fail with the newest base leave the branch as it was', async () => {
  await finished();
  onMain('broken.txt', 'x\n');
  const before = git(t.root, 'rev-parse', 'HEAD');
  expect((await decide()).reasons).toEqual(['the final gates fail with the newest main']);
  expect([git(t.root, 'rev-parse', 'HEAD'), git(t.origin, 'rev-parse', BRANCH)]).toEqual([before, before]);
});

test('a conflict with the newest base leaves the branch as it was', async () => {
  await finished();
  onMain('new.ts', 'export const other = 1;\n');
  const before = git(t.root, 'rev-parse', 'HEAD');
  expect((await decide()).reasons).toEqual(['it conflicts with main']);
  expect([git(t.root, 'rev-parse', 'HEAD'), git(t.root, 'status', '--porcelain')]).toEqual([before, '']);
});

test('a base that keeps moving is brought in twice, then left to the owner', async () => {
  await finished();
  t.onRate = () => onMain('first.ts', 'x\n');
  let n = 0;
  const r = await decide({ log: (t) => { if (t.includes('bringing it in')) onMain(`again${n++}.ts`, 'x\n'); } });
  expect(r.reasons).toEqual(['main has moved on since']);
  expect(git(t.root, 'log', '--format=%s', 'main..HEAD').split('\n').filter((s) => s.endsWith('bring in main')).length).toBe(2);
  expect(pr().state).toBe('OPEN');
});

test('in a private project a failed catch-up puts the gate record in the home back', async () => {
  const env = { ...process.env, ASF_HOME: path.join(tmpdir(), 'home') };
  link(t.root, null, { create: true, specs: false }, env);
  const dir = path.join(env.ASF_HOME, 'projects', 'main');
  write(dir, 'config.yaml', config('auto'));
  git(t.root, 'switch', '-qc', BRANCH);
  write(t.root, 'new.ts', 'export {};\n');
  commit(t.root, 'Build it');
  write(dir, `work/${KEY}/plan.md`, plan);
  write(dir, `work/${KEY}/review-1.md`, clean());
  const p = findProject(t.root, env);
  const opts = { ...t.opts, env: { ...t.opts.env, ASF_HOME: env.ASF_HOME } };
  await runGate(p, p.cfg, KEY, new Date(t.now), 'home');
  git(t.root, 'push', '-q', 'origin', BRANCH);
  openPr(t.host, BRANCH, 'Work', git(t.root, 'rev-parse', 'HEAD'));
  setChecks(t.host, 1, 'pass');
  const record = () => fs.readFileSync(path.join(dir, 'work', KEY, 'gates.md'), 'utf8');
  const before = record();
  onMain('broken.txt', 'x\n');
  expect((await mergeKey(p, KEY, opts)).reasons).toEqual(['the final gates fail with the newest main']);
  expect(record()).toBe(before);
  git(t.origin, 'update-ref', 'refs/heads/main', git(t.root, 'rev-parse', 'main'));
  expect((await mergeKey(p, KEY, opts)).merged).toBe(true);
});

test('a base that is failing stops the merge', async () => {
  await finished();
  expect((await decide({ env: { ...t.opts.env, ASF_REPLAY_BASE_CHECKS: 'fail' } })).reasons).toEqual(['main itself is failing: test']);
});

test('a base whose config turns auto off meanwhile stops the merge', async () => {
  await finished();
  t.onRate = () => configOnMain(config('person'));
  expect((await decide()).reasons).toEqual(['gates.merge is now person']);
  expect(pr().state).toBe('OPEN');
});

test('a push that fails with the base brought in leaves the branch as it was', async () => {
  await finished();
  onMain('theirs.ts', 'export {};\n');
  const hook = write(t.root, '.git/hooks/pre-push', '#!/bin/sh\necho "hook says no" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  const before = git(t.root, 'rev-parse', 'HEAD');
  expect((await decide()).reasons).toEqual(['the push failed: hook says no']);
  expect(git(t.root, 'rev-parse', 'HEAD')).toBe(before);
});
