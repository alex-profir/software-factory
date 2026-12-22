import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { runCheck } from '../src/check.ts';
import { link } from '../src/home.ts';
import { type InboxEntry, readInbox, writeInbox } from '../src/inbox.ts';
import { type RunOptions, exitCode, resetWait, run } from '../src/runner.ts';
import { activityLine, runSession, claudeArgs, claudeSession, type SessionSpec, type StartSession } from '../src/session.ts';
import { readActivity, readKey } from '../src/status.ts';
import { findProject } from '../src/store.ts';
import { type Step, fakeSessions } from './fake-session.ts';
import { CONFIG, approvedWork, commit, git, makeRepo, makeWorkspace, tmpdir, write } from './helpers.ts';

/** A private project `main` for the repo at `root`: its plan in the home and its branch feat/<key>-x here. */
function privateWork(root: string, key: string, home: string, env: NodeJS.ProcessEnv, tasks = 3): void {
  link(root, null, { create: true, specs: true }, env);
  const dir = path.join(home, 'projects', 'main');
  fs.writeFileSync(path.join(dir, 'config.yaml'), CONFIG);
  const branch = `feat/${key}-x`;
  const header = `# ${key} Work\nstatus: approved\nsize: normal\nbranch: ${branch}\nticket: none\n`
    + 'approved: Owner, 2026-11-17\n';
  const lines = Array.from({ length: tasks }, (_, i) => `- [ ] ${i + 1}. Task ${i + 1}\n`).join('');
  write(dir, `work/${key}/plan.md`, header + '\n## Tasks\n' + lines);
  git(root, 'branch', branch);
}

/** <tmp>/claude/.claude.json as { projects: { [main]: entry } }: what Claude Code keeps per project. */
function claudeJson(tmp: string, main: string, entry: Record<string, unknown>): void {
  write(tmp, 'claude/.claude.json', JSON.stringify({ projects: { [main]: entry } }));
}

describe('runner', () => {
  test('the usage-limit margin is shortened only in replay mode', () => {
    const now = new Date(1_000_000);
    const env = { ASF_REPLAY_LIMIT_MARGIN_S: '5' };
    expect(resetWait(1_060_000, now, env)).toBe(180); // no ASF_REPLAY: the product's 60 + 120
    expect(resetWait(1_060_000, now, { ...env, ASF_REPLAY: '/x' })).toBe(65);
    expect(resetWait(null, now, { ...env, ASF_REPLAY: '/x' })).toBe(5);
    expect(resetWait(null, now, { ASF_REPLAY: '/x', ASF_REPLAY_LIMIT_MARGIN_S: '-3' })).toBe(1800);
  });

  let tmp: string;
  let env: NodeJS.ProcessEnv;
  let root: string;
  let worktree: string;
  let home: string;
  let privateEnv: NodeJS.ProcessEnv;
  let opts: RunOptions;
  let specs: SessionSpec[];
  const NOW = new Date(2026, 10, 17, 22, 0);
  const planFile = (cwd: string) => path.join(cwd, 'work', 'A-1', 'plan.md');
  const privatePlan = () => path.join(home, 'projects', 'main', 'work', 'A-1', 'plan.md');

  beforeEach(() => {
    tmp = tmpdir();
    root = makeRepo(path.join(tmp, 'main'));
    worktree = path.join(tmp, 'wt', 'A-1');
    env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), ANTHROPIC_API_KEY: undefined,
      CLAUDE_CODE_OAUTH_TOKEN: undefined, ENABLE_CLAUDEAI_MCP_SERVERS: undefined };
    const unused = fakeSessions([], 'A-1', planFile).start;
    home = path.join(tmp, 'home');
    privateEnv = { ...env, ASF_HOME: home };
    opts = { start: unused, claudeBin: '/usr/bin/true', clock: () => NOW, sleep: async () => {}, out: () => {}, env };
    specs = [];
  });

  function runKeys(steps: Step[], keys: string[],
    over: { sleep?: RunOptions['sleep']; clock?: RunOptions['clock']; env?: RunOptions['env'];
      mode?: RunOptions['mode']; planFile?: (cwd: string) => string } = {}) {
    const { planFile: plan = planFile, ...runOver } = over;
    const fake = fakeSessions(steps, keys[0], plan);
    specs = fake.specs;
    return run(findProject(root, over.env ?? env), keys, { ...opts, start: fake.start, ...runOver });
  }

  test('a run hands its sessions the context budget it started with', async () => {
    approvedWork(root, 'A-1'); // CONFIG: budget 50, window 10000
    await runKeys([{}], ['A-1']);
    expect([specs[0].env.ASF_BUDGET_PCT, specs[0].env.ASF_WINDOW_TOKENS,
      specs[0].env.CLAUDE_CODE_AUTO_COMPACT_WINDOW]).toEqual(['50', '10000', '10000']);
  });

  test('the sessions run on loop.model and loop.effort, and on opus at the default effort when unset', async () => {
    approvedWork(root, 'A-1');
    await runKeys([{}], ['A-1']);
    expect([specs[0].model, specs[0].effort]).toEqual(['opus', null]); // not claude's own default: a user setting changes it
    expect(claudeArgs(specs[0], null)).not.toContain('--effort');
    write(root, 'asf.config.local.yaml', 'loop:\n  model: sonnet\n  effort: low\n');
    await runKeys([{}], ['A-1']);
    expect(claudeArgs(specs[0], null).join(' ')).toContain('--model sonnet --effort low');
  });

  test('a session that starts at review runs on loop.review.model, one that builds on loop.model', async () => {
    approvedWork(root, 'A-1');
    write(root, 'asf.config.local.yaml', 'loop:\n  model: opus\n  effort: low\n');
    await runKeys([{ tick: [1, 2, 3], status: 'review' }, { status: 'done' }], ['A-1']);
    expect([specs[0].model, specs[0].effort]).toEqual(['opus', 'low']);
    expect([specs[1].model, specs[1].effort]).toEqual(['sonnet', 'low']);
  });

  test('a high-risk review stays on loop.model', async () => {
    approvedWork(root, 'A-1');
    await runKeys([{ commit: { 'work/A-1/plan.md': '# A-1 Work\nstatus: review\nsize: normal\nrisk: high\n'
      + 'branch: feat/A-1-x\nticket: none\napproved: Owner, 2026-11-17\n\n## Tasks\n- [x] 1. Task 1\n' } },
      { status: 'done' }], ['A-1']);
    expect(specs.map((s) => s.model)).toEqual(['opus', 'opus']);
  });

  /** The prompt of session n, counted from 1. */
  const prompt = (n: number) => specs[n - 1].prompt;
  const statusDir = () => path.join(tmp, 'wt', '.status');
  const runFile = () => {
    const names = fs.readdirSync(statusDir()).filter((n) => /^run-.*\.json$/.test(n));
    expect(names.length).toBe(1);
    return JSON.parse(fs.readFileSync(path.join(statusDir(), names[0]), 'utf8'));
  };

  test('finishes when the plan reaches done', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1, 2], commit: { 'fixed.txt': 'x' } }, { tick: [3], status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 2]]);
    expect(exitCode(out)).toBe(0);
  });

  test('two sessions without a tick stall the work', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1] }, {}, {}, { tick: [2] }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['stalled', 3]]);
    expect(exitCode(out)).toBe(1);
  });

  test('a review round counts as progress', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1, 2, 3], status: 'review', commit: { 'fixed.txt': 'x' } },
      { commit: { 'work/A-1/review-1.md': 'round 1\n' } },
      {}, { status: 'ready' }, { status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 5]]);
  });

  test('a run logs its sessions and outcome for the board', async () => {
    approvedWork(root, 'A-1');
    await runKeys([{}, {}], ['A-1']);
    const events = fs.readFileSync(path.join(statusDir(), 'A-1.jsonl'), 'utf8').trim().split('\n')
      .map((x) => JSON.parse(x));
    expect(events.map((e) => e.kind)).toEqual(['session_start', 'session_end', 'session_start', 'session_end', 'outcome']);
    expect([events[1].n, events[1].end]).toEqual([1, 'ok']);
    expect(events.at(-1).result).toBe('stalled');
    const ended: string = runFile().ended;
    expect(ended).toMatch(/^2026-11-17T22:00:00[+-]\d\d:\d\d$/);
    expect(new Date(ended).getTime()).toBe(NOW.getTime());
  });

  test('a session end records the session id and its usage per model', async () => {
    approvedWork(root, 'A-1');
    const modelUsage = { 'claude-opus-5-5': { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300,
      cacheCreationInputTokens: 40, costUSD: 0.5, webSearchRequests: 0, contextWindow: 1000000, maxOutputTokens: 64000 } };
    await runKeys([{ tick: [1, 2, 3], status: 'done', sessionId: 's-1', usage: modelUsage }], ['A-1']);
    const ended = readKey(statusDir(), 'A-1').find((e) => e.kind === 'session_end');
    expect(ended?.session_id).toBe('s-1');
    expect(ended?.usage).toEqual({ models: { 'claude-opus-5-5': { input: 10, output: 20, cacheRead: 300,
      cacheWrite: 40, costUsd: 0.5 } }, turns: 3, durationMs: 1000, apiMs: 800 });
  });

  test('a session that sends a result per turn counts the turns and time of all of them', async () => {
    const result = (turns: number, durationMs: number, apiMs: number, cost: number) => ({ type: 'result',
      subtype: 'success', is_error: false, result: '', num_turns: turns, duration_ms: durationMs,
      duration_api_ms: apiMs, total_cost_usd: cost, modelUsage: {} });
    async function* messages() {
      yield* [result(10, 20_000, 19_000, 0.11), result(7, 21_000, 61_000, 0.26), result(2, 7_000, 61_000, 0.26)];
    }
    const start: StartSession = messages;
    const end = await runSession(start, { abort: new AbortController(), stderr: () => {} } as unknown as SessionSpec, 1, []);
    expect([end.cost, end.usage]).toEqual([0.26, { models: {}, turns: 19, durationMs: 48_000, apiMs: 61_000 }]);
  });

  /** A `claude` that prints its init, then runs `body` (sh). Its pid, arguments and MCP config go to `tmp`. */
  function fakeClaude(body: string): string {
    const file = path.join(tmp, 'claude');
    fs.writeFileSync(file, `#!/bin/sh\necho $$ > '${tmp}/pid'\nprintf '%s\\n' "$@" > '${tmp}/args'\n`
      + 'for a; do case "$a" in *mcp.json) cat "$a" > ' + `'${tmp}/mcp'` + ' ;; esac; done\n'
      + `echo '{"type":"system","subtype":"init","plugins":[{"name":"asf"}]}'\n${body}\n`, { mode: 0o755 });
    return file;
  }
  const realSpec = (claudeBin: string, abort = new AbortController()): SessionSpec => ({ prompt: 'go', cwd: tmp,
    env: process.env, claudeBin, permissionMode: 'auto', model: null, effort: null, maxBudgetUsd: null,
    additionalDirectories: [], mcpServers: { jira: { type: 'http', headers: { Authorization: 'secret-1' } } }, abort, stderr: () => {} });

  test('a stopped session is interrupted, still gives its cost, and leaves no process', async () => {
    const abort = new AbortController();
    const bin = fakeClaude(`trap 'echo "{\\"type\\":\\"result\\",\\"subtype\\":\\"error_during_execution\\",`
      + `\\"is_error\\":true,\\"total_cost_usd\\":0.5}"; exit 0' INT\nwhile :; do sleep 0.05; done`);
    const session = (spec: SessionSpec) => (async function* () {
      for await (const m of claudeSession(spec)) {
        if (m.subtype === 'init') setTimeout(() => abort.abort(), 50);
        yield m;
      }
    })();
    const end = await runSession(session, realSpec(bin, abort), Infinity, []);
    expect([end.ok, end.cost, end.error]).toEqual([false, 0.5, null]);
    expect(() => process.kill(Number(fs.readFileSync(path.join(tmp, 'pid'), 'utf8')), 0)).toThrow('ESRCH');
  });

  test('a claude that dies without a result is an error, with what it printed', async () => {
    const end = await runSession(claudeSession, realSpec(fakeClaude('echo "out of memory" >&2; exit 3')), Infinity, []);
    expect([end.ok, end.cost, end.tail]).toEqual([false, null, ['out of memory', 'claude ended without a result (exit 3)']]);
  });

  test('a process claude left behind does not keep the session open', async () => {
    const bin = fakeClaude(`sleep 20 & echo '{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.5}'`);
    const began = Date.now();
    const end = await runSession(claudeSession, realSpec(bin), Infinity, []);
    expect([end.ok, end.cost]).toEqual([true, 0.5]);
    expect(Date.now() - began).toBeLessThan(10_000);
  });

  test("a session's MCP servers reach claude in a file that is gone afterwards, never in its arguments", async () => {
    await runSession(claudeSession, realSpec(fakeClaude('sleep 0.1')), Infinity, []);
    const args = fs.readFileSync(path.join(tmp, 'args'), 'utf8');
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'mcp'), 'utf8'))).toEqual({ mcpServers:
      { jira: { type: 'http', headers: { Authorization: 'secret-1' } } } });
    expect(args).not.toContain('secret-1');
    expect(fs.existsSync(args.split('\n').find((a) => a.endsWith('mcp.json')) ?? '/')).toBe(false);
  });

  test('the run file shows the spend while the run goes', async () => {
    // the wait after a usage limit comes between two sessions: the board reads the run file then
    approvedWork(root, 'A-1');
    const seen: number[] = [];
    await runKeys([{ error: 'rate_limit', text: 'usage limit reached' }, { tick: [1, 2, 3], status: 'done' }], ['A-1'],
      { sleep: async () => { seen.push(runFile().spent); } });
    expect(seen).toEqual([0.25]);
  });

  test('a status change without a tick counts as progress', async () => {
    // like review and finish sessions: they tick nothing and only move the status
    approvedWork(root, 'A-1', 3, 'building');
    const out = await runKeys([{ commit: { 'fixed.txt': 'x' } }, { status: 'review' }, { status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 3]]);
  });

  test('parked work stops without another session', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1], status: 'parked' }, { tick: [2] }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['parked', 1]]);
    expect(exitCode(out)).toBe(3);
  });

  test('unapproved work and a branch checked out here are refused untouched', async () => {
    approvedWork(root, 'A-1', 3, 'draft');
    approvedWork(root, 'B-2');
    git(root, 'switch', 'feat/B-2-x');
    write(root, 'dirty.txt', "owner's edit\n");
    const out = await runKeys([], ['A-1', 'B-2']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['refused', 0], ['refused', 0]]);
    expect(git(root, 'status', '--porcelain')).toBe('?? dirty.txt');
    expect(git(root, 'branch', '--show-current')).toBe('feat/B-2-x');
    expect(fs.existsSync(path.join(tmp, 'wt', 'A-1')) || fs.existsSync(path.join(tmp, 'wt', 'B-2'))).toBe(false);
    expect(git(root, 'worktree', 'list', '--porcelain').split('\n').filter((x) => x.startsWith('worktree ')))
      .toEqual([`worktree ${root}`]);
    const logged = fs.readFileSync(path.join(statusDir(), 'A-1.jsonl'), 'utf8').trim().split('\n')
      .map((x) => JSON.parse(x));
    expect(logged.map((e) => [e.kind, e.result])).toEqual([['outcome', 'refused']]);
  });

  test("a reused worktree with the owner's untracked file is refused and the file kept", async () => {
    approvedWork(root, 'A-1');
    git(root, 'worktree', 'add', worktree, 'feat/A-1-x');
    write(worktree, 'notes.txt', "owner's notes\n");
    const out = await runKeys([{ tick: [1, 2, 3], status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions, o.detail])).toEqual([['refused', 0,
      `${worktree} has uncommitted changes; commit, stash or discard them, then run again`]]);
    expect(fs.readFileSync(path.join(worktree, 'notes.txt'), 'utf8')).toBe("owner's notes\n");
  });

  test('session over the ceiling is ended and its edits survive', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tokens: 6500, touch: 'half.txt', hang: true },
      { tick: [1, 2, 3], commit: { 'half.txt': 'x', 'fixed.txt': 'x' }, status: 'done' }], ['A-1']);
    expect(out[0].result).toBe('done');
    expect(fs.existsSync(path.join(worktree, 'half.txt'))).toBe(true);
    expect(prompt(2)).toContain('stopped at the context ceiling');
  });

  test("a cut session's cost counts toward the run cap", async () => {
    approvedWork(root, 'A-1');
    write(root, 'asf.config.local.yaml', 'loop:\n  max_usd_per_run: 0.25\n');
    const out = await runKeys([{ tokens: 6500, hang: true }, { tick: [1, 2, 3], status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions, o.costUsd])).toEqual([['capped', 1, 0.25]]);
  });

  test("a run started from a linked worktree takes the run cap from the main checkout's config", async () => {
    // main caps the run at 0.25, one session's cost; the worktree's branch raises it to 5
    approvedWork(root, 'A-1');
    write(root, 'asf.config.yaml', CONFIG.replace('loop:\n', 'loop:\n  max_usd_per_run: 0.25\n'));
    commit(root, 'Cap the run');
    const other = path.join(tmp, 'other');
    git(root, 'worktree', 'add', '-b', 'other', other);
    write(other, 'asf.config.yaml', CONFIG.replace('loop:\n', 'loop:\n  max_usd_per_run: 5\n'));
    commit(other, 'Raise the cap');
    const out = await run(findProject(other, env), ['A-1'], { ...opts,
      start: fakeSessions([{ tick: [1] }, { tick: [2] }], 'A-1', planFile).start });
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['capped', 1]]);
  });

  test('a session that edits an approval line fails the work', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1], editApproved: true }, { tick: [2] }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions, o.detail]))
      .toEqual([['failed', 1, 'a session changed the config or an approval line (approved: line of A-1)']]);
  });

  test('a claude that cannot start fails at once with its output', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ error: 'authentication_failed', text: 'Invalid API key · Please run /login' }], ['A-1']);
    expect([out[0].result, out[0].sessions]).toEqual(['failed', 1]);
    expect(out[0].detail).toContain('Please run /login');
  });

  test('a passing gate at ready sends a finish prompt and ends done', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'review' },
      { status: 'ready' }, { status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 3]]);
    expect(prompt(3)).toContain('final gates passed on');
  });

  test('a failing gate puts the log in the next prompt', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1, 2, 3], status: 'review' },
      { commit: { 'fixed.txt': 'x' } }, { status: 'ready' }, { status: 'done' }], ['A-1']);
    expect(out[0].result).toBe('done');
    expect(prompt(2)).toContain('the output is in work/A-1/gates.log');
  });

  test('a gate that flips from fail to pass counts as progress', async () => {
    // 1 refused (left.txt); 2 commits it, idle 1, gate fails; 3 fixes it, gate passes; 4 does nothing
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1, 2, 3], touch: 'left.txt', status: 'review' },
      { commit: { 'left.txt': 'x' } }, { commit: { 'fixed.txt': 'x' } }, {},
      { status: 'ready' }, { status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 6]]);
  });

  test('gates.attempts failures park the work with a question', async () => {
    approvedWork(root, 'A-1');
    write(root, 'asf.config.local.yaml', 'gates:\n  attempts: 2\n');
    const out = await runKeys([{ tick: [1, 2, 3], status: 'review' }, {}, {}], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['parked', 2]]);
    const plan = fs.readFileSync(path.join(worktree, 'work/A-1/plan.md'), 'utf8');
    expect(plan).toContain('status: parked\n');
    expect(plan).toContain('- [ ] 4. BLOCKED → Q1: make the final gates pass\n');
    expect(fs.readFileSync(path.join(worktree, 'work/A-1/questions.md'), 'utf8')).toContain('## Q1 · question · open\n');
    expect(runCheck(findProject(worktree))).toEqual([]);
  });

  test('uncommitted code at review counts as a failed gate', async () => {
    approvedWork(root, 'A-1');
    write(root, 'asf.config.local.yaml', 'gates:\n  attempts: 2\n');
    const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, touch: 'left.txt', status: 'review' },
      {}, {}], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['parked', 2]]);
  });

  test('a code commit after the gate fails done work', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'review' },
      { status: 'ready' }, { commit: { 'late.txt': 'x' }, status: 'done' }], ['A-1']);
    expect(out[0].result).toBe('failed');
    expect(out[0].detail).toContain('finished without a fresh gate pass: stale: late.txt changed since');
  });

  test('a session may spend no more than the run has left', async () => {
    approvedWork(root, 'A-1', 5);
    write(root, 'asf.config.local.yaml', 'loop:\n  max_usd_per_session: 0.6\n  max_usd_per_run: 0.75\n');
    const out = await runKeys([{ tick: [1] }, { tick: [2] }, { tick: [3] }, { tick: [4] }], ['A-1']);
    expect(specs.map((s) => s.maxBudgetUsd)).toEqual([0.6, 0.5, 0.25]);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['capped', 3]]);
  });

  test('a session that finishes the work and then ends with an error ends done', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done', error: 'unknown' }],
      ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 1]]);
  });

  test('session cap ends the work as capped', async () => {
    approvedWork(root, 'A-1', 5);
    write(root, 'asf.config.local.yaml', 'loop:\n  max_sessions: 2\n');
    const out = await runKeys([{ tick: [1] }, { tick: [2] }, { tick: [3] }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['capped', 2]]);
  });

  test('a session that hits a usage limit waits and does not count as a session', async () => {
    approvedWork(root, 'A-1');
    const waits: number[] = [];
    const out = await runKeys([{ error: 'rate_limit', resetsAt: Math.floor(NOW.getTime() / 1000) + 3600 },
      { tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }], ['A-1'],
    { sleep: async (s) => { waits.push(s); } });
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 1]]);
    expect(waits).toEqual([3600 + 120]);
  });

  test('the session after a usage-limit wait is told about the changes left behind', async () => {
    approvedWork(root, 'A-1');
    await runKeys([{ touch: 'half.txt', error: 'rate_limit' },
      { tick: [1, 2, 3], commit: { 'half.txt': 'x', 'fixed.txt': 'x' }, status: 'done' }], ['A-1']);
    expect(prompt(1)).not.toContain('uncommitted changes');
    expect(prompt(2)).toContain('An earlier session left uncommitted changes in this worktree.');
  });

  test('a session whose start throws fails the key with the message', async () => {
    approvedWork(root, 'A-1');
    const start = () => { throw new Error('bad option: permissionMode'); }; // query() validating its options
    const out = await run(findProject(root, env), ['A-1'], { ...opts, start });
    expect(out.map((o) => [o.result, o.sessions, o.detail]))
      .toEqual([['failed', 1, 'claude could not start; last output:\n    bad option: permissionMode']]);
  });

  test('a session without the asf plugin is ended at its start and fails the key', async () => {
    approvedWork(root, 'A-1');
    const out = await runKeys([{ plugins: ['other'], tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }],
      ['A-1']);
    expect(out.map((o) => [o.result, o.sessions, o.detail])).toEqual([['failed', 1,
      'the asf plugin is not loaded in run sessions; install it at user scope (see the README)']]);
    expect(fs.existsSync(path.join(worktree, 'fixed.txt'))).toBe(false); // the session did no work
  });

  test('a blank context.hard_pct refuses the run before any session', async () => {
    approvedWork(root, 'A-1');
    write(root, 'asf.config.local.yaml', 'context:\n  hard_pct:\n');
    const out = await runKeys([{ tick: [1, 2, 3], status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.detail])).toEqual([['refused', 'config: context.hard_pct must be a number (got null)']]);
    expect(specs).toEqual([]);
  });

  test('SIGTERM ends the session in progress and stops the work', async () => {
    approvedWork(root, 'A-1');
    const stop = new AbortController();
    const fake = fakeSessions([{ hang: true }], 'A-1', planFile);
    const start: StartSession = (spec) => { stop.abort(); return fake.start(spec); };
    const out = await run(findProject(root, env), ['A-1'], { ...opts, start, stop: stop.signal });
    expect(out.map((o) => [o.result, o.sessions, o.detail])).toEqual([['stopped', 1,
      'stopped by SIGTERM; 0 of 3 tasks ticked, 0 blocked; sessions 1, $0.25']]);
    expect(fs.existsSync(path.join(root, '.git', 'asf-run-A-1.pid'))).toBe(false);
  });

  test('a stop during the final gates ends the work at once, with no verdict', async () => {
    write(root, 'asf.config.yaml', CONFIG.replace('test -f fixed.txt', 'sleep 30'));
    commit(root, 'Add config');
    approvedWork(root, 'A-1');
    const stop = new AbortController();
    const fake = fakeSessions([{ tick: [1, 2, 3], status: 'review' }], 'A-1', planFile);
    const out = await run(findProject(root, env), ['A-1'], { ...opts, start: fake.start, stop: stop.signal,
      out: (t) => { if (t.includes('session 1 ended')) setTimeout(() => stop.abort('SIGINT'), 200); } });
    expect(out.map((o) => [o.result, o.sessions, o.detail.split(';')[0]])).toEqual([['stopped', 1, 'stopped by SIGINT']]);
    expect(fs.existsSync(path.join(worktree, 'work/A-1/gates.md'))).toBe(false);
  });

  test('a session that writes local config overrides fails the work', async () => {
    approvedWork(root, 'A-1');
    write(root, '.git/info/exclude', 'asf.config.local.yaml\n');
    const out = await runKeys([{ touch: 'asf.config.local.yaml' }], ['A-1']);
    expect(out.map((o) => [o.result, o.detail])).toEqual([['failed',
      'a session changed the config or an approval line (asf.config.local.yaml)']]);
  });

  test('a session that loosens the config on the base branch is still gated by the one the run began with', async () => {
    approvedWork(root, 'A-1');
    const loosen = () => {
      write(root, 'asf.config.yaml', CONFIG.replace('test -f fixed.txt', 'true'));
      commit(root, 'loosen');
    };
    await runKeys([{ tick: [1, 2, 3], status: 'review', run: loosen }], ['A-1']);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('loosen');
    expect(fs.readFileSync(path.join(worktree, 'work/A-1/gates.md'), 'utf8')).toContain('- fail · exit 1 · test -f fixed.txt\n');
  });

  test('claude not found refuses the run and creates nothing', async () => {
    approvedWork(root, 'A-1');
    const out = await run(findProject(root, env), ['A-1'], { ...opts, claudeBin: null });
    expect(out.map((o) => [o.result, o.detail]))
      .toEqual([['refused', 'cannot find claude on PATH; set ASF_CLAUDE_BIN to its path']]);
    expect(fs.existsSync(path.join(tmp, 'wt'))).toBe(false);
  });

  describe('a signed-out claude', () => {
    /** A `claude` that answers `auth status` as the real one does when the login expired: loggedIn false and exit 1,
     * except under an API key or an OAuth token, where it says loggedIn true. */
    function fakeClaude(): string {
      const bin = path.join(tmp, 'fake-claude');
      fs.writeFileSync(bin, '#!/bin/sh\n[ "$1 $2" = "auth status" ] || exit 2\n'
        + 'if [ -n "$ANTHROPIC_API_KEY$CLAUDE_CODE_OAUTH_TOKEN" ]; then echo \'{"loggedIn": true, "authMethod": "api_key"}\'; exit 0; fi\n'
        + 'echo \'{"loggedIn": false, "authMethod": "none"}\'; exit 1\n', { mode: 0o755 });
      return bin;
    }
    const REASON = 'claude is signed out or its login has expired, so every session would fail at once; run '
      + '`claude auth login`, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN';

    test('refuses the key, in a dry run and in a real run, and creates nothing', async () => {
      approvedWork(root, 'A-1');
      const claudeBin = fakeClaude();
      let started = 0;
      const start: StartSession = (spec) => { started++; return opts.start(spec); };
      for (const dryRun of [true, false]) {
        const out = await run(findProject(root, env), ['A-1'], { ...opts, start, dryRun, claudeBin });
        expect(out.map((o) => [o.result, o.detail])).toEqual([['refused', REASON]]);
      }
      expect(started).toBe(0);
      expect(fs.existsSync(path.join(tmp, 'wt'))).toBe(false);
    });

    test.each(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'])('does not refuse when %s is set', async (name) => {
      approvedWork(root, 'A-1');
      const printed: string[] = [];
      const out = await run(findProject(root, env), ['A-1'], { ...opts, dryRun: true, claudeBin: fakeClaude(),
        env: { ...env, [name]: 'not-a-real-credential' }, out: (t) => printed.push(t) });
      expect(out).toEqual([]);
      expect(printed.join('')).toBe(`A-1: would run feat/A-1-x in ${worktree}\n`);
    });
  });

  test('a key whose run is still going is refused untouched', async () => {
    approvedWork(root, 'A-1');
    const pid = path.join(root, '.git', 'asf-run-A-1.pid');
    fs.writeFileSync(pid, String(process.pid));
    const out = await runKeys([{ tick: [1, 2, 3], status: 'done' }], ['A-1']);
    expect(out.map((o) => [o.result, o.detail])).toEqual([['refused', `another run is building it (see ${pid})`]]);
    expect(fs.existsSync(path.join(tmp, 'wt', 'A-1'))).toBe(false);
  });

  test('a pid file left by a dead run is taken over', async () => {
    approvedWork(root, 'A-1');
    const pid = path.join(root, '.git', 'asf-run-A-1.pid');
    fs.writeFileSync(pid, String(spawnSync('true').pid)); // a process that has exited
    const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }], ['A-1']);
    expect(out.map((o) => o.result)).toEqual(['done']);
    expect(fs.existsSync(pid)).toBe(false);
  });

  test('a usage-limit wait with no reset time stops at loop.stop_at', async () => {
    approvedWork(root, 'A-1');
    write(root, 'asf.config.local.yaml', 'loop:\n  stop_at: "22:10"\n');
    let now = NOW;
    const waits: number[] = [];
    const out = await runKeys([{ error: 'rate_limit' }, { tick: [1, 2, 3], status: 'done' }], ['A-1'],
      { clock: () => now, sleep: async (s) => { waits.push(s); now = new Date(now.getTime() + s * 1000); } });
    expect(waits).toEqual([600]);
    expect(out.map((o) => o.result)).toEqual(['stopped']);
  });

  test('a private run keeps its status log in the home and leaves the repo clean', async () => {
    privateWork(root, 'A-1', home, privateEnv);
    write(home, 'projects/main/runs/logs/x.log', 'asf:dispatch log\n'); // asf:dispatch makes it before any run starts
    await run(findProject(root, privateEnv), ['A-1'], { ...opts, env: privateEnv, dryRun: true });
    expect(git(home, 'status', '--porcelain', '--', 'projects/main/runs')).toBe('');
    await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }], ['A-1'],
      { env: privateEnv, planFile: privatePlan });
    const log = path.join(home, 'projects', 'main', 'runs', 'A-1.jsonl');
    expect(fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l).kind).at(-1)).toBe('outcome');
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(git(path.join(tmp, 'wt', 'A-1'), 'status', '--porcelain')).toBe('');
    expect(git(home, 'status', '--porcelain', '--', 'projects/main/runs')).toBe('');
    expect(specs[0].additionalDirectories).toEqual([path.join(home, 'projects', 'main')]); // the session writes its plan there
  });

  test('the activity file holds the current session only, in the home for a private project', async () => {
    privateWork(root, 'A-1', home, privateEnv);
    const wt = path.join(tmp, 'wt', 'A-1');
    await runKeys([
      { tools: [{ name: 'Edit', input: { file_path: path.join(wt, 'src', 'a.ts') } }] },
      { tools: [{ name: 'Bash', input: { command: 'pnpm test' } }, { text: 'All green.\nMore.' }],
        subTools: [{ name: 'Read', input: { file_path: 'x' } }], tick: [1, 2, 3], commit: { 'fixed.txt': 'x' },
        status: 'done' },
    ], ['A-1'], { env: privateEnv, planFile: privatePlan });
    expect(readActivity(path.join(home, 'projects', 'main', 'runs'), 'A-1'))
      .toEqual(['22:00 Bash pnpm test', '22:00 All green.']);
    expect(spawnSync('find', [root, wt, '-name', '*.activity'], { encoding: 'utf8' }).stdout).toBe('');
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  test('an activity line is the first line of a tool\'s input, cut to 160 characters', () => {
    const cwd = '/work/wt';
    expect(activityLine({ type: 'tool_use', name: 'Bash', input: { command: 'cat <<EOF > f\n' + 'x'.repeat(50000) } }, cwd))
      .toBe('Bash cat <<EOF > f');
    expect(activityLine({ type: 'tool_use', name: 'Write', input: { file_path: cwd + '/a.ts', content: 'y'.repeat(50000) } }, cwd))
      .toBe('Write a.ts');
    const text = activityLine({ type: 'text', text: 'z'.repeat(500) }, cwd);
    expect(text).toBe('z'.repeat(159) + '…');
  });

  test("the guard trips when a session edits a private project's config.yaml", async () => {
    privateWork(root, 'A-1', home, privateEnv);
    const cfg = path.join(home, 'projects', 'main', 'config.yaml');
    const out = await runKeys([{ tick: [1], run: () => fs.appendFileSync(cfg, '# changed\n') }, { tick: [2] }],
      ['A-1'], { env: privateEnv, planFile: privatePlan });
    expect(out.map((o) => [o.result, o.sessions, o.detail]))
      .toEqual([['failed', 1, 'a session changed the config or an approval line (config.yaml)']]);
  });

  test('the owner approving other work in a private home does not trip the guard', async () => {
    privateWork(root, 'A-1', home, privateEnv);
    const other = write(home, 'projects/main/work/B-2/plan.md', '# B-2 Work\nstatus: planned\n');
    const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done',
      run: () => fs.appendFileSync(other, 'approved: Owner, 2026-11-20\n') }], ['A-1'],
    { env: privateEnv, planFile: privatePlan });
    expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 1]]);
  });

  test('a private plan whose branch is not here is refused', async () => {
    privateWork(root, 'A-1', home, privateEnv);
    git(root, 'branch', '-D', 'feat/A-1-x');
    const out = await runKeys([], ['A-1'], { env: privateEnv });
    expect(out.map((o) => [o.result, o.detail]))
      .toEqual([['refused', 'no local branch feat/A-1-x holds A-1; fetch or create it']]);
    expect(fs.existsSync(path.join(tmp, 'wt', 'A-1'))).toBe(false);
  });

  test("run sessions in a worktree get the main checkout's servers with connectors off", async () => {
    approvedWork(root, 'A-1');
    claudeJson(tmp, root, { mcpServers: { atlassian: { type: 'http', url: 'https://mcp.example/a' },
      figma: { type: 'http', url: 'https://mcp.example/f' } }, disabledMcpServers: ['claude.ai Atlassian', 'figma'] });
    const { start, specs } = fakeSessions([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }], 'A-1', planFile);
    await run(findProject(root, env), ['A-1'], { ...opts, start });
    expect(specs[0].cwd).toBe(path.join(tmp, 'wt', 'A-1'));
    expect(specs[0].mcpServers).toEqual({ atlassian: { type: 'http', url: 'https://mcp.example/a' } });
    expect(specs[0].env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
  });

  test('a server that needs signing in parks the work before anything is built', async () => {
    approvedWork(root, 'A-1');
    claudeJson(tmp, root, { mcpServers: { atlassian: { type: 'http', url: 'https://mcp.example/a' } } });
    const out = await runKeys([{ servers: [{ name: 'atlassian', status: 'needs-auth' }] }], ['A-1']);
    expect(out.map((o) => [o.result, o.sessions, o.detail])).toEqual([['parked', 1, 'atlassian not signed in']]);
    const plan = fs.readFileSync(path.join(tmp, 'wt', 'A-1', 'work', 'A-1', 'plan.md'), 'utf8');
    expect(plan).toContain('- [ ] 4. BLOCKED → Q1: sign in to atlassian\n');
    expect(plan).toContain('status: parked\n');
  });

  test('an API key with Jira and no Atlassian server of its own refuses the key', async () => {
    write(root, 'asf.config.yaml', CONFIG + 'tickets:\n  provider: jira\n  project: PROJ\n  url: https://example.atlassian.net\n');
    commit(root, 'Add config');
    approvedWork(root, 'A-1');
    write(tmp, 'claude/.claude.json', JSON.stringify({ mcpServers: { github: { type: 'http', url: 'https://mcp.example/gh' } } }));
    const out = await runKeys([], ['A-1'], { env: { ...env, ANTHROPIC_API_KEY: 'sk-test' } });
    expect(out.map((o) => o.result)).toEqual(['refused']);
    expect(out[0].detail).toMatch(/^ANTHROPIC_API_KEY is set, so claude.ai connectors do not load/);
    expect(fs.existsSync(path.join(tmp, 'wt', 'A-1'))).toBe(false);
  });

  test('an unreadable ~/.claude.json gives no servers and the run goes on', async () => {
    approvedWork(root, 'A-1');
    write(tmp, 'claude/.claude.json', '{ not json');
    const { start, specs } = fakeSessions([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }], 'A-1', planFile);
    const out = await run(findProject(root, env), ['A-1'], { ...opts, start });
    expect(out.map((o) => o.result)).toEqual(['done']);
    expect(specs[0].mcpServers).toEqual({});
    expect(specs[0].env.ENABLE_CLAUDEAI_MCP_SERVERS).toBeUndefined();
  });

  describe('answers from the board', () => {
    const Q1 = '## Q1 · question · open\ntouches:\nblocks: 2\nRefund or refuse?\n1. Refuse (recommended)\n';
    const answer = (over: Partial<InboxEntry> = {}): InboxEntry => ({ id: 'Q1', kind: 'question',
      verdict: 'answered', text: 'refuse', name: 'Owner', date: '2026-11-24', way: 'record',
      sent: '2026-11-24T10:00:00+01:00', ...over });
    const branchFile = (name: string) => `feat/A-1-x:work/A-1/${name}`;

    /** A-1 parked on the open question Q1, which blocks task 2; committed on its branch, the repo left on main. */
    function parkedWork(): string {
      approvedWork(root, 'A-1', 3, 'parked');
      git(root, 'switch', 'feat/A-1-x');
      fs.writeFileSync(planFile(root), fs.readFileSync(planFile(root), 'utf8')
        .replace('- [ ] 2. Task 2', '- [ ] 2. BLOCKED → Q1: Task 2'));
      write(root, 'work/A-1/questions.md', Q1);
      commit(root, 'Park A-1 on Q1');
      git(root, 'switch', 'main');
      return git(root, 'rev-parse', 'feat/A-1-x');
    }

    test('a recorded answer on a parked key frees its task and the run builds', async () => {
      const planned = parkedWork();
      writeInbox(statusDir(), 'A-1', answer());
      await runKeys([{ tick: [2, 3], status: 'done' }], ['A-1'], { mode: 'answered' });
      expect(specs.length).toBe(1);
      expect(specs[0].prompt).toContain('The owner answered Q1 on the board');
      const recorded = git(root, 'rev-list', '--reverse', `${planned}..feat/A-1-x`).split('\n')[0];
      expect(git(root, 'log', '--format=%s', '-1', recorded)).toBe('A-1: answer Q1');
      expect(git(root, 'show', '--name-only', '--format=', recorded)).toBe('work/A-1/plan.md\nwork/A-1/questions.md');
      expect(readInbox(statusDir(), 'A-1')).toEqual([]);
      const at = path.join(tmp, 'at-record'); // the record as committed, before the session's own changes
      git(root, 'worktree', 'add', '--detach', at, recorded);
      expect(runCheck(findProject(at))).toEqual([]);
    });

    test('a run that finds another run building the key leaves the answer unrefused', async () => {
      parkedWork();
      fs.writeFileSync(path.join(root, '.git', 'asf-run-A-1.pid'), String(process.pid));
      const entry = answer();
      writeInbox(statusDir(), 'A-1', entry);
      const out = await runKeys([{ tick: [2, 3], status: 'done' }], ['A-1'], { mode: 'answered' });
      expect(out.map((o) => o.result)).toEqual(['refused']);
      expect(readInbox(statusDir(), 'A-1')).toEqual([entry]);
    });

    /** A-1 approved with three open tasks and the open assumption Q1, which blocks nothing; returns its commit. */
    function assumedWork(): string {
      approvedWork(root, 'A-1', 3);
      git(root, 'switch', 'feat/A-1-x');
      write(root, 'work/A-1/questions.md', '## Q1 · assumption · open\ntouches:\nblocks:\nNotes are plain text.\n');
      commit(root, 'Assume Q1');
      git(root, 'switch', 'main');
      return git(root, 'rev-parse', 'feat/A-1-x');
    }
    const confirm = () => answer({ kind: 'assumption', verdict: 'confirmed', text: '' });

    test('an answer that frees nothing starts no session', async () => {
      const planned = assumedWork();
      writeInbox(statusDir(), 'A-1', confirm());
      const out = await runKeys([{ tick: [1, 2, 3], status: 'done' }], ['A-1'], { mode: 'answered' });
      expect(out.map((o) => [o.result, o.sessions])).toEqual([['recorded', 0]]);
      expect(specs.length).toBe(0);
      expect(git(root, 'log', '--format=%s', `${planned}..feat/A-1-x`)).toBe('A-1: answer Q1');
    });

    test('an answer recorded by a run that started no session is named to the next run\'s first session', async () => {
      assumedWork();
      writeInbox(statusDir(), 'A-1', confirm());
      await runKeys([], ['A-1'], { mode: 'answered' });
      const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }], ['A-1']);
      expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 1]]);
      expect(prompt(1)).toContain('The owner answered Q1 on the board');
    });

    test('an overturn that blocks nothing on an approved key starts a session', async () => {
      assumedWork();
      writeInbox(statusDir(), 'A-1', answer({ kind: 'assumption', verdict: 'overturned', text: 'use markdown' }));
      const out = await runKeys([{ tick: [1, 2, 3], commit: { 'fixed.txt': 'x' }, status: 'done' }], ['A-1'],
        { mode: 'answered' });
      expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 1]]);
      expect(prompt(1)).toContain('The owner answered Q1 on the board');
    });

    test('a refused run keeps the answer', async () => {
      parkedWork();
      git(root, 'switch', 'feat/A-1-x');
      writeInbox(statusDir(), 'A-1', answer());
      const out = await runKeys([{ tick: [2, 3], status: 'done' }], ['A-1'], { mode: 'answered' });
      expect(out.map((o) => o.result)).toEqual(['refused']);
      expect(readInbox(statusDir(), 'A-1')[0].refused).toContain('is checked out in');
      expect(git(root, 'status', '--porcelain')).toBe('');
      expect(git(root, 'show', branchFile('questions.md'))).toBe(Q1.trimEnd());
    });

    test('an item settled meanwhile is not overwritten', async () => {
      parkedWork();
      git(root, 'switch', 'feat/A-1-x');
      write(root, 'work/A-1/questions.md', Q1.replace('· open', '· answered') + 'answer: allow — Owner, 2026-11-23\n');
      commit(root, 'Answer Q1 in Claude Code');
      git(root, 'switch', 'main');
      const before = git(root, 'rev-parse', branchFile('questions.md'));
      writeInbox(statusDir(), 'A-1', answer());
      writeInbox(statusDir(), 'A-1', answer({ id: 'Q7' })); // no such item: kept, not dropped as settled
      const out = await runKeys([{ tick: [2, 3], status: 'done' }], ['A-1'], { mode: 'answered' });
      expect(git(root, 'rev-parse', branchFile('questions.md'))).toBe(before);
      expect(readInbox(statusDir(), 'A-1').map((e) => [e.id, e.refused])).toEqual([['Q7', 'Q7 is not in questions.md']]);
      expect(out.map((o) => o.result)).toEqual(['recorded']);
    });

    test('an answer sent during the session that parks is recorded before exit and the run builds again', async () => {
      approvedWork(root, 'A-1', 3);
      git(root, 'switch', 'feat/A-1-x');
      fs.writeFileSync(planFile(root), fs.readFileSync(planFile(root), 'utf8')
        .replace('- [ ] 3. Task 3', '- [ ] 3. BLOCKED → Q1: Task 3'));
      write(root, 'work/A-1/questions.md', Q1.replace('blocks: 2', 'blocks: 3'));
      commit(root, 'Ask Q1');
      git(root, 'switch', 'main');
      const out = await runKeys([
        { tick: [1, 2], status: 'parked', run: () => writeInbox(statusDir(), 'A-1', answer()) },
        { tick: [3], commit: { 'fixed.txt': 'x' }, status: 'done' },
      ], ['A-1']);
      expect(git(root, 'log', '--format=%s', '-4', 'feat/A-1-x').split('\n'))
        .toEqual(['A-1: gate pass', 'fake session 2', 'A-1: answer Q1', 'fake session 1']);
      expect(specs.length).toBe(2);
      expect(out.map((o) => o.result)).toEqual(['done']);
    });

    test('an answer sent during a session is recorded at the boundary, not mid-session', async () => {
      approvedWork(root, 'A-1', 3);
      git(root, 'switch', 'feat/A-1-x');
      fs.writeFileSync(planFile(root), fs.readFileSync(planFile(root), 'utf8')
        .replace('- [ ] 3. Task 3', '- [ ] 3. BLOCKED → Q1: Task 3'));
      write(root, 'work/A-1/questions.md', '## Q1 · assumption · open\ntouches:\nblocks: 3\nNotes are plain text.\n');
      commit(root, 'Assume Q1');
      git(root, 'switch', 'main');
      const confirm = answer({ kind: 'assumption', verdict: 'confirmed', text: '' });
      const out = await runKeys([
        { tick: [1, 2], run: (cwd) => {
          writeInbox(statusDir(), 'A-1', confirm);
          expect(fs.readFileSync(path.join(cwd, 'work/A-1/questions.md'), 'utf8')).toContain('· open');
        } },
        { tick: [3], commit: { 'fixed.txt': 'x' }, status: 'done' },
      ], ['A-1']);
      expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 2]]);
      expect(git(root, 'log', '--format=%s', '-4', 'feat/A-1-x').split('\n'))
        .toEqual(['A-1: gate pass', 'fake session 2', 'A-1: answer Q1', 'fake session 1']);
      expect(specs[1].prompt).toContain('The owner answered Q1');
    });

    test('a confirm on finished work reaches its PR without a session', async () => {
      const origin = path.join(tmp, 'origin');
      git(tmp, 'init', '--bare', origin);
      write(root, 'asf.config.yaml', CONFIG + 'git:\n  provider: github\n');
      commit(root, 'Add config');
      approvedWork(root, 'A-1', 1, 'done');
      git(root, 'switch', 'feat/A-1-x');
      write(root, 'work/A-1/questions.md', '## Q2 · assumption · open\ntouches:\nblocks:\nNotes are plain text.\n');
      write(root, 'work/A-1/report.md', '# A-1 Report\n\n## Assumed\n- notes are plain text · unconfirmed (Q2)\n');
      commit(root, 'Finish A-1');
      git(root, 'remote', 'add', 'origin', origin);
      git(root, 'push', '-u', 'origin', 'feat/A-1-x');
      git(root, 'switch', 'main');
      writeInbox(statusDir(), 'A-1', answer({ id: 'Q2', kind: 'assumption', verdict: 'confirmed', text: '' }));
      const out = await runKeys([], ['A-1'], { mode: 'answered' });
      expect(out.map((o) => [o.result, o.sessions])).toEqual([['recorded', 0]]);
      expect(git(origin, 'log', '-1', '--format=%s', 'feat/A-1-x')).toBe('A-1: answer Q2');
      expect(git(origin, 'show', 'feat/A-1-x:work/A-1/report.md'))
        .toBe('# A-1 Report\n\n## Assumed\n- notes are plain text'); // git() trims the final newline
    });

    test('a confirm sent during the last session of a run that ends done reaches origin', async () => {
      const origin = path.join(tmp, 'origin');
      git(tmp, 'init', '--bare', origin);
      write(root, 'asf.config.yaml', CONFIG + 'git:\n  provider: github\n');
      commit(root, 'Add config');
      approvedWork(root, 'A-1', 1);
      git(root, 'switch', 'feat/A-1-x');
      write(root, 'work/A-1/questions.md', '## Q2 · assumption · open\ntouches:\nblocks:\nNotes are plain text.\n');
      commit(root, 'Assume Q2');
      git(root, 'remote', 'add', 'origin', origin);
      git(root, 'push', '-u', 'origin', 'feat/A-1-x');
      git(root, 'switch', 'main');
      const confirm = answer({ id: 'Q2', kind: 'assumption', verdict: 'confirmed', text: '' });
      const out = await runKeys([{ tick: [1], commit: { 'fixed.txt': 'x' }, status: 'done',
        run: () => writeInbox(statusDir(), 'A-1', confirm) }], ['A-1']);
      expect(out.map((o) => [o.result, o.sessions])).toEqual([['done', 1]]);
      expect(git(origin, 'log', '-1', '--format=%s', 'feat/A-1-x')).toBe('A-1: answer Q2');
    });

    /** A-1 a draft with the open questions `questions`, committed on its branch, the repo left on main. */
    function draftWork(questions = Q1): void {
      approvedWork(root, 'A-1', 3, 'draft');
      git(root, 'switch', 'feat/A-1-x');
      write(root, 'work/A-1/questions.md', questions);
      commit(root, 'Ask');
      git(root, 'switch', 'main');
    }

    test('apply mode on a draft applies and builds nothing', async () => {
      draftWork();
      writeInbox(statusDir(), 'A-1', answer({ way: 'apply' }));
      const out = await runKeys([{}], ['A-1'], { mode: 'apply' });
      expect(specs.length).toBe(1);
      expect(prompt(1).startsWith('Apply the answers the owner gave on the board for work A-1 (Q1)')).toBe(true);
      expect(prompt(1)).toContain('Build nothing');
      expect(out.map((o) => o.result)).toEqual(['applied']);
      expect(git(root, 'show', branchFile('plan.md'))).toContain('status: draft\n');
    });

    test('a server that needs signing in during an apply session leaves the draft a draft', async () => {
      draftWork();
      claudeJson(tmp, root, { mcpServers: { atlassian: { type: 'http', url: 'https://mcp.example/a' } } });
      writeInbox(statusDir(), 'A-1', answer({ way: 'apply' }));
      const out = await runKeys([{ servers: [{ name: 'atlassian', status: 'needs-auth' }] }], ['A-1'], { mode: 'apply' });
      expect(out.map((o) => [o.result, o.detail]))
        .toEqual([['applied', 'atlassian not signed in; 0 of 3 tasks ticked, 0 blocked; sessions 1, $0.25']]);
      expect(git(root, 'show', branchFile('plan.md'))).toContain('status: draft\n');
      expect(git(root, 'show', branchFile('questions.md'))).not.toContain('sign in');
    });

    test('an apply answer sent during the apply session gets its own apply session', async () => {
      const Q2 = '## Q2 · question · open\ntouches:\nblocks:\nCSV or JSON?\n1. CSV (recommended)\n';
      draftWork(Q1 + '\n' + Q2);
      writeInbox(statusDir(), 'A-1', answer({ way: 'apply' }));
      const out = await runKeys([{ run: () => writeInbox(statusDir(), 'A-1', answer({ id: 'Q2', way: 'apply' })) }, {}],
        ['A-1'], { mode: 'apply' });
      expect(specs.length).toBe(2);
      expect(prompt(1).startsWith('Apply the answers the owner gave on the board for work A-1 (Q1)')).toBe(true);
      expect(prompt(2).startsWith('Apply the answers the owner gave on the board for work A-1 (Q2)')).toBe(true);
      expect(out.map((o) => o.result)).toEqual(['applied']);
    });

    test('apply mode on a private draft with no branch runs in the main checkout and makes no worktree', async () => {
      privateWork(root, 'A-1', home, privateEnv);
      git(root, 'branch', '-D', 'feat/A-1-x');
      const dir = path.join(home, 'projects', 'main');
      fs.writeFileSync(privatePlan(), fs.readFileSync(privatePlan(), 'utf8').replace('status: approved', 'status: draft')
        .replace(/^approved: .*\n/m, ''));
      write(dir, 'work/A-1/questions.md', Q1);
      writeInbox(path.join(dir, 'runs'), 'A-1', answer({ way: 'apply' }));
      const out = await runKeys([{}], ['A-1'], { env: privateEnv, planFile: privatePlan, mode: 'apply' });
      expect(out.map((o) => [o.result, o.sessions])).toEqual([['applied', 1]]);
      expect([specs[0].cwd, specs[0].additionalDirectories]).toEqual([root, [dir]]);
      expect(prompt(1)).toContain(`Build nothing and change no code and nothing outside ${dir}; then end the session.`);
      expect(git(root, 'branch', '--list', 'feat/A-1-x')).toBe('');
      expect(fs.existsSync(path.join(tmp, 'wt', 'A-1'))).toBe(false);
      expect(git(root, 'status', '--porcelain')).toBe('');
    });

    test("a private project's answer stays in the home", async () => {
      privateWork(root, 'A-1', home, privateEnv);
      const dir = path.join(home, 'projects', 'main');
      fs.writeFileSync(privatePlan(), fs.readFileSync(privatePlan(), 'utf8').replace('status: approved', 'status: parked')
        .replace('- [ ] 2. Task 2', '- [ ] 2. BLOCKED → Q1: Task 2'));
      write(dir, 'work/A-1/questions.md', Q1);
      writeInbox(path.join(dir, 'runs'), 'A-1', answer());
      await runKeys([{ tick: [2, 3], status: 'done' }], ['A-1'], { env: privateEnv, planFile: privatePlan, mode: 'answered' });
      expect(git(home, 'log', '--format=%s').split('\n')).toContain('A-1: answer Q1');
      expect(git(root, 'status', '--porcelain')).toBe('');
      expect(git(root, 'log', '--all', '--format=%H', '--', 'work')).toBe('');
    });
  });

  describe('in a workspace', () => {
    let ws: string;
    let web: string;
    let api: string;
    let dir: string;
    let wsEnv: NodeJS.ProcessEnv;
    const homePlan = (key: string) => () => path.join(home, 'projects/shop/work', key, 'plan.md');

    /** An approved plan for `key` in the home, for repo `repo`, whose branch feat/<key>-x does not exist yet. */
    function homeWork(key: string, repo: string): void {
      write(dir, `work/${key}/plan.md`, `# ${key} Work\nstatus: approved\nsize: normal\nrepo: ${repo}\n`
        + `branch: feat/${key}-x\nticket: none\napproved: Owner, 2026-11-17\n\n## Tasks\n`
        + '- [ ] 1. Task 1\n- [ ] 2. Task 2\n- [ ] 3. Task 3\n');
    }

    beforeEach(() => {
      ({ ws, web, api, dir } = makeWorkspace(tmp, home, 'context:\n  budget_pct: 50\n  hard_pct: 60\n'
        + '  window_tokens: 10000\nloop:\n  max_sessions: 12\n  worktrees: ../{repo}-wt\ngates:\n  final: ["false"]\n'));
      fs.appendFileSync(path.join(dir, 'config.yaml'), '    gates:\n      final: ["test -f api-ok.txt"]\n'); // under repos.api
      wsEnv = privateEnv;
      homeWork('GH-7', 'api');
    });

    test('a key builds in the repo its plan names, gated by that repo’s gates', async () => {
      // GH-7's prefix belongs to no repo: the repo: line decides
      const out = await run(findProject(ws, wsEnv), ['GH-7'], { ...opts, env: wsEnv,
        start: fakeSessions([{ tick: [1, 2, 3], commit: { 'api-ok.txt': 'x' }, status: 'done' }], 'GH-7', homePlan('GH-7')).start });
      expect(out.map((o) => o.result)).toEqual(['done']);
      expect(fs.existsSync(path.join(ws, 'api-wt', 'GH-7', 'api-ok.txt'))).toBe(true);
    });

    test('a branch that does not exist yet is made from the base as it is at the first build, touching no checkout', async () => {
      // plan approved while api's main was at A; main then moves to B; the branch does not exist
      write(api, 'b.txt', 'b');
      commit(api, 'B');
      const b = git(api, 'rev-parse', 'HEAD');
      const before = fs.readdirSync(ws).sort();
      await run(findProject(ws, wsEnv), ['GH-7'], { ...opts, env: wsEnv,
        start: fakeSessions([{ tick: [1, 2, 3], commit: { 'api-ok.txt': 'x' }, status: 'done' }], 'GH-7', homePlan('GH-7')).start });
      expect(git(api, 'merge-base', 'main', 'feat/GH-7-x')).toBe(b);
      for (const repo of [web, api]) {
        expect(git(repo, 'status', '--porcelain')).toBe('');
        expect(git(repo, 'branch', '--show-current')).toBe('main');
      }
      expect(fs.readdirSync(ws).sort()).toEqual([...before, 'api-wt'].sort());
    });

    test('a building key whose branch is gone is refused, not made again from the base', async () => {
      const plan = path.join(dir, 'work/GH-7/plan.md');
      fs.writeFileSync(plan, fs.readFileSync(plan, 'utf8').replace('status: approved', 'status: building'));
      const out = await run(findProject(ws, wsEnv), ['GH-7'], { ...opts, env: wsEnv });
      expect(out.map((o) => [o.result, o.detail]))
        .toEqual([['refused', 'no local branch feat/GH-7-x holds GH-7; fetch or create it']]);
      expect(git(api, 'branch', '--list', 'feat/GH-7-x')).toBe('');
    });

    test('the run cost cap counts keys in every repo', async () => {
      // project loop.max_usd_per_run: 0.25; WEB-1 (repo web) spends 0.25 in its one session; GH-7 then starts none.
      // web's own, higher cap does not lift the run's: the run-wide limits are the project's
      const cfg = path.join(dir, 'config.yaml');
      fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace('loop:\n', 'loop:\n  max_usd_per_run: 0.25\n')
        .replace('    path: web\n', '    path: web\n    loop:\n      max_usd_per_run: 5\n'));
      homeWork('WEB-1', 'web');
      const out = await run(findProject(ws, wsEnv), ['WEB-1', 'GH-7'], { ...opts, env: wsEnv,
        start: fakeSessions([{ tick: [1] }], 'WEB-1', homePlan('WEB-1')).start });
      expect(out.map((o) => [o.key, o.result, o.sessions])).toEqual([['WEB-1', 'capped', 1], ['GH-7', 'capped', 0]]);
    });

    test('a repo folder that is not a git repo refuses its keys and the others still build', async () => {
      fs.rmSync(path.join(api, '.git'), { recursive: true });
      const cfg = path.join(dir, 'config.yaml');
      fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8')
        .replace('    path: web\n', '    path: web\n    gates:\n      final: ["true"]\n'));
      homeWork('WEB-1', 'web');
      const out = await run(findProject(ws, wsEnv), ['WEB-1', 'GH-7'], { ...opts, env: wsEnv,
        start: fakeSessions([{ tick: [1, 2, 3], status: 'done' }], 'WEB-1', homePlan('WEB-1')).start });
      expect(out.map((o) => [o.key, o.result])).toEqual([['WEB-1', 'done'], ['GH-7', 'refused']]);
      expect(out[1].detail).toBe(`git failed in ${api}: fatal: not a git repository (or any of the parent directories): .git`);
    });
  });
});
