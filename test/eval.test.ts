import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { trialPath, trialVoid } from '../scripts/eval/clean.ts';
import { comparePair, decide, overall, touchesJudge } from '../scripts/eval/decide.ts';
import { type PlanMark, type Stamped, type TrialRecord, digestSession, falseAlarms, phaseBreakdown, readReviews }
  from '../scripts/eval/digest.ts';
import { EVAL, hiddenResults, prepareTrial } from '../scripts/eval/trial.ts';
import { readKey, runsDir } from '../src/status.ts';
import { findProject } from '../src/store.ts';
import { REPO, approvedWork, asf, makeRepo, tmpdir } from './helpers.ts';

const SESSION = path.join(REPO, 'scripts', 'eval', 'session.ts');

test('eval mode refuses a repo that is not the fixture and starts no session', () => {
  const tmp = tmpdir();
  const repo = makeRepo(path.join(tmp, 'r'));
  approvedWork(repo, 'k');
  const r = asf(repo, ['run', 'k'], { ASF_EVAL: SESSION, ASF_EVAL_PLUGIN: REPO, ASF_EVAL_RECORD: path.join(tmp, 'rec') });
  expect(r.code).toBe(2);
  expect(r.stderr).toContain('ASF_EVAL is set, but this repo is not a replay fixture');
  expect(fs.existsSync(path.join(tmp, 'wt'))).toBe(false); // the config's loop.worktrees (../wt): a run would create it
  expect(readKey(runsDir(findProject(repo, process.env), repo), 'k').filter((e) => e.kind === 'session_start')).toEqual([]);
  expect(fs.existsSync(path.join(tmp, 'rec'))).toBe(false);
});

/** The trial start states of `key` (prepareTrial), checked out on its branch: the build start with eval/<key>/fixed/
 * on top, and the review start (the frozen diff already committed). */
function frozen(key: string): { fixedDir: string; reviewDir: string } {
  const [build, review] = (['build', 'review'] as const).map((stage) => {
    const { repo, branch } = prepareTrial(stage, key, path.join(tmpdir(), stage));
    const r = spawnSync('git', ['switch', branch], { cwd: repo, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return repo;
  });
  fs.cpSync(path.join(EVAL, key, 'fixed'), build, { recursive: true });
  return { fixedDir: build, reviewDir: review };
}

test.each(['list-units', 'add-temperature-units', 'custom-units', 'add-mass-units', 'batch-convert'])('the answer key of %s matches its frozen diff', (key) => {
  const { fixedDir, reviewDir } = frozen(key);
  const k = JSON.parse(fs.readFileSync(path.join(EVAL, key, 'answer-key.json'), 'utf8'));
  const names = k.problems.map((p: { test: string }) => p.test);
  // on fixed/: the project's own gate, every review test and every acceptance test pass
  expect(spawnSync(process.execPath, ['--test'], { cwd: fixedDir, encoding: 'utf8' }).status).toBe(0);
  expect(Object.values(hiddenResults(fixedDir, path.join(EVAL, key, 'review.test.js'))).every(Boolean)).toBe(true);
  expect(Object.values(hiddenResults(fixedDir, path.join(EVAL, key, 'acceptance.test.js'))).every(Boolean)).toBe(true);
  // on review/: the gate still passes (the diff reached review), and exactly the planted problems' tests fail
  expect(spawnSync(process.execPath, ['--test'], { cwd: reviewDir, encoding: 'utf8' }).status).toBe(0);
  const planted = hiddenResults(reviewDir, path.join(EVAL, key, 'review.test.js'));
  expect(Object.keys(planted).sort()).toEqual([...names].sort());
  expect(Object.values(planted).some(Boolean)).toBe(false);
  expect(names.length).toBeGreaterThanOrEqual(3);
});

test('the clean change of set-decimals passes every test and plants nothing', () => {
  const { fixedDir, reviewDir } = frozen('set-decimals');
  expect(JSON.parse(fs.readFileSync(path.join(EVAL, 'set-decimals', 'answer-key.json'), 'utf8')).problems).toEqual([]);
  for (const dir of [fixedDir, reviewDir]) {
    expect(spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8' }).status).toBe(0);
    expect(Object.values(hiddenResults(dir, path.join(EVAL, 'set-decimals', 'acceptance.test.js')))).toEqual([true, true]);
  }
});

test("a key's own asf.config.yaml replaces the project's on main in the build stage only", () => {
  const want = fs.readFileSync(path.join(EVAL, 'add-mass-units', 'asf.config.yaml'), 'utf8');
  const show = (repo: string, ref: string) =>
    spawnSync('git', ['show', `${ref}:asf.config.yaml`], { cwd: repo, encoding: 'utf8' }).stdout;
  const build = prepareTrial('build', 'add-mass-units', tmpdir());
  for (const ref of ['main', 'origin/main', build.branch]) expect(show(build.repo, ref)).toBe(want);
  const review = prepareTrial('review', 'add-mass-units', tmpdir());
  expect(show(review.repo, 'main')).toBe(fs.readFileSync(path.join(EVAL, '..', 'project', 'asf.config.yaml'), 'utf8'));
});

test('a digest counts a repeated message once and gives a sub-agent its own tokens and time', () => {
  const u = (input: number, read: number) => ({ input_tokens: input, cache_read_input_tokens: read,
    cache_creation_input_tokens: 0, output_tokens: 1 });
  const lines: Stamped[] = [
    { at: '2026-11-25T10:00:00.000Z', msg: { type: 'system', subtype: 'init', session_id: 's', model: 'm',
      plugins: [{ name: 'asf', path: '/b' }] } },
    { at: '2026-11-25T10:00:01.000Z', msg: { type: 'assistant', parent_tool_use_id: null, message: { id: 'a1',
      usage: u(5, 100), content: [{ type: 'tool_use', id: 't1', name: 'Agent',
        input: { description: 'fresh-eyes review', subagent_type: 'general-purpose', model: 'sonnet' } }] } } },
    { at: '2026-11-25T10:00:01.000Z', msg: { type: 'assistant', parent_tool_use_id: null, message: { id: 'a1',
      usage: u(5, 100), content: [{ type: 'text', text: 'same message, second block' }] } } },
    { at: '2026-11-25T10:00:02.000Z', msg: { type: 'assistant', parent_tool_use_id: 't1', message: { id: 'b1',
      usage: u(7, 50), content: [{ type: 'tool_use', id: 't2', name: 'Read',
        input: { file_path: '/b/skills/guide/references/formats.md' } }] } } },
    { at: '2026-11-25T10:00:31.000Z', msg: { type: 'user', parent_tool_use_id: null, message: {
      content: [{ type: 'tool_result', tool_use_id: 't1' }] } } },
  ];
  const d = digestSession(lines);
  expect(d.mainTokens).toEqual({ input: 5, cacheRead: 100, cacheWrite: 0 });
  expect(d.agents).toEqual([{ id: 't1', description: 'fresh-eyes review', type: 'general-purpose', model: 'sonnet',
    tokens: { input: 7, cacheRead: 50, cacheWrite: 0 } }]);
  expect(d.tools.find((t) => t.id === 't1')?.ms).toBe(30000);
  expect(d.references).toEqual(['/b/skills/guide/references/formats.md']);
});

test('a phase breakdown counts time and tokens by the plan at the time, and from the end commit on as after stage end', () => {
  const a = (at: string, id: string, input: number, read: number, content: unknown[] = []): Stamped => ({ at,
    msg: { type: 'assistant', parent_tool_use_id: null, message: { id, content,
      usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: 0 } } } });
  const session: Stamped[] = [
    { at: '2026-11-25T10:00:00.000Z', msg: { type: 'system', subtype: 'init' } },
    a('2026-11-25T10:00:10.000Z', 'a1', 5, 100, [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]),
    a('2026-11-25T10:00:10.000Z', 'a1', 5, 100, [{ type: 'text', text: 'same message, second block' }]),
    a('2026-11-25T10:00:30.000Z', 'a2', 3, 50),
    a('2026-11-25T10:01:00.000Z', 'a3', 2, 0),
    { at: '2026-11-25T10:01:05.000Z', msg: { type: 'result' } },
  ];
  const mark = (at: string, status: string, ticked: number): PlanMark => ({ at, commit: at, status, ticked, total: 2 });
  const marks = [mark('2026-11-25T09:59:00.000Z', 'approved', 0), mark('2026-11-25T10:00:20.000Z', 'building', 1),
    mark('2026-11-25T10:00:50.000Z', 'review', 2)];
  const tokens = (input: number, cacheRead: number) => ({ input, cacheRead, cacheWrite: 0 });
  expect(phaseBreakdown([session], marks, 'review')).toEqual([
    { plan: 'approved 0/2', ms: 30000, tokens: tokens(5, 100), tools: 1 },
    { plan: 'building 1/2', ms: 30000, tokens: tokens(3, 50), tools: 0 },
    { plan: 'after stage end', ms: 5000, tokens: tokens(2, 0), tools: 0 },
  ]);
});

test('a trial is void unless every session shows it ran only the candidate', () => {
  const asf = tmpdir();
  const builtin = { name: 'cc-plugin-telemetry', path: 'builtin' };
  const only = { plugins: [{ name: 'asf', path: asf }, builtin], mcpServers: [] };
  expect(trialVoid([only, only], asf)).toBe(null);
  expect(trialVoid([only, { plugins: [{ name: 'asf', path: REPO }], mcpServers: [] }], asf))
    .toBe(`session 2: the session loaded [{"name":"asf","path":"${REPO}"}], not only asf at ${asf}`);
  expect(trialVoid([{ ...only, mcpServers: ['claude.ai Figma'] }], asf))
    .toBe('session 1: the session has MCP servers: claude.ai Figma');
  expect(trialVoid([only, null], asf)).toBe('session 2: recorded no init message');
  expect(trialVoid([], asf)).toBe('no session started');
});

test("a trial's PATH puts the staged plugin's bin first and drops any other folder holding an asf", () => {
  const tmp = tmpdir();
  const [foreign, tools] = [path.join(tmp, 'installed', 'bin'), path.join(tmp, 'tools')];
  fs.mkdirSync(foreign, { recursive: true });
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(foreign, 'asf'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(tools, 'asf.txt'), '');
  expect(trialPath('/s/bin', '/s/plugin/bin', [foreign, tools].join(path.delimiter)))
    .toBe(['/s/bin', '/s/plugin/bin', tools].join(path.delimiter));
});

test('a kept finding is a false alarm when no planted problem is in its file within a few lines of it', () => {
  const review = (n: number, kept: string[]) => ({ round: n, text: [`# k review round ${n}`, 'verdict: changes requested', '',
    '## Reviewers', '- fresh-eyes · sonnet · high · changes requested', '## Kept', ...kept,
    '## Dropped', '- nit · README.md:1 · dropped findings never count'].join('\n') });
  const { kept } = readReviews([
    review(2, ['- should-fix · src/cli.js:40 · far below the planted lines']),
    review(1, ['- blocker · src/cli.js:9 · inside P1', '- should-fix · test/cli.test.js:29 · four lines past P4',
      '- nit · src/units.js · no line, in a planted file', '- should-fix · src/units.js:20-31 · a range that reaches P3',
      '- nit · README.md:3 · a file with no planted problem']),
  ]);
  const problems = [{ file: 'src/cli.js', lines: '7-9' }, { file: 'src/units.js', lines: '32-35' },
    { file: 'test/cli.test.js', lines: '22-25' }];
  expect(falseAlarms(kept, problems).map((f) => `${f.round}: ${f.line}`)).toEqual([
    '1: - nit · README.md:3 · a file with no planted problem', '2: - should-fix · src/cli.js:40 · far below the planted lines']);
});

/** A complete review trial; `over` changes what a test is about. */
const t = (over: Partial<TrialRecord>): TrialRecord => ({
  stage: 'review', key: 'list-units', n: 1, outcome: 'stage-end', partial: false, void: null, timeMs: 600000,
  costUsd: 2, models: {}, acceptance: {}, caught: ['P1', 'P2', 'P3'], missed: [], sessions: [], notes: [], plan: [],
  phases: [], runner: [], ...over,
});

describe('keep or revert', () => {
  test('a faster change that loses two catches is rejected', () => {
    const best = [t({}), t({}), t({})];
    const cand = [t({ timeMs: 300000, caught: ['P1', 'P2'], missed: ['P3'] }),
      t({ timeMs: 300000, caught: ['P1', 'P2'], missed: ['P3'] }), t({ timeMs: 300000 })];
    expect(decide(best, cand).verdict).toBe('reject');
  });
  test('losing one catch over three trials asks for more trials', () => {
    const best = [t({}), t({}), t({})];
    const cand = [t({ caught: ['P1', 'P2'], missed: ['P3'] }), t({}), t({})];
    expect(decide(best, cand).verdict).toBe('more-trials');
    // the same single drop over six trials a side stays
    const six = (x: TrialRecord) => [x, t({}), t({}), t({}), t({}), t({})];
    expect(decide(six(t({})), six(t({ caught: ['P1', 'P2'], missed: ['P3'] }))).verdict).toBe('reject');
  });
  test('sides with different numbers of complete trials are not compared by their sums', () => {
    const six = [t({}), t({}), t({}), t({}), t({}), t({})];
    expect(decide(six, [t({}), t({}), t({})]).verdict).toBe('more-trials');
  });
  test('more bad ends on one side counts against it, and fewer is an accuracy gain', () => {
    const failed = () => t({ outcome: 'failed', caught: ['P1', 'P2', 'P3'] });
    const best = [failed(), failed(), t({})];
    expect(decide(best, [t({}), t({}), t({})]).verdict).toBe('keep-flagged');
    expect(decide([t({}), t({}), t({})], best).verdict).toBe('reject');
  });
  test('a time gain inside the baseline spread is reverted', () => {
    const best = [t({ timeMs: 500000 }), t({ timeMs: 600000 }), t({ timeMs: 700000 })]; // spread 200000
    const cand = [t({ timeMs: 450000 }), t({ timeMs: 450000 }), t({ timeMs: 450000 })]; // gain 150000
    expect(decide(best, cand).verdict).toBe('revert');
  });
  test('a time gain beyond the spread is kept unless cost rises beyond its spread', () => {
    const best = [t({ timeMs: 590000 }), t({ timeMs: 600000 }), t({ timeMs: 610000 })];
    const faster = [t({ timeMs: 400000 }), t({ timeMs: 400000 }), t({ timeMs: 400000 })];
    expect(decide(best, faster).verdict).toBe('keep');
    const costlier = faster.map((x) => ({ ...x, costUsd: 3 }));
    expect(decide(best, costlier).verdict).toBe('revert');
  });
  test('partial trials do not count', () => {
    const best = [t({}), t({}), t({})];
    expect(decide(best, [t({}), t({}), t({ partial: true })]).verdict).toBe('more-trials');
  });
  test('an unchanged stage does not veto a gain; a costlier stage vetoes a plain keep but only flags an accuracy gain', () => {
    const better = comparePair('review', 'list-units', [t({ caught: ['P1'], missed: ['P2', 'P3'] }), t({ caught: ['P1'] }), t({ caught: ['P1'] })],
      [t({}), t({}), t({})]);
    const same = comparePair('build', 'list-units', [t({ stage: 'build' }), t({ stage: 'build' }), t({ stage: 'build' })],
      [t({ stage: 'build' }), t({ stage: 'build' }), t({ stage: 'build' })]);
    expect([better.verdict, same.verdict]).toEqual(['keep-flagged', 'revert']);
    expect(overall([better, same]).verdict).toBe('keep-flagged');
    const costlier = comparePair('build', 'list-units', [t({ stage: 'build' }), t({ stage: 'build' }), t({ stage: 'build' })],
      [t({ stage: 'build', costUsd: 3 }), t({ stage: 'build', costUsd: 3 }), t({ stage: 'build', costUsd: 3 })]);
    expect(overall([better, costlier])).toEqual({ verdict: 'keep-flagged', why: '1 of 2 stage/key pairs: keep-flagged '
      + '(accuracy is better); build/list-units got slower or costlier beyond its spread, for the owner to judge' });
    const faster = comparePair('review', 'list-units', [t({ timeMs: 590000 }), t({ timeMs: 600000 }), t({ timeMs: 610000 })],
      [t({ timeMs: 400000 }), t({ timeMs: 400000 }), t({ timeMs: 400000 })]);
    expect([faster.verdict, overall([faster, costlier]).verdict]).toEqual(['keep', 'revert']);
    // a flagged gain is left to the owner even when its own cost rose beyond its spread
    const dearer = comparePair('review', 'list-units', [t({ caught: ['P1'], missed: ['P2', 'P3'] }), t({ caught: ['P1'] }), t({ caught: ['P1'] })],
      [t({ costUsd: 3 }), t({ costUsd: 3 }), t({ costUsd: 3 })]);
    expect(overall([dearer]).verdict).toBe('keep-flagged');
  });
  test('a candidate whose meta.json cannot show its changed files is rejected', () => {
    const dir = tmpdir();
    for (const [name, meta] of [['best', '{"changed":[]}'], ['none', null], ['bad', '{"base":"main","changed":"src/x.ts"}']] as const) {
      const v = path.join(dir, name);
      fs.mkdirSync(path.join(v, 'review', 'k', '1'), { recursive: true });
      fs.writeFileSync(path.join(v, 'review', 'k', '1', 'trial.json'), JSON.stringify(t({ key: 'k' })));
      if (meta !== null) fs.writeFileSync(path.join(v, 'meta.json'), meta);
    }
    for (const cand of ['none', 'bad']) {
      const r = spawnSync('node', [path.join(REPO, 'scripts', 'eval', 'eval.ts'), 'compare', path.join(dir, 'best'), path.join(dir, cand)],
        { encoding: 'utf8' });
      expect(r.status).toBe(0);
      const out = JSON.parse(r.stdout);
      expect([out.verdict, out.base]).toEqual(['reject', cand === 'bad' ? 'main' : null]);
    }
  });
  test('compare refuses a stage and key that two best folders both hold', () => {
    const dir = tmpdir();
    for (const name of ['a', 'b', 'cand']) {
      fs.mkdirSync(path.join(dir, name, 'review', 'k', '1'), { recursive: true });
      fs.writeFileSync(path.join(dir, name, 'review', 'k', '1', 'trial.json'), JSON.stringify(t({ key: 'k' })));
      fs.writeFileSync(path.join(dir, name, 'meta.json'), '{"changed":[]}');
    }
    const r = spawnSync('node', [path.join(REPO, 'scripts', 'eval', 'eval.ts'), 'compare', path.join(dir, 'a'),
      path.join(dir, 'b', 'review'), path.join(dir, 'cand')], { encoding: 'utf8' });
    expect([r.status, r.stdout]).toEqual([2, '']);
    expect(r.stderr).toContain(`review/k has trials in both ${path.join(dir, 'a')} and ${path.join(dir, 'b', 'review')}`);
  });
  test('only paths inside the judge count as touching it', () => {
    expect(touchesJudge(['fixtures/unit-converter/eval/list-units/plan.md', 'src/cli.ts', 'fixtures-old/x', 'scripts/evaluate.ts',
      'test/eval.test.ts', 'test/eval.test.ts.bak', '.claude/skills/improve/SKILL.md', 'scripts/eval/run.ts']))
      .toEqual(['fixtures/unit-converter/eval/list-units/plan.md', 'test/eval.test.ts',
        '.claude/skills/improve/SKILL.md', 'scripts/eval/run.ts']);
  });
});
