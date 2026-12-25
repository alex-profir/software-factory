import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { mergePr, openPr, readHost, setChecks } from '../scripts/replay/host.ts';
import { runGate } from '../src/gates.ts';
import { link } from '../src/home.ts';
import { type MergeOptions, mergeKey, mergeLine, mergeSummary, readRating } from '../src/merge/merge.ts';
import { type Facts, against } from '../src/merge/verdict.ts';
import { run } from '../src/runner.ts';
import { type SessionSpec, claudeArgs } from '../src/session.ts';
import { baseConfig, findProject } from '../src/store.ts';
import { fakeSessions } from './fake-session.ts';
import { REPO, asf, commit, git, makeRepo, tmpdir, write } from './helpers.ts';

const HEAD = 'a'.repeat(40);
const PR = { open: true, draft: false, base: 'main', head: HEAD, conflict: false, checks: [{ name: 'test', state: 'pass' as const }] };
const GOOD: Facts = { status: 'done', planRisk: 'medium', freshRisk: 'low', review: { round: 1, verdict: 'no blocking findings', changedSince: [] },
  gate: '', pr: PR, head: HEAD, base: 'main', upToDate: true, baseChecks: [], open: [], owned: [], unread: [] };

describe('the verdict', () => {
  test('nothing speaks against work that meets every condition', () => {
    expect(against(GOOD)).toEqual([]);
  });

  const cases: [string, Partial<Facts>, string][] = [
    ['work not finished', { status: 'partial' }, "the plan's status is partial, not done"],
    ['a high plan', { planRisk: 'high' }, "the plan's risk is high"],
    ['a risk word nobody knows', { planRisk: 'tiny' }, "the plan's risk is tiny"],
    ['a high rating of the diff', { freshRisk: 'high' }, 'the finished diff was rated high'],
    ['no rating', { freshRisk: null }, 'the finished diff was not rated'],
    ['no review', { review: null }, 'it was not reviewed'],
    ['a review that asked for changes', { review: { round: 2, verdict: 'changes requested', changedSince: [] } },
      'review round 2 still asked for changes'],
    ['code changed after the review', { review: { round: 1, verdict: 'no blocking findings', changedSince: ['a.ts'] } },
      'changed after the last review: a.ts'],
    ['a stale gate', { gate: 'the last gate failed' }, 'the final gates have no fresh pass: the last gate failed'],
    ['no PR', { pr: null }, 'it has no pull request'],
    ['a closed PR', { pr: { ...PR, open: false } }, 'its pull request is not open'],
    ['a draft PR', { pr: { ...PR, draft: true } }, 'its pull request is a draft'],
    ['a PR into another branch', { pr: { ...PR, base: 'next' } }, 'its pull request is into next, not main'],
    ['a PR at another commit', { pr: { ...PR, head: 'b'.repeat(40) } }, 'its pull request holds another commit than the one checked'],
    ['a conflict', { pr: { ...PR, conflict: true } }, 'it conflicts with main'],
    ['no checks', { pr: { ...PR, checks: [] } }, 'its pull request has no checks'],
    ['one failed check among passed ones', { pr: { ...PR, checks: [...PR.checks, { name: 'lint', state: 'fail' }] } }, 'checks failed: lint'],
    ['a check still running', { pr: { ...PR, checks: [...PR.checks, { name: 'e2e', state: 'running' }] } }, 'checks still running: e2e'],
    ['a base that moved', { upToDate: false }, 'main has moved on since'],
    ['a broken base', { baseChecks: [{ name: 'test', state: 'fail' }] }, 'main itself is failing: test'],
    ['a base still being checked', { baseChecks: [{ name: 'test', state: 'running' }] }, "main's own checks are still running: test"],
    ['an open question', { open: ['Q2'] }, 'still open: Q2'],
    ['a file of the owner', { owned: ['db.sql'] }, 'only the owner merges changes to db.sql'],
    ['a fact that could not be read', { unread: ['cannot read the pull request: no network'] }, 'cannot read the pull request: no network'],
  ];
  test.each(cases)('%s alone leaves it to the owner', (_name, change, reason) => {
    expect(against({ ...GOOD, ...change })).toEqual([reason]);
  });

  test('the rating is the last RISK line of the answer, and none when no line gives one', () => {
    expect(readRating('RISK: low is what the diff asks for.\nIt moves money.\n**RISK: high** — money: refunds')).toBe('high');
    expect(readRating('The risk is low.')).toBe(null);
  });
});

describe('asf merge on a project with a stand-in for GitHub', () => {
  const KEY = 'A-1';
  const BRANCH = 'feat/A-1-x';
  let root: string;
  let origin: string;
  let host: string;
  let now: number;
  let specs: SessionSpec[];
  let onSleep: () => void;
  let onRate: () => void;
  let rating: string;
  let opts: MergeOptions;

  const config = (merge: string, more = '') => `version: 1\ngit:\n  provider: github\ngates:\n  merge: ${merge}\n  final:\n    - "test ! -f broken.txt"\n${more}`;
  const plan = `# ${KEY} Work\nstatus: done\nsize: normal\nrisk: medium\nbranch: ${BRANCH}\nticket: none\n`
    + 'approved: Owner, 2026-12-25\n\n## Tasks\n- [x] 1. Task\n';
  /** A clean review of the commit that is checked out. */
  const clean = () => `# ${KEY} review round 1\nverdict: no blocking findings\ncommit: ${git(root, 'rev-parse', 'HEAD')}\n`
    + 'date: 2026-12-25 10:00\nrisk: medium\n\n## Reviewers\n\n## Kept\n\n## Dropped\n';
  const gate = async () => {
    const p = findProject(root);
    const { cfg, base } = baseConfig(p);
    await runGate(p, cfg, KEY, new Date(now), base);
  };
  const decide = (over: Partial<MergeOptions> = {}) => mergeKey(findProject(root), KEY, { ...opts, ...over });
  const mainFiles = () => git(origin, 'ls-tree', '--name-only', 'main').split('\n');
  const pr = () => readHost(host)[0];

  /** A commit on origin's main, made elsewhere. */
  function onMain(file: string, text: string): void {
    const other = path.join(tmpdir(), 'other');
    git(root, 'clone', '-q', origin, other);
    git(other, 'config', 'user.name', 'Other');
    git(other, 'config', 'user.email', 'other@example.com');
    write(other, file, text);
    git(other, 'add', '-A');
    git(other, '-c', 'commit.gpgsign=false', 'commit', '-qm', `Add ${file}`);
    git(other, 'push', '-q', 'origin', 'HEAD:main');
  }

  /** Finished work on its branch, reviewed, gated and pushed, with a green PR. */
  async function finished(cfg = config('auto'), files: Record<string, string> = { 'new.ts': 'export {};\n' }): Promise<void> {
    write(root, 'asf.config.yaml', cfg);
    commit(root, 'Add config');
    git(root, 'push', '-q', 'origin', 'main');
    git(root, 'switch', '-qc', BRANCH);
    write(root, `work/${KEY}/plan.md`, plan);
    for (const [f, text] of Object.entries(files)) write(root, f, text);
    commit(root, 'Build it');
    write(root, `work/${KEY}/review-1.md`, clean());
    commit(root, 'Finish the review');
    await gate();
    git(root, 'push', '-q', 'origin', BRANCH);
    const { number } = openPr(host, BRANCH, 'A-1: Work', git(root, 'rev-parse', 'HEAD'));
    setChecks(host, number, 'pass');
  }

  beforeEach(() => {
    const tmp = tmpdir();
    root = makeRepo(path.join(tmp, 'main'));
    origin = path.join(tmp, 'origin.git');
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(root, 'remote', 'add', 'origin', origin);
    git(root, 'push', '-q', '-u', 'origin', 'main');
    host = path.join(tmp, 'host.json');
    fs.mkdirSync(path.join(tmp, 'bin'));
    fs.symlinkSync(path.join(REPO, 'scripts', 'replay', 'gh.mjs'), path.join(tmp, 'bin', 'gh'));
    now = new Date(2026, 11, 25, 12, 0).getTime();
    specs = [];
    onSleep = () => {};
    onRate = () => {};
    rating = 'RISK: medium — a new module';
    opts = { claudeBin: '/usr/bin/true', clock: () => new Date(now), log: () => {},
      env: { ...process.env, PATH: `${path.join(tmp, 'bin')}${path.delimiter}${process.env.PATH}`, ASF_REPLAY_HOST: host },
      sleep: async (s) => { now += s * 1000; onSleep(); },
      start: async function* (spec) {
        specs.push(spec);
        onRate();
        yield { type: 'result', subtype: 'success', is_error: false, result: rating, total_cost_usd: 0.25 };
      } };
  });

  test('auto squashes the checked commit into the base and records it', async () => {
    await finished();
    const head = git(root, 'rev-parse', 'HEAD');
    const r = await decide();
    expect(mergeLine(r)).toBe(`merged ${head.slice(0, 7)}`);
    expect([r.risk, r.costUsd, pr().state, pr().headRefOid]).toEqual(['medium', 0.25, 'MERGED', head]);
    expect(mainFiles()).toContain('new.ts');
    expect(git(origin, 'rev-list', '--count', 'main')).toBe('3'); // one commit for the whole branch
    expect(mergeSummary(findProject(root), opts.env)).toEqual([`A-1: merged ${head.slice(0, 7)} | merged by asf`]);
  });

  test('the rating session can only read, and is not shown the plan', async () => {
    await finished();
    await decide();
    expect(claudeArgs(specs[0], null).join(' ')).toContain('--model opus --effort medium');
    // `user`: neither the settings nor the CLAUDE.md of the branch it rates
    expect(claudeArgs(specs[0], null).slice(-5)).toEqual(['--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--setting-sources', 'user']);
    expect(specs[0].prompt).toContain('work/A-1/ is not to be read');
  });

  test('report says what it would do, and merges nothing', async () => {
    await finished(config('report'));
    const r = await decide();
    expect(mergeLine(r)).toBe(`would merge ${git(root, 'rev-parse', '--short=7', 'HEAD')}`);
    expect(pr().state).toBe('OPEN');
    mergePr(host, 1, r.commit);
    expect(mergeSummary(findProject(root), opts.env)[0]).toMatch(/ \| you merged it as it was$/);
  });

  test('a branch that turns auto on for itself changes nothing', async () => {
    await finished(config('person'), { 'asf.config.yaml': config('auto') });
    expect(mergeLine(await decide())).toBe('gates.merge is person: the owner merges');
    expect([pr().state, specs.length]).toEqual(['OPEN', 0]);
  });

  test("work that touches CI, a migration or the project's own owner_paths is left without being rated", async () => {
    await finished(config('auto', '  owner_paths: ["src/billing/**"]\n'),
      { '.github/workflows/ci.yml': 'on: push\n', 'db/migrate/1_add.rb': 'x\n', 'src/billing/vat.ts': 'export {};\n', 'src/other.ts': 'export {};\n' });
    expect((await decide()).reasons).toEqual(['only the owner merges changes to .github/workflows/ci.yml, db/migrate/1_add.rb, src/billing/vat.ts']);
    expect(specs.length).toBe(0);
  });

  test('code committed after the review is named, though the gates passed on it', async () => {
    await finished();
    write(root, 'late.ts', 'export {};\n');
    commit(root, 'One more thing');
    await gate();
    git(root, 'push', '-q', 'origin', BRANCH);
    expect((await decide()).reasons).toEqual(['changed after the last review: late.ts']);
  });

  test('a rating session that gives no rating leaves it to the owner', async () => {
    await finished();
    rating = 'I could not read the diff.';
    expect((await decide()).reasons).toEqual(['the finished diff was not rated']);
    expect(pr().state).toBe('OPEN');
  });

  test('it waits for a running check, and merges once it passed', async () => {
    await finished();
    setChecks(host, 1, 'running');
    let sleeps = 0;
    onSleep = () => { if (++sleeps === 2) setChecks(host, 1, 'pass'); };
    expect((await decide()).merged).toBe(true);
    expect(sleeps).toBe(2);
  });

  test('a check that has not ended after 30 minutes leaves it to the owner', async () => {
    await finished();
    setChecks(host, 1, 'running');
    const from = now;
    onSleep = () => { now += 580_000; }; // ten minutes a look
    expect((await decide()).reasons).toEqual(['checks still running: test']);
    expect((now - from) / 60_000).toBe(30);
    expect(specs.length).toBe(0);
  });

  test('a PR whose checks have not shown up yet is given time', async () => {
    await finished();
    setChecks(host, 1, 'none');
    onSleep = () => setChecks(host, 1, 'pass');
    expect((await decide()).merged).toBe(true);
  });

  test('a base that moved is brought in, gated and checked again before the merge', async () => {
    await finished();
    onMain('theirs.ts', 'export {};\n');
    const before = git(root, 'rev-parse', 'HEAD');
    const r = await decide();
    expect(r.merged).toBe(true);
    expect(r.commit).not.toBe(before);
    expect(git(root, 'show', `HEAD:work/${KEY}/gates.md`)).toContain(`commit: ${git(root, 'rev-parse', 'HEAD~1')}`);
    expect(mainFiles()).toEqual(expect.arrayContaining(['new.ts', 'theirs.ts']));
  });

  test('gates that fail with the newest base leave the branch as it was', async () => {
    await finished();
    onMain('broken.txt', 'x\n');
    const before = git(root, 'rev-parse', 'HEAD');
    expect((await decide()).reasons).toEqual(['the final gates fail with the newest main']);
    expect([git(root, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', BRANCH)]).toEqual([before, before]);
  });

  test('a conflict with the newest base leaves the branch as it was', async () => {
    await finished();
    onMain('new.ts', 'export const other = 1;\n');
    const before = git(root, 'rev-parse', 'HEAD');
    expect((await decide()).reasons).toEqual(['it conflicts with main']);
    expect([git(root, 'rev-parse', 'HEAD'), git(root, 'status', '--porcelain')]).toEqual([before, '']);
  });

  test('a base that keeps moving is brought in twice, then left to the owner', async () => {
    await finished();
    onRate = () => onMain('first.ts', 'x\n');
    let n = 0;
    const r = await decide({ log: (t) => { if (t.includes('bringing it in')) onMain(`again${n++}.ts`, 'x\n'); } });
    expect(r.reasons).toEqual(['main has moved on since']);
    expect(git(root, 'log', '--format=%s', 'main..HEAD').split('\n').filter((s) => s.endsWith('bring in main')).length).toBe(2);
    expect(pr().state).toBe('OPEN');
  });

  test('a commit pushed while it is being rated stops the merge', async () => {
    await finished();
    onSleep = () => { now += 60_000; };
    onRate = () => {
      const other = path.join(tmpdir(), 'other');
      git(root, 'clone', '-q', '-b', BRANCH, origin, other);
      git(other, '-c', 'user.name=O', '-c', 'user.email=o@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'late');
      git(other, 'push', '-q', 'origin', BRANCH);
    };
    expect((await decide()).reasons).toEqual(['its pull request holds another commit than the one checked']);
    expect(mainFiles()).not.toContain('new.ts');
  });

  test('in a private project a failed catch-up puts the gate record in the home back', async () => {
    const env = { ...process.env, ASF_HOME: path.join(tmpdir(), 'home') };
    link(root, null, { create: true, specs: false }, env);
    const dir = path.join(env.ASF_HOME, 'projects', 'main');
    write(dir, 'config.yaml', config('auto'));
    git(root, 'switch', '-qc', BRANCH);
    write(root, 'new.ts', 'export {};\n');
    commit(root, 'Build it');
    write(dir, `work/${KEY}/plan.md`, plan);
    write(dir, `work/${KEY}/review-1.md`, clean());
    const p = findProject(root, env);
    await runGate(p, p.cfg, KEY, new Date(now), 'home');
    git(root, 'push', '-q', 'origin', BRANCH);
    openPr(host, BRANCH, 'Work', git(root, 'rev-parse', 'HEAD'));
    setChecks(host, 1, 'pass');
    const record = () => fs.readFileSync(path.join(dir, 'work', KEY, 'gates.md'), 'utf8');
    const before = record();
    onMain('broken.txt', 'x\n');
    expect((await mergeKey(p, KEY, opts)).reasons).toEqual(['the final gates fail with the newest main']);
    expect(record()).toBe(before);
    git(origin, 'update-ref', 'refs/heads/main', git(root, 'rev-parse', 'main'));
    expect((await mergeKey(p, KEY, opts)).merged).toBe(true);
  });

  test('a run merges the work it finished, by its own gate', async () => {
    write(root, 'asf.config.yaml', config('auto', 'loop:\n  worktrees: ../wt\n'));
    commit(root, 'Add config');
    git(root, 'push', '-q', 'origin', 'main');
    git(root, 'switch', '-qc', BRANCH);
    write(root, `work/${KEY}/plan.md`, plan.replace('status: done', 'status: ready'));
    write(root, 'new.ts', 'export {};\n');
    commit(root, 'Build it');
    write(root, `work/${KEY}/review-1.md`, clean());
    commit(root, 'Finish the review');
    git(root, 'switch', '-q', 'main');
    const finish = (cwd: string) => {
      write(cwd, `work/${KEY}/plan.md`, plan);
      commit(cwd, 'Add the report');
      git(cwd, 'push', '-q', 'origin', BRANCH);
      openPr(host, BRANCH, 'Work', git(cwd, 'rev-parse', 'HEAD'));
      setChecks(host, 1, 'pass');
    };
    const work = fakeSessions([{}, { run: finish }], KEY, (cwd) => path.join(cwd, 'work', KEY, 'plan.md'));
    let text = '';
    const env = { ...opts.env, CLAUDE_CONFIG_DIR: tmpdir(), ANTHROPIC_API_KEY: undefined } as NodeJS.ProcessEnv;
    const [o] = await run(findProject(root), [KEY], { env, claudeBin: '/usr/bin/true', clock: opts.clock, sleep: opts.sleep,
      out: (t) => { text += t; }, start: (spec) => (spec.tools ? opts : work).start(spec) });
    expect([o.result, o.sessions, pr().state]).toEqual(['done', 2, 'MERGED']);
    expect(o.merge).toBe(`merged ${pr().headRefOid.slice(0, 7)} (rating it cost $0.25)`);
    expect(text).toContain(`\n  ${o.merge}\n`);
  });

  test('a run session cannot merge by itself', async () => {
    await finished();
    const r = asf(root, ['merge', KEY], { ...opts.env, ASF_UNATTENDED: '1' } as Record<string, string>);
    expect([r.code, r.stderr]).toEqual([2, 'asf: a run session does not merge; the runner decides when the work is done\n']);
    expect(pr().state).toBe('OPEN');
  });

  test('a base that is failing stops the merge', async () => {
    await finished();
    expect((await decide({ env: { ...opts.env, ASF_REPLAY_BASE_CHECKS: 'fail' } })).reasons).toEqual(['main itself is failing: test']);
  });
});
