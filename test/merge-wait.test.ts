import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { openPr, setChecks } from '../scripts/replay/host.ts';
import { run } from '../src/runner.ts';
import { findProject } from '../src/store.ts';
import { fakeSessions } from './fake-session.ts';
import { asf, commit, git, makeWorkspace, tmpdir, write } from './helpers.ts';
import { BRANCH, KEY, clean, config, decide, finished, mainFiles, plan, pr, t } from './merge-project.ts';

test('it waits for a running check, and merges once it passed', async () => {
  await finished();
  setChecks(t.host, 1, 'running');
  let sleeps = 0;
  t.onSleep = () => { if (++sleeps === 2) setChecks(t.host, 1, 'pass'); };
  expect((await decide()).merged).toBe(true);
  expect(sleeps).toBe(2);
});

test('a check that has not ended after 30 minutes leaves it to the owner', async () => {
  await finished();
  setChecks(t.host, 1, 'running');
  const from = t.now;
  t.onSleep = () => { t.now += 580_000; }; // ten minutes a look
  expect((await decide()).reasons).toEqual(['checks still running: test']);
  expect((t.now - from) / 60_000).toBe(30);
  expect(t.specs.length).toBe(0);
});

test('a PR whose checks have not shown up yet is given time', async () => {
  await finished();
  setChecks(t.host, 1, 'none');
  t.onSleep = () => setChecks(t.host, 1, 'pass');
  expect((await decide()).merged).toBe(true);
});

test('a commit pushed while it is being rated stops the merge', async () => {
  await finished();
  t.onSleep = () => { t.now += 60_000; };
  t.onRate = () => {
    const other = path.join(tmpdir(), 'other');
    git(t.root, 'clone', '-q', '-b', BRANCH, t.origin, other);
    git(other, '-c', 'user.name=O', '-c', 'user.email=o@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'late');
    git(other, 'push', '-q', 'origin', BRANCH);
  };
  expect((await decide()).reasons).toEqual(['its pull request holds another commit than the one checked']);
  expect(mainFiles()).not.toContain('new.ts');
});

test('a run merges the work it finished, by its own gate', async () => {
  write(t.root, 'asf.config.yaml', config('auto', 'loop:\n  worktrees: ../wt\n'));
  commit(t.root, 'Add config');
  git(t.root, 'push', '-q', 'origin', 'main');
  git(t.root, 'switch', '-qc', BRANCH);
  write(t.root, `work/${KEY}/plan.md`, plan.replace('status: done', 'status: ready'));
  write(t.root, 'new.ts', 'export {};\n');
  commit(t.root, 'Build it');
  write(t.root, `work/${KEY}/review-1.md`, clean());
  commit(t.root, 'Finish the review');
  git(t.root, 'switch', '-q', 'main');
  const finish = (cwd: string) => {
    write(cwd, `work/${KEY}/plan.md`, plan);
    commit(cwd, 'Add the report');
    git(cwd, 'push', '-q', 'origin', BRANCH);
    openPr(t.host, BRANCH, 'Work', git(cwd, 'rev-parse', 'HEAD'));
    setChecks(t.host, 1, 'pass');
  };
  const work = fakeSessions([{}, { run: finish }], KEY, (cwd) => path.join(cwd, 'work', KEY, 'plan.md'));
  let text = '';
  const env = { ...t.opts.env, CLAUDE_CONFIG_DIR: tmpdir(), ANTHROPIC_API_KEY: undefined } as NodeJS.ProcessEnv;
  const [o] = await run(findProject(t.root), [KEY], { env, claudeBin: '/usr/bin/true', clock: t.opts.clock, sleep: t.opts.sleep,
    out: (line) => { text += line; }, start: (spec) => (spec.tools ? t.opts : work).start(spec) });
  expect([o.result, o.sessions, pr().state]).toEqual(['done', 2, 'MERGED']);
  expect(o.merge).toBe(`merged ${pr().headRefOid.slice(0, 7)} (rating it cost $0.25)`);
  expect(text).toContain(`\n  ${o.merge}\n`);
});

test('a run session cannot merge by itself', async () => {
  await finished();
  const r = asf(t.root, ['merge', KEY], { ...t.opts.env, ASF_UNATTENDED: '1' } as Record<string, string>);
  expect([r.code, r.stderr]).toEqual([2, 'asf: a run session does not merge; the runner decides when the work is done\n']);
  expect(pr().state).toBe('OPEN');
});

test('a verdict cut short is recorded with its reason and its pull request', async () => {
  await finished();
  setChecks(t.host, 1, 'running');
  const stop = new AbortController();
  t.onSleep = () => stop.abort();
  expect((await decide({ signal: stop.signal })).reasons).toEqual(['stopped before it was decided']);
  write(t.root, `work/${KEY}/report.md`, `# ${KEY} Work\nstatus: done\nspecs:\npr: ${pr().url}\n`);
  expect((await decide({ halted: 'loop.stop_at passed' })).pr).toBe(pr().url);
  const file = path.join(t.root, '..', 'worktrees', 'main', '.status', 'merges.jsonl');
  const records = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect(records.map((r) => [r.reasons, r.pr])).toEqual([
    [['stopped before it was decided'], pr().url], [['loop.stop_at passed'], pr().url]]);
});

test('the summary works in the folder of a workspace project, which is no git repo', () => {
  const tmp = tmpdir();
  const home = path.join(tmp, 'home');
  const { ws, dir } = makeWorkspace(tmp, home);
  write(dir, 'runs/merges.jsonl', '{"at":"","key":"W-1","mode":"auto","merged":true,"reasons":[],"risk":"low","commit":"abcdef1234","pr":null}\n');
  expect(asf(ws, ['merge', '--summary'], { ASF_HOME: home })).toEqual({ code: 0, stdout: 'W-1: merged abcdef1 | merged by asf\n', stderr: '' });
});
