import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { type DirectorOpts, seed, tick } from '../scripts/replay/director.ts';
import { makeFixtureRepo } from '../scripts/replay/fixture.ts';
import { readHost } from '../scripts/replay/host.ts';
import { replaySession } from '../scripts/replay/session.ts';
import { type Step, scriptedMessages } from '../scripts/replay/steps.ts';
import { TEMP_Q1_OPTION_2_MARKER } from '../scripts/replay/story.ts';
import { type Card, Cache, snapshot } from '../src/board/model.ts';
import { prTableAsync } from '../src/git.ts';
import type { SessionSpec } from '../src/session.ts';
import { writeInbox } from '../src/inbox.ts';
import { type RunOptions, run } from '../src/runner.ts';
import { isoLocal, readKey, runsDir } from '../src/status.ts';
import { branchForKey, findProject } from '../src/store.ts';
import { parsePlan, parseQuestions } from '../src/work.ts';
import { REPO, approvedWork, asf, git, makeRepo, tmpdir, write } from './helpers.ts';

const SESSION = path.join(REPO, 'scripts', 'replay', 'session.ts');
const CLI = path.join(REPO, 'src', 'cli.ts');

/** The environment of a replay made in `tmp`: its own home, the fake host first on PATH, no pacing. */
function replayEnv(tmp: string): NodeJS.ProcessEnv {
  return { ...process.env, ASF_HOME: path.join(tmp, 'home'), ASF_REPLAY: SESSION,
    ASF_REPLAY_HOST: path.join(tmp, 'host.json'), ASF_REPLAY_SPEED: '0', ASF_REPLAY_SCENES: '',
    PATH: `${path.join(tmp, 'bin')}${path.delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: undefined };
}

/** The env of the replay whose repo is `repo` (made by replayHarness in its folder's parent). */
const envOf = (repo: string) => replayEnv(path.dirname(repo));

/** The runner's status folder of the replay's repo. */
function runs(repo: string): string {
  return runsDir(findProject(repo, envOf(repo)), repo);
}

/** The text of the key's work file `name` on its branch; '' when there is none. */
function onBranch(repo: string, key: string, name: string): string {
  const branch = branchForKey(findProject(repo, envOf(repo)), key);
  if (branch === null) return '';
  const r = spawnSync('git', ['show', `refs/heads/${branch}:work/${key}/${name}`], { cwd: repo, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : '';
}

/** The plan's status on the key's branch. */
function status(repo: string, key: string): string {
  return parsePlan(`work/${key}/plan.md`, onBranch(repo, key, 'plan.md')).status;
}

/** Whether `branch` is merged into main. */
function merged(repo: string, branch: string): boolean {
  return spawnSync('git', ['merge-base', '--is-ancestor', branch, 'main'], { cwd: repo }).status === 0;
}

/** The number of tasks in the key's plan on its branch. */
function tasks(repo: string, key: string): number {
  return parsePlan(`work/${key}/plan.md`, onBranch(repo, key, 'plan.md')).tasks.length;
}

/** The text of `rel` on main; '' when main has no such file. */
function fileOnMain(repo: string, rel: string): string {
  const r = spawnSync('git', ['show', `main:${rel}`], { cwd: repo, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : '';
}

const planOnMain = (repo: string, key: string) => fileOnMain(repo, `work/${key}/plan.md`);

/** Whether any gate record of the key, on any branch, said `result: fail`. Each gate run commits its gates.md, so
 * the history keeps a failure that a later pass overwrote. */
function gatesLogHadFailure(repo: string, key: string): boolean {
  const file = `work/${key}/gates.md`;
  return git(repo, 'log', '--all', '--format=%H', '--', file).split('\n').filter(Boolean)
    .some((commit) => /^result: fail$/m.test(git(repo, 'show', `${commit}:${file}`)));
}

/** The number of the open PR the fake host has for `branch`; undefined when there is none. */
function openPrNumber(h: { hostFile: string }, branch: string): number | undefined {
  return readHost(h.hostFile).find((pr) => pr.headRefName === branch && pr.state === 'OPEN')?.number;
}

/** The board model's card for the key, with the PR table from the fake host. */
async function card(repo: string, key: string): Promise<Card | undefined> {
  const env = envOf(repo);
  const prs = await prTableAsync(findProject(repo, env).cfg, repo, env);
  return snapshot({ path: repo, name: 'unit-converter' }, { [repo]: prs }, new Cache(), false, env).board.cards
    .find((c) => c.key === key);
}

/** A fixture repo with the fake host, seeded by the director. The director's runs are `node src/cli.ts run <key>`
 * children with the replay env, as in the demo, so the CLI's replay path is the one under test; the board's are
 * in-process. `until` ticks the director (and awaits the runs it started) until `pred` holds; `answer` answers an
 * item the way the board does, then runs the key as the board would. `heldOnce`: the first run the director starts
 * for that key finds it held by another live run, as when the board's run for an answer takes the key first. */
async function replayHarness(opts: { holdMerge?: boolean; heldOnce?: string } = {}) {
  const tmp = tmpdir();
  const { repo } = makeFixtureRepo(tmp);
  const env = replayEnv(tmp);
  fs.mkdirSync(path.join(tmp, 'bin'));
  fs.symlinkSync(path.join(REPO, 'scripts', 'replay', 'gh.mjs'), path.join(tmp, 'bin', 'gh'));
  const hostFile = env.ASF_REPLAY_HOST as string;
  const runOpts = (mode: RunOptions['mode']): RunOptions => ({ start: replaySession, claudeBin: 'replay',
    clock: () => new Date(), sleep: async () => {}, out: () => {}, env, mode });
  const started: Array<Promise<unknown>> = [];
  const output: string[] = []; // the director's runs' output, for a timeout's message
  let heldOnce = opts.heldOnce;
  const startRun = (key: string): Promise<unknown> => {
    let hold: string | null = null;
    if (key === heldOnce) {
      heldOnce = undefined;
      hold = path.join(repo, '.git', `asf-run-${key}.pid`); // the runner's lock, held by this live process
      fs.writeFileSync(hold, String(process.pid));
    }
    const done = new Promise<void>((resolve) => {
      const child = spawn(process.execPath, [CLI, 'run', key], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const keep = (b: Buffer) => output.push(`${key}: ${b.toString('utf8')}`);
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      child.on('exit', () => resolve());
    }).finally(() => {
      if (hold !== null) fs.rmSync(hold, { force: true });
    });
    started.push(done);
    return done;
  };
  const o: DirectorOpts = { repo, env, hostFile, speed: 0, holdMerge: opts.holdMerge, startRun };
  seed(o);

  async function until(pred: () => boolean, timeoutMs = 90_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      await tick(o);
      await Promise.all(started.splice(0));
      if (pred()) return;
      if (Date.now() > end) throw new Error(`timed out waiting for the replay; its runs said:\n${output.join('')}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async function answer(key: string, id: string, choice: number | string, way: 'record' | 'apply'): Promise<void> {
    const questions = onBranch(repo, key, 'questions.md');
    const item = parseQuestions('questions.md', questions).find((q) => q.id === id);
    if (item === undefined) throw new Error(`${id} is not in ${key}'s questions.md`);
    const kind = item.kind as 'question' | 'assumption';
    const [verdict, text] = choice === 'confirm' ? ['confirmed', '']
      : choice === 'overturn' ? ['overturned', 'No: change it']
        : typeof choice === 'number' // the option's label, as the board sends it
          ? ['answered', item.options[choice - 1].label]
          : ['answered', choice];
    const now = new Date();
    writeInbox(runs(repo), key, { id, verdict: verdict as 'answered' | 'confirmed' | 'overturned', text,
      name: git(repo, 'config', 'user.name'), date: isoLocal(now).slice(0, 10), kind, way, sent: isoLocal(now) });
    await run(findProject(repo, env), [key], runOpts(way === 'apply' ? 'apply' : 'answered'));
  }

  return { repo, runs: runs(repo), hostFile, until, answer };
}

test('replay mode refuses a repo that is not the fixture and starts no session', () => {
  const tmp = tmpdir();
  const repo = makeRepo(path.join(tmp, 'r'));
  approvedWork(repo, 'k');
  // a module that exists, so without the refusal the run would get as far as making its worktree
  const session = write(tmp, 'session.ts', 'export function replaySession() { throw new Error("started"); }\n');
  // the bug: a marker in the global git config marks every repo; only the repo's own (local) config counts
  const global = write(tmp, 'gitconfig', '[asf]\n\tfixture = unit-converter\n');
  const r = asf(repo, ['run', 'k'], { ASF_REPLAY: session, GIT_CONFIG_GLOBAL: global });
  expect(r.code).toBe(2);
  expect(r.stderr).toContain('this repo is not a replay fixture');
  expect(fs.existsSync(path.join(tmp, 'wt'))).toBe(false); // the config's loop.worktrees (../wt): a run would create it
});

test('the fixture repo passes its own gates and asf check', () => {
  const { repo } = makeFixtureRepo(tmpdir());
  expect(spawnSync('node', ['--test'], { cwd: repo }).status).toBe(0);
  expect(asf(repo, ['check']).stdout.trim()).toBe('ok');
  expect(git(repo, 'config', '--get', 'asf.fixture')).toBe('unit-converter');
});

test('a scripted session whose commit fails ends with git\'s error, not quietly', async () => {
  // the bug: a replay session's failed commit passed silently, and the story went on over uncommitted work
  const { repo } = await replayHarness();
  const wt = path.join(path.dirname(repo), 'wt');
  git(repo, 'worktree', 'add', '-q', wt, 'feat/list-units');
  const hooks = path.dirname(write(path.dirname(repo), 'hooks/pre-commit', '#!/bin/sh\necho refused by the hook >&2\nexit 1\n'));
  fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755);
  git(repo, 'config', 'core.hooksPath', hooks);
  const session = replaySession({ prompt: 'Continue work list-units with the asf:pickup skill.', cwd: wt,
    env: envOf(repo), claudeBin: 'replay', permissionMode: 'bypassPermissions', model: null, effort: null, maxBudgetUsd: null,
    additionalDirectories: [], mcpServers: {}, abort: new AbortController(), stderr: () => {} });
  const drain = async () => {
    for await (const m of session) void m;
  };
  await expect(drain()).rejects.toThrow(/^git commit .* failed: refused by the hook$/);
});

test('a step\'s interleaved blocks come out in their order, one message per run of one agent', async () => {
  // the bug: every main-agent block came before every sub-agent one, so the reviewers' work showed after the result
  const cwd = tmpdir();
  const spec = { cwd, abort: new AbortController(), stderr: () => {} } as unknown as SessionSpec;
  const step: Step = { blocks: [{ main: { text: 'a' } }, { main: { text: 'b' } }, { sub: { text: 'c' } }, { main: { text: 'd' } }] };
  const got: Array<[unknown, string[]]> = [];
  for await (const m of scriptedMessages(step, 1, spec, path.join(cwd, 'plan.md'))) {
    if (m.type !== 'assistant') continue;
    got.push([m.parent_tool_use_id, ((m.message as { content: Array<{ text: string }> }).content).map((c) => c.text)]);
  }
  expect(got).toEqual([[null, ['a', 'b']], ['toolu_sub', ['c']], [null, ['d']]]);
});

test('list-units parks on its review question, resumes on the answer, and merges', async () => {
  const { repo, until, answer } = await replayHarness();
  await until(() => status(repo, 'list-units') === 'parked');
  expect((await card(repo, 'list-units'))?.column).toBe('needs');
  await answer('list-units', 'Q1', 1, 'record');
  await until(() => merged(repo, 'feat/list-units'));
  expect((await card(repo, 'list-units'))?.column).toBe('done'); // from the fake host's PR table, through gh
  expect(readKey(runs(repo), 'list-units').filter((e) => e.kind === 'outcome').map((e) => e.result))
    .toEqual(['parked', 'done']);
  expect(asf(repo, ['check']).stdout.trim()).toBe('ok');
  expect(spawnSync('node', ['--test'], { cwd: repo }).status).toBe(0); // main, after the merge
}, 200_000); // past the two untils' own timeouts (90 s each), so a stuck story says so

test('add-temperature-units: questions on the draft, approval, a cut, a failed gate, then merged', async () => {
  // the director's first start finds the key held by another run: the bug was that it never started it again, so
  // the key stalled at approved
  const h = await replayHarness({ heldOnce: 'add-temperature-units' });
  await h.until(() => status(h.repo, 'add-temperature-units') === 'draft');
  expect((await card(h.repo, 'add-temperature-units'))?.column).toBe('needs');
  await h.answer('add-temperature-units', 'Q1', 2, 'apply');
  await h.answer('add-temperature-units', 'Q2', 'Show three decimals, always', 'record'); // matches no option
  await h.until(() => merged(h.repo, 'feat/add-temperature-units'));
  const held = readKey(h.runs, 'add-temperature-units').filter((e) => e.kind === 'outcome' && e.result === 'refused')
    .map((e) => String(e.detail).replace(/\(see .*\)$/, '(see …)'));
  expect(held).toEqual(['another run is building it (see …)']); // the held start happened, once
  const ends = readKey(h.runs, 'add-temperature-units').filter((e) => e.kind === 'session_end').map((e) => e.end);
  expect(ends).toContain('cut');
  expect(gatesLogHadFailure(h.repo, 'add-temperature-units')).toBe(true);
  expect(planOnMain(h.repo, 'add-temperature-units')).toContain('- Q2: Show three decimals, always (built as option 1)');
  expect(fileOnMain(h.repo, 'src/temperature.js')).toContain(TEMP_Q1_OPTION_2_MARKER);
}, 200_000); // past the two untils' own timeouts

test('overturning the assumption after the PR is open reopens the key and finishes on the same PR', async () => {
  const h = await replayHarness({ holdMerge: true }); // the director leaves PRs open
  await h.answer('add-temperature-units', 'Q1', 1, 'record');
  await h.answer('add-temperature-units', 'Q2', 1, 'record');
  await h.until(() => status(h.repo, 'add-temperature-units') === 'done');
  const pr = openPrNumber(h, 'feat/add-temperature-units');
  expect(pr).toBe(2); // PR #1 is the merged feature's
  await h.answer('add-temperature-units', 'Q3', 'overturn', 'record');
  await h.until(() => status(h.repo, 'add-temperature-units') === 'done' && tasks(h.repo, 'add-temperature-units') === 5);
  expect(openPrNumber(h, 'feat/add-temperature-units')).toBe(pr);
}, 200_000); // past the two untils' own timeouts

test('the two keys merge cleanly in either order', async () => {
  const h = await replayHarness({ holdMerge: true });
  await h.answer('add-temperature-units', 'Q1', 1, 'record');
  await h.answer('add-temperature-units', 'Q2', 1, 'record');
  await h.until(() => status(h.repo, 'add-temperature-units') === 'done' && status(h.repo, 'list-units') === 'parked');
  await h.answer('list-units', 'Q1', 1, 'record');
  await h.until(() => status(h.repo, 'list-units') === 'done');
  for (const order of [['feat/list-units', 'feat/add-temperature-units'], ['feat/add-temperature-units', 'feat/list-units']]) {
    const clone = path.join(tmpdir(), 'c');
    git(path.dirname(clone), 'clone', '-q', h.repo, clone);
    git(clone, 'config', 'user.name', 'Test'); // the merge commits need a committer, whatever the global config
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'config', 'commit.gpgsign', 'false');
    for (const b of order) expect(spawnSync('git', ['merge', '--no-ff', '-m', 'm', `origin/${b}`], { cwd: clone }).status).toBe(0);
    expect(spawnSync('node', ['--test'], { cwd: clone }).status).toBe(0);
    expect(asf(clone, ['check']).stdout.trim()).toBe('ok');
  }
}, 200_000);

test('the fake host keeps every PR when several processes open them at once', async () => {
  const hostFile = path.join(tmpdir(), 'host.json');
  const host = pathToFileURL(path.join(REPO, 'scripts', 'replay', 'host.ts')).href;
  const opener = (i: number) => new Promise<number | null>((resolve) => {
    const script = `import { openPr } from ${JSON.stringify(host)};\n`
      + `for (let j = 0; j < 50; j++) openPr(${JSON.stringify(hostFile)}, 'b${i}-' + j, 't', 'h');\n`;
    spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' }).on('exit', resolve);
  });
  expect(await Promise.all([0, 1, 2, 3].map(opener))).toEqual([0, 0, 0, 0]);
  expect(readHost(hostFile).map((pr) => pr.number).sort((a, b) => a - b))
    .toEqual(Array.from({ length: 200 }, (_, n) => n + 1));
});
