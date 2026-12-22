import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { offer } from '../src/board/answers.ts';
import { Cache, type KeyState, classify, counts, repoMains, snapshot } from '../src/board/model.ts';
import { gitEvents, merge, runnerEvents } from '../src/board/timeline.ts';
import { PR_LIMIT, type PR, prTableAsync } from '../src/git.ts';
import { type InboxEntry, writeInbox } from '../src/inbox.ts';
import { liveRuns, readKey, runsDir } from '../src/status.ts';
import { findProject } from '../src/store.ts';
import type { Question, Review } from '../src/work.ts';
import { asf, commit, fakeGh, git, makeRepo, makeWorkspace, tmpdir, write } from './helpers.ts';

const OPEN_PR = {
  headRefName: 'feat/A-1-x', number: 41, url: 'https://example.test/pull/41', state: 'OPEN', isDraft: false,
  reviewDecision: 'REVIEW_REQUIRED', createdAt: '2026-11-19T00:50:00Z', mergedAt: null, closedAt: null,
  statusCheckRollup: [
    { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'test_avatar_upload', status: 'COMPLETED', conclusion: 'FAILURE' },
    { context: 'deploy-preview', state: 'PENDING' },
  ],
};

describe('the PR table', () => {
  let root: string;
  const gh = (prs: unknown) => vi.stubEnv('FAKE_GH_PRS', typeof prs === 'string' ? prs : JSON.stringify(prs));
  const table = () => prTableAsync(findProject(root).cfg, root, process.env);

  beforeEach(() => {
    const tmp = tmpdir();
    fakeGh(tmp);
    root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  provider: github\n');
  });

  it('maps branches to ci and review state', async () => {
    gh([OPEN_PR]);
    expect(await table()).toEqual({
      'feat/A-1-x': {
        number: 41, url: 'https://example.test/pull/41', state: 'open', draft: false, review: 'review_required',
        ci: 'fail', failing: ['test_avatar_upload'], createdAt: '2026-11-19T00:50:00Z', mergedAt: '', closedAt: '',
      },
    });
  });

  it('is null when gh exits non-zero', async () => {
    gh('ERROR');
    expect(await table()).toBeNull();
  });

  it('keeps an open PR over a newer closed one for the same branch', async () => {
    gh([{ ...OPEN_PR, number: 7, statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
      { ...OPEN_PR, number: 9, state: 'CLOSED', closedAt: '2026-11-20T00:00:00Z' }]);
    expect((await table())?.['feat/A-1-x']).toMatchObject({ number: 7, state: 'open', ci: 'pass' });
  });

  it('reads a check still running as running and a PR with no checks as none', async () => {
    gh([{ ...OPEN_PR, statusCheckRollup: [{ name: 'test', status: 'IN_PROGRESS', conclusion: null }] },
      { ...OPEN_PR, headRefName: 'feat/B-2-y', number: 42, statusCheckRollup: [] }]);
    const t = await table();
    expect([t?.['feat/A-1-x'].ci, t?.['feat/B-2-y'].ci]).toEqual(['running', 'none']);
  });

  it('finds the PR of a branch that is too old for the list, and does not ask again once it is merged', async () => {
    gh(Array.from({ length: PR_LIMIT }, (_, i) => ({ headRefName: `other-${i}`, number: 100 + i, state: 'MERGED' })));
    vi.stubEnv('FAKE_GH_STATES', JSON.stringify({ 'feat/A-1-x': 'MERGED' }));
    const old = (before: Record<string, PR> | null) =>
      prTableAsync(findProject(root).cfg, root, process.env, undefined, { branches: () => ['feat/A-1-x'], before });
    const first = await old(null);
    expect(first?.['feat/A-1-x']).toMatchObject({ number: 1, state: 'merged' });
    vi.stubEnv('FAKE_GH_STATES', JSON.stringify({ 'feat/A-1-x': 'ERROR' }));
    expect((await old(first))?.['feat/A-1-x']).toMatchObject({ number: 1, state: 'merged' });
  });

  it('is empty when the provider is none', async () => {
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  provider: none\n');
    expect(await table()).toEqual({});
  });
});

describe('the run status files', () => {
  let dir: string;
  beforeEach(() => {
    dir = tmpdir();
  });

  it('readKey skips a line cut mid-write and a line that is not an object', () => {
    write(dir, 'A-1.jsonl', '{"kind":"session_start","n":1}\n{"kind":"outc\n[1]\n\n{"kind":"outcome"}\n');
    expect(readKey(dir, 'A-1')).toEqual([{ kind: 'session_start', n: 1 }, { kind: 'outcome' }]);
    expect(readKey(dir, 'no-such-key')).toEqual([]);
  });

  it('liveRuns lists runs not ended, with whether their pid is alive, and skips unreadable files', () => {
    write(dir, 'run-1.json', JSON.stringify({ pid: process.pid, spent: 0, ended: null }));
    write(dir, 'run-2.json', JSON.stringify({ pid: 2147483646, spent: 1, ended: null }));
    write(dir, 'run-3.json', JSON.stringify({ pid: process.pid, ended: '2026-11-19T19:00:00+01:00' }));
    write(dir, 'run-4.json', '{"pid": 1');
    write(dir, '.run-5.json.tmp', JSON.stringify({ pid: process.pid, ended: null }));
    expect(liveRuns(dir).map((r) => [path.basename(r.file), r.alive, r.data.spent])).toEqual([
      ['run-1.json', true, 0], ['run-2.json', false, 1],
    ]);
  });

  it('liveRuns does not read again a file whose mtime and size are unchanged, and forgets deleted ones', () => {
    const memo = new Map<string, [string, Record<string, unknown> | null]>();
    const file = write(dir, 'run-1.json', JSON.stringify({ pid: process.pid, spent: 1 }));
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000); // a whole second, which utimes keeps exactly
    expect(liveRuns(dir, memo)[0].data.spent).toBe(1);
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, spent: 2 })); // same size
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
    expect(liveRuns(dir, memo)[0].data.spent).toBe(1);
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, spent: 3, more: true })); // size changed
    expect(liveRuns(dir, memo)[0].data.spent).toBe(3);
    fs.rmSync(file);
    expect(liveRuns(dir, memo)).toEqual([]);
    expect(memo.size).toBe(0);
  });
});

describe('timeline', () => {
  const BRANCH = 'feat/A-1-x';
  let tmp: string;
  let root: string;
  const plan = (status: string, tasks: string, extra = '') =>
    `# A-1 Work\nstatus: ${status}\nsize: normal\nbranch: ${BRANCH}\n${extra}\n## Tasks\n${tasks}\n`;
  const events = (location = `branch:${BRANCH}`) => gitEvents(findProject(root), 'A-1', BRANCH, location);

  beforeEach(() => {
    tmp = tmpdir();
    root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\n');
    commit(root, 'Add config');
    git(root, 'switch', '-c', BRANCH);
  });

  it('status, ticks, questions and a park become events in order', () => {
    write(root, 'work/A-1/plan.md', plan('draft', '- [ ] 1. Task 1\n- [ ] 2. Task 2'));
    commit(root, 'Draft');
    write(root, 'work/A-1/plan.md', plan('approved', '- [ ] 1. Task 1\n- [ ] 2. Task 2', 'approved: Owner, 2026-11-19'));
    commit(root, 'Approve');
    write(root, 'work/A-1/plan.md', plan('building', '- [x] 1. Task 1\n- [ ] 2. Task 2', 'approved: Owner, 2026-11-19'));
    commit(root, 'Build');
    write(root, 'work/A-1/questions.md', '## Q1 · question · open\ntouches:\nblocks: 2\nWhich store?\n');
    write(root, 'work/A-1/plan.md',
      plan('parked', '- [x] 1. Task 1\n- [ ] 2. BLOCKED → Q1: Task 2', 'approved: Owner, 2026-11-19'));
    commit(root, 'Park');
    expect(events().map((e) => [e.kind, e.text])).toEqual([
      ['draft', 'Draft written'], ['status', 'Approved by Owner'], ['status', 'Started building'],
      ['tick', 'Task 1 ticked: Task 1'], ['asked', 'Asked Q1: Which store?'],
      ['blocked', 'Task 2 blocked on Q1'], ['status', 'Parked']]);
  });

  it('a failed gate shows its command and first error', () => {
    write(root, 'work/A-1/gates.md',
      `# A-1 gates\nresult: fail\ncommit: ${'a'.repeat(40)}\nbase: main @ abc1234\ndate: 2026-11-19 10:00\nfailures: 2\n\n`
      + '## Commands\n- pass · exit 0 · make lint\n- fail · exit 1 · pytest -q\n');
    write(root, 'work/A-1/gates.log', '$ make lint\nok\nexit 0\n\n$ pytest -q\ncollected 3\nE ConnectionError: redis\nexit 1\n');
    commit(root, 'gate fail');
    const gate = events().filter((e) => e.kind === 'gate');
    expect(gate.map((e) => [e.text, e.detail, e.ref])).toEqual([[
      'Final gates failed (2 in a row)', 'fail · exit 1 · pytest -q: E ConnectionError: redis', 'gates.log#2']]);
  });

  it('a past commit with a malformed blocks line does not cost the key the rest of its timeline', () => {
    // the parser skips the superscript digit, so the question reads as asked and the later commits still read
    write(root, 'work/A-1/questions.md', '## Q1 · question · open\nblocks: ²\nWhich store?\n');
    commit(root, 'Ask, badly');
    write(root, 'work/A-1/questions.md', '## Q1 · question · open\nblocks: 2\nWhich store?\n');
    commit(root, 'Fix the question');
    write(root, 'work/A-1/plan.md', plan('draft', '- [ ] 1. Task 1'));
    commit(root, 'Draft');
    expect(events().map((e) => [e.kind, e.text])).toEqual([
      ['asked', 'Asked Q1: Which store?'], ['draft', 'Draft written']]);
  });

  it('uncommitted changes are the last event', () => {
    const worktree = path.join(tmp, 'wt');
    git(root, 'switch', 'main');
    git(root, 'worktree', 'add', worktree, BRANCH);
    write(worktree, 'work/A-1/plan.md', plan('draft', '- [ ] 1. Task 1'));
    expect(events(worktree).map((e) => [e.kind, e.detail])).toEqual([['uncommitted', 'work/A-1/plan.md']]);
  });

  it('a retried session keeps its start and end events in order', () => {
    const log = [
      { at: '2026-11-19T10:00:00+02:00', kind: 'session_start', n: 1 },
      { at: '2026-11-19T10:05:00+02:00', kind: 'session_end', n: 1, minutes: 5, cost_usd: null, end: 'usage-limit',
        tail: ['limit reached'] },
      { at: '2026-11-19T10:05:00+02:00', kind: 'wait', until: '2026-11-19T11:00:04+02:00', why: 'usage limit' },
      { at: '2026-11-19T11:00:00+02:00', kind: 'session_start', n: 1 },
      { at: '2026-11-19T11:30:00+02:00', kind: 'session_end', n: 1, minutes: 30, cost_usd: 1.1, end: 'ok' },
      { at: 'garbage', kind: 'outcome', result: 'done', detail: '' },
    ];
    const merged = merge(runnerEvents(log));
    expect(merged.map((e) => [e.at.slice(11, 16), e.kind, e.text])).toEqual([
      ['10:00', 'session_start', 'Session 1 started'],
      ['10:05', 'session_end', 'Session 1 hit the usage limit'],
      ['10:05', 'wait', 'Waiting until 11:00'],
      ['11:00', 'session_start', 'Session 1 started'],
      ['11:30', 'session_end', 'Session 1 finished']]);
    expect([merged[1].detail, merged[4].detail]).toEqual(['5 min · cost unknown', '30 min · $1.10']);
    expect([merged[4].data.minutes, merged[4].data.cost_usd]).toEqual([30, 1.1]);
    // each try is named by its start's place in the log; the one after the wait is a retry, not a new session
    expect(merged.filter((e) => e.source === 'runner' && e.kind !== 'wait').map((e) => [e.ref, e.data.start, e.data.retry]))
      .toEqual([['run#0', 0, false], ['run#0', 0, undefined], ['run#3', 3, true], ['run#3', 3, undefined]]);
  });

  it('session 1 of two runs gets two refs', () => {
    const log = [
      { at: '2026-11-18T23:00:00+02:00', kind: 'session_start', n: 1 },
      { at: '2026-11-18T23:40:00+02:00', kind: 'session_end', n: 1, minutes: 40, cost_usd: 1.0, end: 'ok' },
      { at: '2026-11-18T23:41:00+02:00', kind: 'outcome', result: 'capped', detail: '' },
      { at: '2026-11-19T23:00:00+02:00', kind: 'session_start', n: 1 },
    ];
    expect(runnerEvents(log).filter((e) => e.kind === 'session_start').map((e) => [e.ref, e.data.retry]))
      .toEqual([['run#0', false], ['run#3', false]]);
  });

  it("a private project's timeline reads the home's history of the work folder", () => {
    const home = path.join(tmp, 'home');
    const env = { ASF_HOME: home };
    const repo = makeRepo(path.join(tmp, 'priv'));
    expect(asf(repo, ['link', 'p', '--new', '--no-specs'], env).code).toBe(0);
    write(home, 'projects/p/work/K-1/plan.md', plan('draft', '- [ ] 1. Task 1').replace('A-1', 'K-1'));
    expect(asf(repo, ['save', '-m', 'K-1: draft plan'], env).code).toBe(0);
    write(home, 'projects/p/work/K-1/plan.md',
      plan('approved', '- [ ] 1. Task 1', 'approved: Owner, 2026-11-19').replace('A-1', 'K-1'));
    expect(asf(repo, ['save', '-m', 'K-1: approve'], env).code).toBe(0);
    const savedAt = git(home, 'log', '-1', '--format=%cI');
    const found = gitEvents(findProject(repo, env), 'K-1', null, repo);
    expect(found.map((e) => [e.kind, e.text])).toEqual([['draft', 'Draft written'], ['status', 'Approved by Owner']]);
    expect(found[1].at).toBe(savedAt);
  });
});

describe('the recommendation', () => {
  const base = { key: 'API-7', status: 'building', heldBy: null, gatesEmpty: false };
  it('follows the draft, the checkout and the gates', () => {
    const pick = (o: Partial<Parameters<typeof offer>[0]>) => {
      const r = offer({ ...base, ...o });
      return [r.recommended, r.why, r.notes];
    };
    expect(pick({ status: 'draft', heldBy: '/code/api' })).toEqual(['claude',
      'API-7 is checked out in /code/api; answer there with asf:answer',
      { record: 'refused while API-7 is checked out in /code/api', apply: 'refused while API-7 is checked out in /code/api' }]);
    expect(pick({ status: 'draft', gatesEmpty: true })).toEqual(['apply',
      'you approve a draft by reading its spec changes, so apply the answer first',
      { record: 'the spec change waits until the draft is built, after approval' }]);
    expect(pick({ gatesEmpty: true })).toEqual(['claude', 'its plan sets the gates, which only a session may build',
      { record: 'recorded; nothing builds until you resume it in a session' }]);
    expect(pick({ heldBy: '/code/api' })).toEqual(['record', "API-7's next session applies it",
      { apply: 'one session now, then building goes on' }]);
  });
});

describe('board', () => {
  const state = (o: Partial<KeyState> = {}): KeyState => ({
    key: 'A-1', title: '', status: 'building', branch: '', location: '', done: 1, total: 3, blocked: 0, unsettled: [],
    gate: {}, firstFail: '', review: null, reportPr: '', pr: null, prKnown: true, provider: 'github',
    mergedLocal: false, runner: [], live: true, inLiveRun: false, runDied: false, planError: '', tidied: false,
    lastAt: '', byHandAt: '', diedRun: null, readError: '', repo: null, sent: [], applying: false, ...o,
  });
  const sentQ1 = (o: Partial<InboxEntry> = {}): InboxEntry => ({
    id: 'Q1', kind: 'question', verdict: 'answered', text: 'refuse', name: 'Owner', date: '2026-11-24', way: 'record',
    sent: '2026-11-24T10:00:00Z', ...o,
  });
  const pr = (o: Partial<PR> = {}): PR => ({
    number: 41, url: 'https://example.test/pull/41', state: 'open', draft: false, review: '', ci: 'none', failing: [],
    createdAt: '', mergedAt: '', closedAt: '', ...o,
  });
  const outcome = (result: string) =>
    ({ at: '2026-11-19T18:40:00+01:00', kind: 'outcome', result, detail: "the run's detail" });
  const start = (n: number) => ({ at: '2026-11-19T18:40:00+01:00', kind: 'session_start', n });
  const question = (o: Partial<Question>): Question => ({
    id: 'Q1', kind: 'question', status: 'open', touches: [], blocks: [], from: '', title: 'Which store holds the counters?',
    answer: '', options: [], path: 'questions.md', line: 1, ...o,
  });
  const q1Blocking = question({ blocks: [2] });
  const q1 = question({});
  const a2 = question({ id: 'Q2', kind: 'assumption', title: 'Counters reset hourly', line: 5 });

  let tmp: string;
  let root: string;
  const plan = (key: string, status = 'approved', extra = '') => `# ${key} Work\nstatus: ${status}\nsize: normal\n`
    + `branch: feat/${key}-x\n${extra}approved: Owner, 2026-11-19\n\n## Tasks\n- [ ] 1. Task 1\n`;
  const board = (dir: string, name: string, prs: Parameters<typeof snapshot>[1] = { [dir]: {} },
    env?: NodeJS.ProcessEnv) => snapshot({ path: dir, name }, prs, new Cache(), false, env).board;

  beforeEach(() => {
    vi.stubEnv('TZ', 'Etc/GMT-1'); // card times are local; pin the zone so 18:40+01:00 reads 18:40 on any machine
    tmp = tmpdir();
    fakeGh(tmp);
    root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  provider: github\n');
    commit(root, 'Add config');
  });

  it('each situation that needs you names its next step', () => {
    const cases: Array<Partial<KeyState>> = [
      { status: 'draft', live: false },
      { status: 'parked', live: false, unsettled: [q1Blocking] },
      { status: 'done', pr: pr({ ci: 'fail', failing: ['test_x'] }) },
      { status: 'done', pr: pr({ review: 'changes_requested', ci: 'pass' }) },
      { status: 'done', pr: pr({ ci: 'pass' }) },
      { status: 'done', reportPr: 'none', pr: null },
      { status: 'done', provider: 'none', mergedLocal: false },
      { status: 'building', live: false, runner: [outcome('stalled')] },
      { status: 'building', live: false, runDied: true, runner: [start(3)] },
      { status: 'ready', live: false, gate: { result: 'fail' }, firstFail: 'fail · exit 1 · pytest -q' },
    ];
    const url = 'https://example.test/pull/41';
    expect(cases.map((o) => classify(state(o))).map((c) => [c.column, c.nextStep, c.link])).toEqual([
      ['needs', 'asf:start-ticket A-1', ''], ['needs', 'asf:answer A-1', ''], ['needs', '', url],
      ['needs', 'asf:pickup A-1', url], ['needs', '', url], ['needs', 'asf:pickup A-1', ''], ['needs', '', ''],
      ['needs', 'asf:pickup A-1', ''], ['needs', 'asf:dispatch A-1', ''], ['needs', 'asf:pickup A-1', '']]);
  });

  it('only failures are flagged failed', () => {
    const draft = classify(state({ status: 'draft', live: false }));
    const parked = classify(state({ status: 'parked', live: false, unsettled: [q1Blocking] }));
    const ciRed = classify(state({ status: 'done', pr: pr({ ci: 'fail', failing: ['test_x'] }) }));
    expect([draft.failed, parked.failed, ciRed.failed]).toEqual([false, false, true]);
  });

  it('capped and stopped runs and idle work are amber, not red', () => {
    const card = classify(state({ status: 'building', live: false, runner: [outcome('capped')],
      lastAt: '2026-11-19T18:40:00+01:00' }));
    expect([card.column, card.chips]).toEqual(['building', [['amber', 'idle since 18:40']]]);
  });

  it('an approved key whose first session is running shows as building', () => {
    const card = classify(state({ status: 'approved', done: 0, live: true, inLiveRun: true, runner: [start(1)] }));
    expect([card.column, card.sentence]).toEqual(['building', 'Working on task 1 of 3.']);
  });

  it('a run waiting out a usage limit says until when', () => {
    const wait = { at: '2026-11-19T18:45:00+01:00', kind: 'wait', until: '2026-11-19T21:40:00+01:00',
      why: 'usage-limit' };
    const ended = { at: '2026-11-19T18:45:00+01:00', kind: 'session_end', n: 1, end: 'usage-limit' };
    const card = classify(state({ status: 'approved', done: 0, live: false, inLiveRun: true,
      runner: [start(1), ended, wait] }));
    expect([card.column, card.sentence]).toEqual(['building', 'Waiting for the usage limit until 21:40.']);
  });

  it('open items on working and merged keys are amber chips', () => {
    const working = classify(state({ status: 'building', unsettled: [q1, a2] }));
    const merged = classify(state({ status: 'done', pr: pr({ state: 'merged' }), unsettled: [a2] }));
    expect([working.column, working.chips])
      .toEqual(['building', [['amber', '1 question for you'], ['amber', '1 assumption to confirm']]]);
    expect([merged.column, merged.chips]).toEqual(['done', [['amber', '1 item to settle']]]);
  });

  it('an answer sent takes a parked key out of Needs you, and a refused one brings it back with why', () => {
    const parked = { status: 'parked', live: false, unsettled: [q1Blocking] };
    const waiting = classify(state({ ...parked, sent: [sentQ1()] }));
    const refused = classify(state({ ...parked, sent: [sentQ1({ refused: 'API-7 is checked out in /x' })] }));
    expect([waiting.column, waiting.sentence, waiting.chips]).toEqual(
      ['building', 'Answer sent; the run picks it up.', [['blue', 'answer sent']]]);
    expect([refused.column, refused.sentence, refused.failed])
      .toEqual(['needs', 'Your answer to Q1 was not recorded: API-7 is checked out in /x', true]);
  });

  it('an item with an answer sent is not counted as open, and a session given answers says it is applying', () => {
    const sent = classify(state({ status: 'building', unsettled: [q1, a2], sent: [sentQ1()] }));
    const applying = classify(state({ status: 'building', applying: true }));
    expect(sent.chips).toEqual([['amber', '1 assumption to confirm'], ['blue', 'answer sent']]);
    expect(applying.chips).toEqual([['blue', 'applying your answer']]);
    expect(counts([applying], 0)).toEqual({ needs: 0, could: 0, working: 1 });
  });

  it('a push that failed shows until a later session starts, also past a run that started none', () => {
    // the runner writes push_failed, then its own run's outcome
    const failed = { at: '2026-11-24T10:05:00+01:00', kind: 'push_failed', why: 'no network' };
    const ended = { at: '2026-11-24T10:05:01+01:00', kind: 'outcome', result: 'recorded', detail: '' };
    const refusedRun = { at: '2026-11-24T10:30:00+01:00', kind: 'run_started', source: 'board' };
    const again = { at: '2026-11-24T11:00:00+01:00', kind: 'session_start', n: 1 };
    const done = { status: 'done', pr: pr({ ci: 'running' }), live: false };
    const shown = classify(state({ ...done, runner: [failed, ended, refusedRun] }));
    const pushedAgain = classify(state({ ...done, runner: [failed, ended, refusedRun, again] }));
    expect(shown.chips).toEqual([['amber', 'answer recorded, not pushed: no network']]);
    expect(pushedAgain.chips).toEqual([]);
  });

  it('the runner events name an answer recorded and a run the board started', () => {
    const at = '2026-11-24T10:00:00+01:00';
    const found = runnerEvents([{ at, kind: 'run_started', source: 'board' }, { at, kind: 'run_started' },
      { at, kind: 'answer_recorded', id: 'Q2', way: 'record', source: 'board' }]);
    expect(found.map((e) => [e.kind, e.text])).toEqual(
      [['started', 'run started from the board'], ['answered', 'Q2 answered on the board']]);
  });

  it('an unreadable plan needs you with asf check', () => {
    const card = classify(state({ planError: 'line 2: status missing' }));
    expect([card.column, card.sentence, card.nextStep])
      .toEqual(['needs', 'plan.md cannot be read: line 2: status missing', 'asf check']);
  });

  it('a died run stops needing you once work goes on by hand 3 hours after', () => {
    // the dying session's own commits come within the hour; the owner's asf:pickup and commit come later
    const died: Partial<KeyState> = { status: 'building', live: false, runDied: true, runner: [start(3)] };
    const soon = classify(state({ byHandAt: '2026-11-19T20:40:00+01:00', ...died }));
    const later = classify(state({ byHandAt: '2026-11-19T21:41:00+01:00', ...died }));
    expect([soon.column, soon.sentence]).toEqual(['needs', 'The run died during session 3 at 18:40.']);
    expect([later.column, later.sentence]).toEqual(['building', 'Building, 1 of 3 tasks done.']);
  });

  it('a tidied key whose report names no PR is done', () => {
    const card = classify(state({ status: 'done', reportPr: 'none', tidied: true, mergedLocal: true, live: false }));
    expect([card.column, card.sentence]).toEqual(['done', 'Merged.']);
  });

  it('an unknown PR state is not needs you', () => {
    const card = classify(state({ status: 'done', reportPr: 'https://example.test/pull/41', pr: null,
      prKnown: false }));
    expect([card.column, card.sentence]).toEqual(['ready', 'PR state unknown.']);
  });

  it('review chips are not counted as could use you', () => {
    const r1: Review = { key: 'A-1', round: 1, header: { verdict: 'changes requested' }, reviewers: [],
      kept: [['should-fix', 'a.py:1', 'x'], ['should-fix', 'b.py:2', 'y']], dropped: [], path: 'review-1.md',
      errors: [], verdict: 'changes requested' };
    const reviewing = classify(state({ status: 'review', review: r1 }));
    const idle = classify(state({ key: 'B-2', status: 'building', live: false, lastAt: '2026-11-19T18:40:00+01:00' }));
    expect(reviewing.chips).toEqual([['amber', 'r1 · 2 to fix'], ['blue', 'r2 · running']]);
    expect(counts([reviewing, idle], 0)).toEqual({ needs: 0, could: 1, working: 1 });
  });

  it('a key whose files cannot be read gets its own card and the rest still serve', () => {
    // the parsers never throw on a malformed file, so the unreadable copy here is a
    // branch whose work folder git cannot list
    for (const key of ['A-1', 'B-2']) {
      git(root, 'switch', '-c', `feat/${key}-x`, 'main');
      write(root, `work/${key}/plan.md`, plan(key));
      commit(root, `Plan ${key}`);
    }
    git(root, 'switch', 'main');
    const tree = git(root, 'rev-parse', 'feat/A-1-x:work');
    fs.rmSync(path.join(root, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));
    const said = spawnSync('git', ['ls-tree', '-r', 'refs/heads/feat/A-1-x', '--', 'work/'],
      { cwd: root, encoding: 'utf8' }).stderr.trim().split('\n')[0];
    const cards = new Map(board(root, 'main').cards.map((c) => [c.key, c]));
    const broken = cards.get('branch:feat/A-1-x');
    expect([broken?.column, broken?.sentence, broken?.nextStep])
      .toEqual(['needs', `Its files cannot be read: ${said}`, 'asf check']);
    expect([cards.get('B-2')?.column, cards.get('B-2')?.sentence]).toEqual(['approved', 'Approved, not started.']);
  });

  it('an inbox entry reaches the card through readInbox in the snapshot', () => {
    write(root, 'work/A-1/plan.md', plan('A-1', 'parked').replace('- [ ] 1. Task 1', '- [ ] 1. BLOCKED → Q1: Task 1'));
    write(root, 'work/A-1/questions.md', '## Q1 · question · open\nblocks: 1\nWhich store?\n');
    commit(root, 'Park A-1');
    const cache = new Cache();
    const read = () => snapshot({ path: root, name: 'main' }, { [root]: {} }, cache, false).board.cards
      .filter((c) => c.key === 'A-1').map((c) => [c.column, c.sentence]);
    expect(read()).toEqual([['needs', 'Stopped. It needs your answer: Which store?']]);
    writeInbox(runsDir(findProject(root), root), 'A-1', sentQ1());
    expect(read()).toEqual([['building', 'Answer sent; the run picks it up.']]);
  });

  it("a broken copy outranked by the key's own branch does not hide it", () => {
    write(root, 'work/A-1/plan.md', plan('A-1', 'draft')); // an old copy on main, with a malformed blocks line
    write(root, 'work/A-1/questions.md', '## Q1 · question · open\nblocks: ²\nWhich store?\n');
    commit(root, 'Plan A-1 on main');
    git(root, 'switch', '-c', 'feat/A-1-x');
    write(root, 'work/A-1/plan.md', plan('A-1')); // the branch's copy is the better one: approved, and its question reads
    write(root, 'work/A-1/questions.md', '## Q1 · question · open\nblocks: 1\nWhich store?\n');
    commit(root, 'Fix the question');
    git(root, 'switch', 'main');
    const cards = board(root, 'main').cards.filter((c) => c.key === 'A-1');
    expect(cards.map((c) => [c.column, c.sentence])).toEqual([['approved', 'Approved, not started.']]);
  });

  it('a registered project that is gone or not set up shows as one card saying so', () => {
    const gone = makeRepo(path.join(tmp, 'gone'));
    fs.rmSync(gone, { recursive: true });
    const bare = makeRepo(path.join(tmp, 'bare'));
    write(root, 'specs/_questions.md', '## Q1 · question · open\nWhich area owns billing?\n');
    commit(root, 'Ask a spec question');
    git(root, 'switch', '-c', 'feat/A-1-x');
    write(root, 'work/A-1/plan.md', plan('A-1'));
    commit(root, 'Plan A-1');
    git(root, 'switch', 'main');
    const failed = (b: ReturnType<typeof board>) =>
      b.cards.map((c) => [c.project, c.key, c.column, c.failed, c.sentence]);
    expect(failed(board(gone, 'gone'))).toEqual([['gone', '', 'needs', true, `${gone}: not found`]]);
    expect(failed(board(bare, 'bare'))).toEqual([['bare', '', 'needs', true, 'no project here: no asf.project '
      + 'in git config and no asf.config.yaml here or in a parent folder; '
      + 'run the asf:setup skill']]);
    const good = board(root, 'main');
    expect(good.cards.map((c) => [c.project, c.key, c.column, c.failed])).toEqual([['main', 'A-1', 'approved', false]]);
    // its headline: the idle A-1 and the open spec question could use the owner
    expect([good.specQuestions, good.counts]).toEqual([1, { needs: 0, could: 2, working: 0 }]);
  });

  it('a host that cannot be asked leaves the cards and marks PRs unknown', () => {
    git(root, 'switch', '-c', 'feat/A-1-x');
    write(root, 'work/A-1/plan.md', plan('A-1', 'done').replace('- [ ]', '- [x]'));
    write(root, 'work/A-1/report.md', '# A-1 report\nstatus: done\npr: https://example.test/pull/41\n');
    commit(root, 'Finish A-1');
    git(root, 'switch', 'main');
    const b = board(root, 'main', { [root]: null });
    expect(b.cards.map((c) => [c.key, c.column, c.sentence, c.link, c.chips]))
      .toEqual([['A-1', 'ready', 'PR state unknown.', 'https://example.test/pull/41', []]]);
    expect(b.host).toBe('unknown');
  });

  describe('in a workspace', () => {
    let home: string;
    let ws: { ws: string; web: string; api: string; dir: string };
    const env = () => ({ ...process.env, ASF_HOME: home });

    beforeEach(() => {
      home = path.join(tmp, 'home');
      ws = makeWorkspace(tmp, home);
      write(ws.dir, 'work/K-1/plan.md', plan('K-1', 'building', 'repo: api\n'));
      write(ws.dir, 'work/W-1/plan.md', plan('W-1', 'approved', 'repo: web\n'));
      git(ws.api, 'branch', 'feat/K-1-x');
      write(path.join(ws.api, '.git'), 'asf-run-K-1.pid', String(process.pid)); // api's git common dir
    });

    it("a workspace project's cards show their repo and are read in it", () => {
      const cards = board(ws.ws, 'shop', {}, env()).cards;
      expect(cards.map((c) => [c.key, c.repo, c.live, c.column, c.sentence])).toEqual([
        ['K-1', 'api', true, 'building', 'Working on task 1 of 1.'],
        ['W-1', 'web', false, 'approved', 'Approved, not started.']]);
      expect(repoMains({ path: ws.ws, name: 'shop' }, env())).toEqual([ws.web, ws.api]);
    });

    it('a workspace repo that is gone fails only its own keys', () => {
      fs.renameSync(ws.api, path.join(ws.ws, 'api-moved'));
      const cards = board(ws.ws, 'shop', {}, env()).cards;
      expect(cards.map((c) => [c.key, c.repo, c.column, c.failed, c.sentence])).toEqual([
        ['K-1', 'api', 'needs', true, `repo api of project shop is at ${ws.api}, which does not exist; `
          + 'run asf link shop --repo api in its new place'],
        ['W-1', 'web', 'approved', false, 'Approved, not started.']]);
    });
  });
});
