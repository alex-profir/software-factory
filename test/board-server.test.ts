import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BoardOptions, boardJsonFile, runningBoard, startBoard } from '../src/board/server.ts';
import { readInbox, writeInbox } from '../src/inbox.ts';
import type { Option } from '../src/work.ts';
import { appendActivity, runsDir } from '../src/status.ts';
import { findProject } from '../src/store.ts';
import { commit, fakeGh, git, makeRepo, makeWorkspace, tmpdir, write } from './helpers.ts';

const PLAN = '# K-1 Work\nstatus: building\nsize: normal\nbranch: feat/K-1-x\nspecs: BILL-001\n\n## Tasks\n'
  + '- [ ] 1. Task 1\n';
const BILLING = '# Billing\n\n### BILL-001 Refunds\nA refund returns the whole payment.\n';

interface Reply { status: number; body: string }

function request(port: number, target: string,
  o: { token?: string; host?: string; method?: string; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: o.host ?? `127.0.0.1:${port}` };
    if (o.token !== undefined) headers['X-Asf-Token'] = o.token;
    const req = http.request({ host: '127.0.0.1', port, path: target, method: o.method ?? 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}

/** Holds `port` on 127.0.0.1 until closed. */
function hold(port: number): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

describe('the board server', () => {
  let tmp: string;
  let home: string;
  let root: string;
  let closers: Array<() => Promise<void>>;
  let board: { url: string; port: number; close(): Promise<void> };
  let token: string;
  let started: Array<[string, string[]]>; // the runs the board would have started
  let launch: (cwd: string, args: string[], log: string) => number | null;

  const options = (o: Partial<BoardOptions> & { firstPort?: number } = {}) =>
    ({ home, port: 0, open: false, pollPrs: false, env: { ...process.env, ASF_HOME: home },
      startRun: (cwd: string, args: string[], log: string) => launch(cwd, args, log), ...o });
  const start = async (o: Partial<BoardOptions> & { firstPort?: number } = {}) => {
    const b = await startBoard(options(o));
    closers.push(() => b.close());
    return b;
  };
  const get = (target: string, o: { token?: string; host?: string; method?: string; body?: string } = {}) =>
    request(board.port, target, { token, ...o });
  const json = async (target: string) => {
    const r = await get(target);
    expect(r.status).toBe(200);
    return JSON.parse(r.body);
  };

  beforeEach(async () => {
    closers = [];
    started = [];
    launch = (cwd, args) => { started.push([cwd, args]); return process.pid; }; // a run that is still alive
    tmp = tmpdir();
    home = path.join(tmp, 'home');
    root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  provider: none\n'); // never asks a real host
    write(root, 'specs/billing.md', BILLING);
    write(root, 'specs/_questions.md', '# Spec questions\n\n## Q1 · question · open\nWho may refund?\n');
    commit(root, 'Add config and specs');
    git(root, 'switch', '-c', 'feat/K-1-x');
    write(root, 'work/K-1/plan.md', PLAN);
    write(root, 'work/K-1/secrets.txt', 'not for the page\n');
    commit(root, 'Draft K-1');
    git(root, 'switch', 'main');
    write(home, 'board.yaml', `projects:\n  - path: ${JSON.stringify(root)}\n`);
    board = await start();
    token = new URL(board.url).searchParams.get('t') as string;
  });

  afterEach(async () => {
    for (const close of closers.reverse()) await close();
  });

  it("does not save a home project's config while a run is going", async () => {
    const w = makeWorkspace(tmp, home);
    write(w.dir, 'work/W-1/plan.md', '# W-1 Work\nstatus: building\nrepo: web\nbranch: feat/W-1-x\n\n## Tasks\n- [ ] 1. T\n');
    const env = { ...process.env, ASF_HOME: home };
    write(runsDir(findProject(w.web, env), w.web), 'run-1.json', JSON.stringify({ pid: process.pid, keys: ['W-1'] }));
    write(home, 'board.yaml', `projects:\n  - path: ${JSON.stringify(w.ws)}\n`);
    const before = fs.readFileSync(path.join(w.dir, 'config.yaml'), 'utf8');
    const r = await get('/api/settings/shop', { method: 'POST', body: JSON.stringify({ changes: { 'loop.max_sessions': 3 } }) });
    expect(r.status).toBe(409);
    expect(JSON.parse(r.body).error).toBe('a run is building W-1; saving now would stop it');
    expect(fs.readFileSync(path.join(w.dir, 'config.yaml'), 'utf8')).toBe(before);
  });

  it('a request without the token or with a foreign Host gets 403', async () => {
    expect((await get('/api/board', { token: undefined })).status).toBe(403);
    expect((await get('/api/board', { host: `evil.example:${board.port}` })).status).toBe(403);
    expect((await get('/?t=wrong', { token: undefined })).status).toBe(403);
    expect((await get(`/?t=${token}`, { token: undefined })).status).toBe(200);
    expect((await get('/api/board', { host: `localhost:${board.port}` })).status).toBe(200);
    expect((await get('/api/board', { method: 'POST' })).status).toBe(405);
    const body = JSON.stringify({ id: 'Q1', verdict: 'answered', text: 'refuse', way: 'record' });
    expect((await get('/api/answer/main/K-1', { method: 'POST', body, token: undefined })).status).toBe(403);
    expect((await get('/api/answer/main/K-1', { method: 'POST', body, host: `evil.example:${board.port}` })).status)
      .toBe(403);
  });

  it('serves the page with its three font families inside it', async () => {
    const r = await get(`/?t=${token}`, { token: undefined });
    for (const family of ['Space Grotesk', 'Schibsted Grotesk', 'JetBrains Mono']) {
      expect(r.body).toContain(`@font-face{font-family:"${family}"`);
    }
    expect(r.body).not.toContain('<!-- fonts -->');
  });

  /** K-1 with an open Q1 on its branch. */
  const ask = () => {
    git(root, 'switch', 'feat/K-1-x');
    write(root, 'work/K-1/questions.md', '## Q1 · question · open\nblocks: 1\nMay a refund pass 30 days?\n'
      + '1. refuse (recommended)\n2. allow\n');
    commit(root, 'K-1 asks');
    git(root, 'switch', 'main');
    return runsDir(findProject(root), root);
  };
  const post = (target: string, o: object | string = {}) =>
    get(target, { method: 'POST', body: typeof o === 'string' ? o : JSON.stringify(o) });

  it('sending an answer writes the inbox and starts one run; a refused or bad send writes nothing', async () => {
    const runs = ask();
    const send = (o: object | string) => post('/api/answer/main/K-1', o);

    const first = await send({ id: 'Q1', verdict: 'answered', text: 'refuse', way: 'record' });
    expect([first.status, JSON.parse(first.body)]).toEqual([200, { ok: true, started: true }]);
    expect(started).toEqual([[root, ['run', '--answered', 'K-1']]]);
    expect(readInbox(runs, 'K-1').map((e) => [e.id, e.verdict, e.text, e.way, e.kind])).toEqual([
      ['Q1', 'answered', 'refuse', 'record', 'question']]);

    await send({ id: 'Q1', verdict: 'answered', text: 'allow', way: 'record' });
    expect(readInbox(runs, 'K-1').map((e) => e.text)).toEqual(['allow']);
    expect(started).toHaveLength(1); // the run started for the first send is alive and takes the second

    const empty = await send({ id: 'Q1', verdict: 'answered', text: '  ', way: 'record' });
    const kept = await send({ id: 'Q1', verdict: 'confirmed', text: '', way: 'record' });
    expect([empty.status, kept.status]).toEqual([409, 409]);
    const settled = await send({ id: 'Q9', verdict: 'answered', text: 'x', way: 'record' });
    const big = await send(JSON.stringify({ id: 'Q1', verdict: 'answered', text: 'x'.repeat(70_000), way: 'record' }));
    expect([settled.status, big.status, JSON.parse(big.body)]).toEqual([409, 400, { error: 'bad request' }]);
    expect(readInbox(runs, 'K-1').map((e) => e.text)).toEqual(['allow']);
  });

  it('an answer sent after the run it started has exited starts a run again', async () => {
    ask();
    launch = (cwd, args) => { started.push([cwd, args]); return 2 ** 22; }; // no such process: it has exited
    const send = (text: string) => post('/api/answer/main/K-1', { id: 'Q1', verdict: 'answered', text, way: 'record' });
    expect(JSON.parse((await send('refuse')).body).started).toBe(true);
    expect(JSON.parse((await send('allow')).body).started).toBe(true);
    expect(started).toHaveLength(2);
  });

  it("the drawer lists the open items with their options, the recommended way and the answer sent", async () => {
    const runs = ask();
    await post('/api/answer/main/K-1', { id: 'Q1', verdict: 'answered', text: 'refuse', way: 'record' });
    const d = await json('/api/key/main/K-1');
    expect(d.answerable).toEqual({ ok: true, why: '' });
    expect(d.items.map((i: { id: string; kind: string; title: string; blocks: number[]; options: Option[];
      offer: { recommended: string }; sent: { text: string; way: string } | null }) =>
      [i.id, i.kind, i.title, i.blocks, i.options, i.offer.recommended, i.sent?.text, i.sent?.way])).toEqual([
      ['Q1', 'question', 'May a refund pass 30 days?', [1],
      [{ label: 'refuse', explanation: '', recommended: true }, { label: 'allow', explanation: '', recommended: false }],
      'record', 'refuse', 'record']]);
    expect(readInbox(runs, 'K-1')).toHaveLength(1);
  });

  it('refuses to overturn an assumption on a small plan that has 3 tasks, and still takes a keep', async () => {
    git(root, 'switch', 'feat/K-1-x');
    write(root, 'work/K-1/plan.md', PLAN.replace('size: normal', 'size: small')
      + '- [ ] 2. Task 2\n- [ ] 3. Task 3\n');
    write(root, 'work/K-1/questions.md', '## Q1 · assumption · open\nblocks:\nNotes are plain text.\n');
    commit(root, 'K-1 assumes');
    git(root, 'switch', 'main');
    const runs = runsDir(findProject(root), root);
    const over = await post('/api/answer/main/K-1', { id: 'Q1', verdict: 'overturned', text: 'markdown', way: 'record' });
    expect([over.status, JSON.parse(over.body).error]).toEqual([409, 'changing it grows a small plan past 3 tasks, '
      + 'which needs your approval: answer it in Claude Code with asf:answer']);
    expect(readInbox(runs, 'K-1')).toEqual([]);
    expect((await post('/api/answer/main/K-1', { id: 'Q1', verdict: 'confirmed', text: '', way: 'record' })).status)
      .toBe(200);
  });

  /** A work folder on a new branch cut from main, with the given plan and questions.md. */
  const branchWith = (key: string, branch: string, plan: string, questions: string) => {
    git(root, 'switch', '-c', branch, 'main');
    write(root, `work/${key}/plan.md`, plan);
    write(root, `work/${key}/questions.md`, questions);
    commit(root, `${key} asks`);
    git(root, 'switch', 'main');
  };

  it('a batch writes the good answers, refuses the rest one by one, and starts one run per card', async () => {
    const runs = ask();
    branchWith('K-2', 'feat/K-2-x', PLAN.replaceAll('K-1', 'K-2').replace('size: normal', 'size: small')
      + '- [ ] 2. Task 2\n',
    '## Q1 · assumption · open\nblocks:\nNotes are plain text.\n\n## Q2 · assumption · open\nblocks:\nNotes are short.\n');
    const r = await post('/api/answers/main', { answers: [
      { key: 'K-1', id: 'Q1', verdict: 'answered', text: 'refuse', way: 'record' },
      { key: 'K-2', id: 'Q1', verdict: 'overturned', text: 'markdown', way: 'record' }, // 2 tasks + 1 = 3: allowed
      { key: 'K-2', id: 'Q2', verdict: 'overturned', text: 'html', way: 'record' }, // would be the 4th task
      { key: 'K-1', id: 'Q9', verdict: 'answered', text: 'x', way: 'record' }, // not open
    ] });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, started: { 'K-1': true, 'K-2': true }, results: [
      { key: 'K-1', id: 'Q1', ok: true },
      { key: 'K-2', id: 'Q1', ok: true },
      { key: 'K-2', id: 'Q2', ok: false, why: 'changing it grows a small plan past 3 tasks, which needs your approval: '
        + 'answer it in Claude Code with asf:answer' },
      { key: 'K-1', id: 'Q9', ok: false, why: 'Q9 is not open in K-1' },
    ] });
    expect(readInbox(runs, 'K-1').map((e) => e.id)).toEqual(['Q1']);
    expect(readInbox(runs, 'K-2').map((e) => e.id)).toEqual(['Q1']);
    expect(started).toEqual([[root, ['run', '--answered', 'K-1']], [root, ['run', '--answered', 'K-2']]]);
  });

  it("a batch's overturn replaces the one waiting for the same item, and counts the waiting one against another", async () => {
    branchWith('K-2', 'feat/K-2-x', PLAN.replaceAll('K-1', 'K-2').replace('size: normal', 'size: small')
      + '- [ ] 2. Task 2\n',
    '## Q1 · assumption · open\nblocks:\nNotes are plain text.\n\n## Q2 · assumption · open\nblocks:\nNotes are short.\n');
    const runs = runsDir(findProject(root), root);
    writeInbox(runs, 'K-2', { id: 'Q1', verdict: 'overturned', text: 'markdown', name: 'A', date: '2026-11-24',
      kind: 'assumption', way: 'record', sent: '2026-11-24T10:00:00+00:00' }); // 2 tasks + this one = 3
    const r = await post('/api/answers/main', { answers: [
      { key: 'K-2', id: 'Q1', verdict: 'overturned', text: 'rich text', way: 'record' }, // replaces it: still 3
      { key: 'K-2', id: 'Q2', verdict: 'overturned', text: 'html', way: 'record' }, // would be the 4th task
    ] });
    expect(JSON.parse(r.body).results).toEqual([
      { key: 'K-2', id: 'Q1', ok: true },
      { key: 'K-2', id: 'Q2', ok: false, why: 'changing it grows a small plan past 3 tasks, which needs your approval: '
        + 'answer it in Claude Code with asf:answer' },
    ]);
    expect(readInbox(runs, 'K-2').map((e) => [e.id, e.text])).toEqual([['Q1', 'rich text']]);
  });

  it('the project questions list answerable cards with follow-ups first and count what is answered elsewhere', async () => {
    git(root, 'switch', 'feat/K-1-x');
    write(root, 'work/K-1/questions.md', '## Q1 · question · open\nblocks: 1\nMay a refund pass 30 days?\n'
      + '1. refuse (recommended)\n2. allow\n\n## Q2 · question · open\nfrom: Q1\nWho signs a late refund?\n');
    commit(root, 'K-1 asks twice');
    git(root, 'switch', 'main');
    git(root, 'switch', '-c', 'feat/K-3-z');
    write(root, 'work/K-3/plan.md', PLAN.replaceAll('K-1', 'K-3').replace('status: building', 'status: done')
      .replace('feat/K-3-x', 'feat/K-3-z').replace('- [ ]', '- [x]'));
    write(root, 'work/K-3/questions.md', '## Q1 · question · open\nblocks:\nOld loose end.\n');
    commit(root, 'K-3 done');
    git(root, 'switch', 'main');
    git(root, 'merge', '--no-ff', '-m', 'Merge K-3', 'feat/K-3-z');
    const q = await json('/api/questions/main');
    expect(q.cards.map((c: { key: string; items: Array<{ id: string }> }) => [c.key, c.items.map((i) => i.id)]))
      .toEqual([['K-1', ['Q2', 'Q1']]]);
    expect(q.elsewhere).toEqual({ specs: 1, merged: 1 });
  });

  it('a run that cannot start leaves the answer refused, with the reason', async () => {
    const runs = ask();
    launch = () => { throw new Error('spawn node ENOENT'); };
    const r = await post('/api/answer/main/K-1', { id: 'Q1', verdict: 'answered', text: 'refuse', way: 'record' });
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { ok: true, started: false }]);
    expect(readInbox(runs, 'K-1').map((e) => [e.text, e.refused])).toEqual([
      ['refuse', 'could not start asf run: spawn node ENOENT']]);
  });

  it("a workspace project's answer starts its run from the workspace folder, logging in the home", async () => {
    const ws = makeWorkspace(tmp, home);
    write(ws.dir, 'work/K-1/plan.md', PLAN.replace('status: building', 'status: parked')
      .replace('specs: BILL-001', 'repo: api').replace('- [ ] 1. Task 1', '- [ ] 1. BLOCKED → Q1: Task 1'));
    write(ws.dir, 'work/K-1/questions.md', '## Q1 · question · open\nblocks: 1\nMay a refund pass 30 days?\n');
    write(home, 'board.yaml', `projects:\n  - path: ${JSON.stringify(ws.ws)}\n`);
    const logs: string[] = [];
    launch = (cwd, args, log) => { started.push([cwd, args]); logs.push(log); return process.pid; };
    const r = await post('/api/answer/shop/K-1', { id: 'Q1', verdict: 'answered', text: 'refuse', way: 'record' });
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { ok: true, started: true }]);
    expect(started).toEqual([[ws.ws, ['run', '--answered', 'K-1']]]);
    expect(path.dirname(logs[0])).toBe(path.join(ws.dir, 'runs', 'logs'));
    expect(path.basename(logs[0])).toMatch(/^\d{4}-\d{2}-\d{2}\.log$/);
  });

  it('retry clears the refusal and starts the run; withdraw removes the answer', async () => {
    const runs = ask();
    const entry = { id: 'Q1', verdict: 'answered' as const, text: 'refuse', name: 'A', date: '2026-11-24',
      kind: 'question' as const, way: 'apply' as const, sent: '2026-11-24T10:00:00+00:00' };
    writeInbox(runs, 'K-1', { ...entry, refused: 'K-1 is checked out in /x' });
    expect((await post('/api/answer/main/K-1/Q1/retry')).status).toBe(200);
    expect(started).toEqual([[root, ['run', '--apply', 'K-1']]]);
    expect(readInbox(runs, 'K-1')).toEqual([entry]);
    expect((await post('/api/answer/main/K-1/Q1/withdraw')).status).toBe(200);
    expect(readInbox(runs, 'K-1')).toEqual([]);
  });

  it('Retry on a waiting answer starts no second run while the one the board started is alive', async () => {
    const runs = ask();
    await post('/api/answer/main/K-1', { id: 'Q1', verdict: 'answered', text: 'refuse', way: 'record' });
    expect((await post('/api/answer/main/K-1/Q1/retry')).status).toBe(200);
    expect(started).toHaveLength(1);
    expect(readInbox(runs, 'K-1').map((e) => e.refused)).toEqual([undefined]);
  });

  it("only the key's own files are served, from the worktree that has them", async () => {
    const wt = path.join(tmp, 'wt');
    git(root, 'worktree', 'add', wt, 'feat/K-1-x');
    write(wt, 'work/K-1/plan.md', PLAN.replace('K-1 Work', 'K-1 Work in the worktree')); // uncommitted
    const r = await get('/api/file/main/K-1/plan.md');
    expect([r.status, r.body.split('\n')[0]]).toEqual([200, '# K-1 Work in the worktree']);
  });

  it('a file is served from the branch when no worktree has it', async () => {
    const r = await get('/api/file/main/K-1/plan.md'); // feat/K-1-x has no worktree; main is checked out
    expect([r.status, r.body.split('\n')[0]]).toEqual([200, '# K-1 Work']);
  });

  it('file and spec routes cannot leave their folder', async () => {
    expect((await get('/api/spec/main/billing.md')).status).toBe(200);
    for (const target of ['/api/file/main/K-1/..%2F..%2Fasf.config.yaml', '/api/file/main/K-1/secrets.txt',
      '/api/spec/main/..%2Fasf.config.yaml', '/api/spec/main/_questions.md']) {
      expect([target, (await get(target)).status]).toEqual([target, 404]);
    }
  });

  it("a live key's drawer has its files, requirements and what its session is doing", async () => {
    write(path.join(root, '.git'), 'asf-run-K-1.pid', String(process.pid)); // a live run of K-1
    appendActivity(runsDir(findProject(root), root), 'K-1', new Date(2026, 10, 24, 10, 5), 'Edit src/refund.ts');
    const d = await json('/api/key/main/K-1');
    expect([d.card.key, d.card.live, d.repo, d.files, d.activity, d.lost_session_ms]).toEqual([
      'K-1', true, null, [{ name: 'plan.md', state: 'grey' }], ['10:05 Edit src/refund.ts'], 3 * 60 * 60 * 1000]);
    expect(d.requirements).toEqual([{ id: 'BILL-001', title: 'Refunds', from: 'branch', isNew: false,
      text: '### BILL-001 Refunds\nA refund returns the whole payment.' }]);
  });

  it('a project that cannot be read is one card and the rest still serve', async () => {
    const broken = path.join(tmp, 'broken'); // a config, but no git repo: reading its copies fails
    write(broken, 'asf.config.yaml', 'version: 1\n');
    write(home, 'board.yaml', `projects:\n  - path: ${JSON.stringify(root)}\n  - path: ${JSON.stringify(broken)}\n`);
    const b = await json('/api/board');
    expect(b.cards.map((c: { project: string; key: string; column: string; failed: boolean }) =>
      [c.project, c.key, c.column, c.failed])).toEqual([['main', 'K-1', 'building', false],
      ['broken', '', 'needs', true]]);
    const d = await json('/api/key/broken/');
    expect([d.card.failed, d.files, d.events, d.requirements, d.activity]).toEqual([true, [], [], [], []]);
  });

  it('the page requests nothing but its own server', async () => {
    const r = await get(`/?t=${token}`);
    expect(r.status).toBe(200);
    expect(r.body.match(/https?:\/\/[^\s"'<>)]*/g) ?? []).toEqual([]);
    expect(r.body.match(/<script[^>]*\ssrc\s*=|<link[^>]*\shref\s*=|@import/gi) ?? []).toEqual([]);
    expect(r.body).toContain('/api/board');
    expect(r.body).toContain('X-Asf-Token');
  });

  it('a taken port is skipped unless one was asked for', async () => {
    let held = await hold(0);
    while ((held.address() as net.AddressInfo).port > 65000) { // leave room for the ten ports after it
      held.close();
      held = await hold(0);
    }
    const kept = held;
    closers.push(() => new Promise((resolve) => kept.close(() => resolve())));
    const n = (held.address() as net.AddressInfo).port;
    const moved = await start({ port: null, firstPort: n });
    expect(moved.port).toBeGreaterThan(n);
    expect(moved.port).toBeLessThanOrEqual(n + 10);
    await expect(startBoard(options({ port: n }))).rejects.toThrow(`port ${n} is in use`);
  });

  it('a board.json left by a killed board is not a running board, even when its process id is in use', async () => {
    expect(await runningBoard(home)).toBe(board.url);
    const other = http.createServer((_req, res) => res.end('hello')); // another program has the port now
    await new Promise<void>((resolve) => { other.listen(0, '127.0.0.1', resolve); });
    closers.push(() => new Promise((resolve) => { other.close(() => resolve()); }));
    const record = { token, pid: process.pid, port: (other.address() as net.AddressInfo).port };
    fs.writeFileSync(boardJsonFile(home), JSON.stringify(record));
    expect(await runningBoard(home)).toBeNull();
  });

  it("the git host's PRs reach the cards without a request waiting on them", async () => {
    fakeGh(tmp);
    vi.stubEnv('FAKE_GH_PRS', JSON.stringify([{ headRefName: 'feat/K-1-x', number: 41, state: 'OPEN', isDraft: false,
      url: 'https://example.test/pull/41', reviewDecision: '', statusCheckRollup: [], createdAt: '2026-11-24T09:00:00Z',
      mergedAt: null, closedAt: null }]));
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  provider: github\n'); // the working tree's config
    board = await start({ pollPrs: true });
    token = new URL(board.url).searchParams.get('t') as string;
    let b = await json('/api/board');
    for (let i = 0; i < 100 && b.host !== 'ok'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      b = await json('/api/board');
    }
    expect([b.host, b.cards[0].link]).toEqual(['ok', 'https://example.test/pull/41']);
  });
});
