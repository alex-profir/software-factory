/** `asf board`: the board, each key's drawer, its files, the specs and each project's settings over HTTP, for a
 * browser on this machine only. Every request needs the start token and a Host of this server's own; every route is
 * GET and reads, but the answer and settings routes (POST). The server writes <home>/board.json, which says where it
 * runs, the inbox files of the answers it takes, and, on a settings save, one file: a committed project's local
 * overrides (with info/exclude, so git ignores them) or a home project's config.yaml, committed in the home. It
 * starts `asf run` processes, and writes nothing else in a repo, a worktree or a project's files in the home. */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { ConfigError } from '../config.ts';
import { NotSetUp } from '../errors.ts';
import { git, type PR, prTableAsync, worktrees } from '../git.ts';
import { type InboxEntry, VERDICTS, readInbox, refuseInbox, removeInbox, writeInbox } from '../inbox.ts';
import { assetsDir } from '../kit.ts';
import { gatesEmpty, replaySeconds } from '../runner.ts';
import { type Changes, readSettings, saveSettings } from '../settings.ts';
import { isoLocal, logsDir, prepareRuns, processAlive, readActivity, runsDir } from '../status.ts';
import { findProject, type Project, projectForKey, readCopies, workFolder } from '../store.ts';
import { type Option, type Question, list, parsePlan, parseReview } from '../work.ts';
import { type Offer, offer } from './answers.ts';
import { fontStyle } from './fonts.ts';
import { Cache, type Card, type KeyState, LOST_SESSION_MS, type PrTables, type Reader, type Snapshot, counts, landed,
  repoMains, snapshot, timelineOf } from './model.ts';
import { BoardFileError, type Entry, readProjects } from './projects.ts';
import { type KeyRequirement, type SpecIndex, keyRequirements, specIndex, specText } from './specs.ts';

export interface BoardOptions {
  home: string;
  /** null: the first free of 4318 and the ten after it */
  port: number | null;
  open: boolean;
  pollPrs: boolean;
  env: NodeJS.ProcessEnv;
  /** where the search starts when `port` is null; for tests */
  firstPort?: number;
  /** starts `asf run <args>` in `cwd`, its output appended to `log`, and returns its process id, or null; for
   * tests. The default runs it detached, under `caffeinate -i` on a Mac. */
  startRun?: (cwd: string, args: string[], log: string) => number | null;
}

/** The port asked for, or every port tried, is taken. */
export class PortTaken extends Error {}

const FIRST_PORT = 4318;
const MORE_PORTS = 10;
const POLL_MS = 60_000;
const FILES = ['plan.md', 'questions.md', 'gates.md', 'gates.log', 'report.md', 'handoff.md'];
const RUN = 'run'; // the key's runner events, as JSON
const REVIEW_FILE = /^review-(\d+)\.md$/;
const JSON_TYPE = 'application/json';
const TEXT_TYPE = 'text/plain; charset=utf-8';
const HTML_TYPE = 'text/html; charset=utf-8';
const MAX_BODY = 64 * 1024;
const PAGE_TITLE = "<title>Alex's Software Factory</title>";
const MERGED = (key: string) => `${key} is merged; there is nothing left to answer`;
const CAFFEINATE = '/usr/bin/caffeinate';
const VERDICT_DOT: Record<string, string> = { 'no blocking findings': 'green', 'changes requested': 'amber' };

type Found = [string | Buffer, string] | null;

/** One open item as the drawer and the project view list it. */
interface Item {
  id: string;
  kind: string;
  title: string;
  blocks: number[];
  options: Option[];
  from: string;
  offer: Offer;
  sent: InboxEntry | null;
}

/** One answer of a batch, as the page sends it. */
interface Given { key: string; id: string; verdict: string; text: string; way: string }

/** What the server keeps per entry: its snapshot cache, and the Specs tab's index with each key's requirements
 * and the spec texts, kept while `at` holds. */
interface Slot {
  cache: Cache;
  specs: { at: string; index: SpecIndex; requirements: Map<string, KeyRequirement[]>; texts: Map<string, string | null> }
    | null;
}

export function boardJsonFile(home: string): string {
  return path.join(home, 'board.json');
}

function address(port: number, token: string): string {
  return `http://127.0.0.1:${port}/?t=${token}`;
}

const ANSWER_MS = 3000;

/** A board answers at `url`. One too busy to answer in time counts as running: something holds its port. */
function answers(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: ANSWER_MS }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => resolve(res.statusCode === 200 && body.includes(PAGE_TITLE)));
      res.on('error', () => resolve(false));
    });
    req.on('timeout', () => {
      resolve(true);
      req.destroy();
    });
    req.on('error', () => resolve(false));
  });
}

/** The address of the board <home>/board.json records, when it runs; null otherwise. A live process is not enough:
 * a board that was killed leaves the file, and its process id may belong to another program by now. */
export async function runningBoard(home: string): Promise<string | null> {
  try {
    const data = JSON.parse(fs.readFileSync(boardJsonFile(home), 'utf8')) as Record<string, unknown>;
    if (typeof data.port === 'number' && typeof data.token === 'string' && typeof data.pid === 'number'
      && processAlive(data.pid)) {
      const url = address(data.port, data.token);
      return await answers(url) ? url : null;
    }
  } catch { /* none, or not readable: no board runs */ }
  return null;
}

/** Opens `url` in the default browser, and never waits for it or fails. */
export function openUrl(url: string): void {
  try {
    const child = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true });
    child.on('error', () => { /* no opener: the address is printed */ });
    child.unref();
  } catch { /* no opener: the address is printed */ }
}

/** `file` is inside `root`, once both are resolved: a name that is a symlink out of its folder is not. */
function inside(root: string, file: string): boolean {
  try {
    return fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep);
  } catch {
    return false;
  }
}

/** The specs folder's files as [name, mtime, size]: what tells an edit to a home's specs. */
function folderStats(dir: string): string {
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return '[]';
  }
  return JSON.stringify(names.map((n) => {
    const st = fs.statSync(path.join(dir, n), { bigint: true, throwIfNoEntry: false });
    return st ? [n, String(st.mtimeNs), Number(st.size)] : [n];
  }));
}

/** The file a run the board starts for a key appends its output to: the day's log in the logs folder of the key's
 * project and repo (`kp`, `main`), the same folder `asf:dispatch` logs to. */
function runLogFile(kp: Project, main: string, now: Date): string {
  return path.join(logsDir(kp, main), `${isoLocal(now).slice(0, 10)}.log`);
}

/** Starts `asf run <args>` in `cwd` with the node and asf.mjs this process runs on, detached: closing the board
 * does not stop it. Its output is appended to `log`. */
function spawnRun(cwd: string, args: string[], log: string, env: NodeJS.ProcessEnv,
  onError: (message: string) => void): number | null {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.openSync(log, 'a');
  const asf = [process.execPath, process.argv[1], ...args];
  const [command, argv] = process.platform === 'darwin' && fs.existsSync(CAFFEINATE) ? [CAFFEINATE, ['-i', ...asf]]
    : [asf[0], asf.slice(1)];
  try {
    const child = spawn(command, argv, { cwd, env, detached: true, stdio: ['ignore', out, out] });
    child.on('error', (e) => onError(e.message));
    child.unref();
    return child.pid ?? null;
  } finally {
    fs.closeSync(out);
  }
}

/** The request's body as text; null when it is over 64 KiB or the request broke off. */
function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) resolve(null); // the rest is not read: the caller answers and drops the connection
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
    req.on('close', () => resolve(null));
  });
}

function sameToken(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The key's files the drawer has tabs for, each with a state dot. */
function fileList(state: KeyState, [read, names]: [Reader, string[]]): Array<{ name: string; state: string }> {
  const gate = state.gate.result === 'pass' ? 'green' : state.gate.result === 'fail' ? 'red' : 'grey';
  const out: Array<{ name: string; state: string }> = [];
  for (const name of FILES.filter((n) => names.includes(n))) {
    const dot = name === 'gates.md' || name === 'gates.log' ? gate
      : name === 'questions.md' ? (state.unsettled.length ? 'amber' : 'grey') : 'grey';
    out.push({ name, state: dot });
  }
  const rounds = names.map((n) => [REVIEW_FILE.exec(n), n] as const).filter(([m]) => m)
    .map(([m, n]) => [parseInt((m as RegExpExecArray)[1], 10), n] as const).sort((a, b) => a[0] - b[0]);
  for (const [, name] of rounds) {
    const verdict = parseReview(name, read(name) ?? '').verdict;
    out.push({ name, state: Object.hasOwn(VERDICT_DOT, verdict) ? VERDICT_DOT[verdict] : 'grey' });
  }
  if (state.runner.length) out.push({ name: RUN, state: 'grey' });
  return out;
}

function listen(server: http.Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (e: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (e.code === 'EADDRINUSE') resolve(false);
      else reject(e);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

/** Starts the board on 127.0.0.1 and records it in <home>/board.json. Rejects with PortTaken when the port asked
 * for is taken, or when no port is asked for and 4318 and the ten after it all are. */
export async function startBoard(opts: BoardOptions): Promise<{ url: string; port: number; close(): Promise<void> }> {
  const token = crypto.randomBytes(32).toString('hex');
  const slots = new Map<string, Slot>(); // by entry path
  // PR tables by repo main checkout, asked off the request path; `asked`: entries asked at least once
  const prs: PrTables = {};
  const asked = new Set<string>();
  const stop = new AbortController();
  let polling: Promise<void> | null = null;

  async function poll(): Promise<void> {
    let entries: Entry[];
    try {
      entries = readProjects(opts.home, opts.env);
    } catch {
      return; // board.yaml cannot be used: /api/board says so
    }
    for (const entry of entries) {
      for (const main of repoMains(entry, opts.env)) {
        let table: Record<string, PR> | null = null;
        try {
          const { cfg, repoName } = findProject(main, opts.env);
          table = await prTableAsync(cfg, main, opts.env, stop.signal, { before: prs[main] ?? null,
            branches: () => [...read(entry)[1].states.values()]
              .filter((s) => s.branch && !s.tidied && (repoName === null || s.repo === repoName)).map((s) => s.branch) });
        } catch { /* its config cannot be read: its cards say so */ }
        if (stop.signal.aborted) return;
        prs[main] = table;
      }
      asked.add(entry.path);
    }
  }

  function kick(): void {
    if (!opts.pollPrs || stop.signal.aborted || polling !== null) return;
    polling = poll().catch(() => { /* best effort: the next poll tries again */ }).finally(() => {
      polling = null;
    });
  }

  function slotOf(entry: Entry): Slot {
    let slot = slots.get(entry.path);
    if (slot === undefined) slots.set(entry.path, slot = { cache: new Cache(), specs: null });
    return slot;
  }

  function read(entry: Entry): [Slot, Snapshot] {
    const slot = slotOf(entry);
    const pending = opts.pollPrs && !asked.has(entry.path);
    return [slot, snapshot(entry, opts.pollPrs ? prs : null, slot.cache, pending, opts.env)];
  }

  function entryNamed(name: string): Entry | null {
    return readProjects(opts.home, opts.env).find((e) => e.name === name) ?? null;
  }

  /** Every entry's board in one: the cards in board.yaml's order, the headline over them all, and each project's
   * own headline for the page's filter. */
  function board(): unknown {
    const entries = readProjects(opts.home, opts.env); // read each time: `asf board add` shows without a restart
    for (const p of [...slots.keys()]) if (!entries.some((e) => e.path === p)) slots.delete(p);
    if (entries.some((e) => !asked.has(e.path))) kick();
    const projects: unknown[] = [];
    const cards: Card[] = [];
    const runs: unknown[] = [];
    const hosts = new Set<string>();
    let specQuestions = 0;
    for (const entry of entries) {
      const b = read(entry)[1];
      const snap = b.board;
      projects.push({ name: entry.name, path: entry.path, specs: b.project !== null && b.project.specsDir !== null,
        host: snap.host, counts: snap.counts, specQuestions: snap.specQuestions });
      cards.push(...snap.cards);
      runs.push(...snap.runs.map((r) => ({ project: entry.name, ...r })));
      specQuestions += snap.specQuestions;
      hosts.add(snap.host);
    }
    return { projects, cards, counts: counts(cards, specQuestions), specQuestions, runs,
      host: hosts.has('unknown') ? 'unknown' : hosts.has('pending') ? 'pending' : 'ok' };
  }

  /** The Specs tab's part of the slot, read again when the snapshot's stamp moves (refs, copies) or, in the home,
   * when a spec file changes; null for an entry that is not a project. */
  function specsOf(slot: Slot, snap: Snapshot): NonNullable<Slot['specs']> | null {
    const p = snap.project;
    if (p === null) return null;
    const at = JSON.stringify([snap.stamp, p.kind === 'private' && p.specsDir !== null ? folderStats(p.specsDir) : null]);
    if (slot.specs?.at !== at) {
      slot.specs = { at, index: specIndex(p, readCopies(p, { errors: {}, objects: slot.cache.objects })),
        requirements: new Map(), texts: new Map() };
    }
    return slot.specs;
  }

  function requirementsOf(slot: Slot, snap: Snapshot, key: string): KeyRequirement[] {
    const p = snap.project;
    const state = snap.states.get(key);
    const folder = snap.files.get(key);
    if (p === null || state === undefined || folder === undefined) return [];
    const plan = parsePlan('plan.md', folder[0]('plan.md') ?? '');
    if (!list(plan.header.specs ?? '').length) return [];
    const specs = specsOf(slot, snap) as NonNullable<Slot['specs']>;
    let found = specs.requirements.get(key);
    if (found === undefined) {
      found = keyRequirements(p, key, plan, state.branch || null, specs.index);
      specs.requirements.set(key, found);
    }
    return found;
  }

  /** The last lines of what the key's session is doing, from its repo's runs folder. */
  function activityOf(snap: Snapshot, key: string): string[] {
    if (snap.project === null) return [];
    try {
      const kp = projectForKey(snap.project, key);
      return readActivity(runsDir(kp, worktrees(kp.repo)[0].path), key);
    } catch {
      return [];
    }
  }

  /** What the answer routes need of a key: its state, project and runs folder; the reason, in a string, when the
   * key cannot be answered. Merged work cannot, unless `merged` allows it. `snap`: the entry's snapshot when the
   * caller has read it already. */
  function answering(entry: Entry, key: string, merged = false, snap = read(entry)[1]): { state: KeyState;
    kp: Project; main: string; runs: string; small: boolean } | string {
    const state = snap.states.get(key);
    if (snap.project === null || state === undefined) return `${key} is not a key of ${entry.name}`;
    if (!merged && landed(state)) return MERGED(key);
    try {
      const kp = projectForKey(snap.project, key);
      const main = worktrees(kp.repo)[0].path;
      const plan = parsePlan('plan.md', snap.files.get(key)?.[0]('plan.md') ?? '');
      return { state, kp, main, runs: runsDir(kp, main), small: plan.size === 'small' };
    } catch (e) {
      if (e instanceof NotSetUp) return e.message;
      throw e;
    }
  }

  /** The way the board recommends for the key's items, from whether the main checkout holds its branch (the one
   * checkout the runner always refuses) and its gates. */
  function offerFor(state: KeyState, kp: Project): Offer {
    const held = state.branch ? worktrees(kp.repo).find((w) => w.isMain && w.branch === state.branch) : undefined;
    let empty = false;
    try {
      empty = gatesEmpty(kp);
    } catch { /* its config cannot be read: the run says so */ }
    return offer({ key: state.key, status: state.status, heldBy: held?.path ?? null, gatesEmpty: empty });
  }

  /** The open items of a key, for the drawer and the project view: the ones that name the answer that raised them
   * (`from`) first, then file order. */
  function itemsFor(ctx: { state: KeyState; kp: Project }): Item[] {
    const way = offerFor(ctx.state, ctx.kp);
    const items = ctx.state.unsettled.map((q: Question) => ({ id: q.id, kind: q.kind, title: q.title, blocks: q.blocks,
      options: q.options, from: q.from, offer: way, sent: ctx.state.sent.find((e) => e.id === q.id) ?? null }));
    return [...items.filter((i) => i.from), ...items.filter((i) => !i.from)];
  }

  /** The drawer of a key the entry's board lists; null for any other name. */
  function drawer(entry: Entry, key: string): unknown {
    const [slot, snap] = read(entry);
    const card = snap.cards.get(key);
    if (card === undefined) return null;
    const state = snap.states.get(key);
    const folder = snap.files.get(key);
    let files: Array<{ name: string; state: string }> = [];
    if (snap.reports.has(key)) files = [{ name: 'report.md', state: 'grey' }];
    else if (state !== undefined && folder !== undefined) files = fileList(state, folder);
    let answerable = { ok: false, why: `${key} cannot be answered here` };
    let items: Item[] = [];
    const ctx = answering(entry, key, true);
    if (typeof ctx === 'string') {
      answerable = { ok: false, why: ctx };
    } else {
      answerable = landed(ctx.state) ? { ok: false, why: MERGED(key) } : { ok: true, why: '' };
      // merged work shows only the items with an answer sent, so Withdraw stays reachable
      items = itemsFor(ctx).filter((i) => answerable.ok || i.sent !== null);
    }
    return { card, repo: card.repo, events: timelineOf(snap, key, slot.cache), files, lost_session_ms: LOST_SESSION_MS,
      requirements: requirementsOf(slot, snap, key), activity: card.live ? activityOf(snap, key) : [], answerable,
      items };
  }

  type Reply = [number, unknown];
  const refused = (why: string): Reply => [409, { error: why }];
  const spawned = new Map<string, number>(); // entry path and key -> the process id of the run started for it

  /** A run could not start: every answer waiting for it says why, which gives the card Retry. */
  function startFailed(runs: string, key: string, message: string): void {
    try {
      refuseInbox(runs, key, `could not start asf run: ${message.trim().split('\n')[0]}`);
    } catch { /* the answer stays in the inbox either way */ }
  }

  /** Starts the run that takes the key's answers, unless a run holds the key already (it takes them at its next
   * boundary) or the one this board started for it is still alive (it records the next answer too); `again`
   * starts it regardless of that. The answer is in the inbox either way; a run that cannot start marks it refused. */
  function runFor(entry: Entry, ctx: { state: KeyState; kp: Project; main: string; runs: string },
    way: InboxEntry['way'], again = false): boolean {
    const { state, runs } = ctx;
    const at = JSON.stringify([entry.path, state.key]);
    if (state.live || state.inLiveRun) return false;
    if (!again && processAlive(spawned.get(at) ?? 0)) return false;
    const args = ['run', way === 'apply' ? '--apply' : '--answered', state.key];
    spawned.delete(at);
    try {
      const log = runLogFile(ctx.kp, ctx.main, new Date());
      const pid = opts.startRun ? opts.startRun(entry.path, args, log)
        : spawnRun(entry.path, args, log, opts.env, (message) => {
          spawned.delete(at);
          startFailed(runs, state.key, message);
        });
      if (pid !== null) spawned.set(at, pid);
      return true;
    } catch (e) {
      spawned.delete(at);
      startFailed(runs, state.key, e instanceof Error ? e.message : String(e));
      return false;
    }
  }

  /** Why an answer cannot be taken, or the open item it answers, with its words. Writes nothing. `others`: the
   * overturns of the key already waiting, counted against a small plan's 3 tasks (none, for the per-answer route). */
  function checkAnswer(ctx: { state: KeyState; small: boolean }, a: Omit<Given, 'key'>, others: number):
    { item: Question; text: string; way: InboxEntry['way'] } | string {
    const item = ctx.state.unsettled.find((q) => q.id === a.id);
    if (item === undefined) return `${a.id} is not open in ${ctx.state.key}`;
    if (!Object.hasOwn(VERDICTS, item.kind) || !VERDICTS[item.kind].includes(a.verdict)) {
      return `${a.id} is a ${item.kind}; it cannot be ${a.verdict}`;
    }
    const trimmed = a.text.trim();
    if (!trimmed && a.verdict !== 'confirmed') return `${a.verdict} needs the answer in words`;
    if (a.verdict === 'overturned' && ctx.small && ctx.state.total + others >= 3) { // the new task would grow it past 3
      return 'changing it grows a small plan past 3 tasks, which needs your approval: answer it in Claude Code '
        + 'with asf:answer';
    }
    if (a.way !== 'record' && a.way !== 'apply') return `the board sends answers to be recorded or applied, not ${a.way}`;
    return { item, text: trimmed, way: a.way };
  }

  /** Writes an answer the checks passed, replacing an earlier one to the same item. */
  function writeAnswer(ctx: { kp: Project; main: string; runs: string }, key: string,
    ok: { item: Question; text: string; way: InboxEntry['way'] }, verdict: string, now: Date): void {
    const name = git(['config', 'user.name'], ctx.kp.repo, false).replace(/\s+/g, ' ').trim() || 'owner';
    writeInbox(ctx.runs, key, { id: ok.item.id, verdict: verdict as InboxEntry['verdict'], text: ok.text, name,
      date: isoLocal(now).slice(0, 10), kind: ok.item.kind as InboxEntry['kind'], way: ok.way, sent: isoLocal(now) });
  }

  /** The owner's answer to one open item: written to the inbox, replacing an earlier one, and a run started for it. */
  function takeAnswer(project: string, key: string, text: string): Reply {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return [400, { error: 'bad request' }];
    }
    const { id, verdict, text: said, way } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    if (typeof id !== 'string' || typeof verdict !== 'string' || typeof said !== 'string' || typeof way !== 'string') {
      return [400, { error: 'bad request' }];
    }
    const entry = entryNamed(project);
    if (entry === null) return refused(`${project} is not a registered project`);
    const ctx = answering(entry, key);
    if (typeof ctx === 'string') return refused(ctx);
    const ok = checkAnswer(ctx, { id, verdict, text: said, way }, 0);
    if (typeof ok === 'string') return refused(ok);
    prepareRuns(ctx.kp, ctx.main);
    writeAnswer(ctx, key, ok, verdict, new Date());
    return [200, { ok: true, started: runFor(entry, ctx, ok.way) }];
  }

  /** The owner's answers to many items, of many keys, at once. Each is checked alone and one that fails is reported
   * and not written; every other is written, and one run is started for each key that has any. */
  function takeAnswers(project: string, text: string): Reply {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return [400, { error: 'bad request' }];
    }
    const given = typeof body === 'object' && body !== null ? (body as { answers?: unknown }).answers : undefined;
    const shaped = (a: unknown): a is Given => typeof a === 'object' && a !== null
      && ['key', 'id', 'verdict', 'text', 'way'].every((f) => typeof (a as Record<string, unknown>)[f] === 'string');
    if (!Array.isArray(given) || !given.every(shaped)) return [400, { error: 'bad request' }];
    const entry = entryNamed(project);
    if (entry === null) return refused(`${project} is not a registered project`);
    const now = new Date();
    const snap = read(entry)[1];
    const ctxs = new Map<string, ReturnType<typeof answering>>();
    const offers = new Map<string, Offer>(); // by key
    const overturns = new Map<string, Set<string>>(); // by key: the items whose overturn waits or was taken
    const ways = new Map<string, Set<string>>(); // by key: the ways its answers ask for
    for (const a of given) ways.set(a.key, (ways.get(a.key) ?? new Set()).add(a.way));
    const results: Array<{ key: string; id: string; ok: boolean; why?: string }> = [];
    const taken = new Map<string, InboxEntry['way']>(); // by key: the way of the answers written
    const prepared = new Set<string>();
    for (const a of given) {
      const fail = (why: string) => results.push({ key: a.key, id: a.id, ok: false, why });
      if (!ctxs.has(a.key)) ctxs.set(a.key, answering(entry, a.key, false, snap));
      const ctx = ctxs.get(a.key) as ReturnType<typeof answering>;
      if (typeof ctx === 'string') { fail(ctx); continue; }
      if (!offers.has(a.key)) offers.set(a.key, offerFor(ctx.state, ctx.kp));
      const way = offers.get(a.key) as Offer;
      if (way.recommended === 'claude') { fail(way.why); continue; }
      if ((ways.get(a.key) as Set<string>).size > 1) { fail('the answers of one card are applied one way'); continue; }
      let waiting = overturns.get(a.key);
      if (waiting === undefined) {
        waiting = new Set(readInbox(ctx.runs, a.key).filter((e) => e.verdict === 'overturned').map((e) => e.id));
        overturns.set(a.key, waiting);
      }
      // an answer to an item replaces the one waiting for it, so that one is not counted against it
      const ok = checkAnswer(ctx, a, waiting.size - (waiting.has(a.id) ? 1 : 0));
      if (typeof ok === 'string') { fail(ok); continue; }
      if (!prepared.has(a.key)) {
        prepareRuns(ctx.kp, ctx.main);
        prepared.add(a.key);
      }
      writeAnswer(ctx, a.key, ok, a.verdict, now);
      if (a.verdict === 'overturned') waiting.add(a.id);
      else waiting.delete(a.id);
      taken.set(a.key, ok.way);
      results.push({ key: a.key, id: a.id, ok: true });
    }
    const started: Record<string, boolean> = {};
    for (const [key, way] of taken) {
      started[key] = runFor(entry, ctxs.get(key) as Exclude<ReturnType<typeof answering>, string>, way);
    }
    return [200, { ok: true, results, started }];
  }

  /** What the project view lists: the cards of the entry's board that can be answered here and have open items, in
   * the board's order, and how many items are answered elsewhere (in the specs, and on merged work). Reads the
   * snapshot once and looks further (git) only at the cards that have open items and have not landed. */
  function projectQuestions(entry: Entry): unknown {
    const snap = read(entry)[1];
    const cards: unknown[] = [];
    let merged = 0;
    for (const [key, card] of snap.cards) {
      const state = key ? snap.states.get(key) : undefined;
      if (state === undefined || !state.unsettled.length) continue;
      if (landed(state)) {
        merged += state.unsettled.filter((q) => !state.sent.some((e) => e.id === q.id)).length;
        continue;
      }
      const ctx = answering(entry, key, false, snap);
      if (typeof ctx === 'string') continue;
      const items = itemsFor(ctx);
      if (items.length) cards.push({ key, card, answerable: { ok: true, why: '' }, items, offer: items[0].offer });
    }
    return { project: entry.name, cards, elsewhere: { specs: snap.specQuestions, merged } };
  }

  /** Retry drops `refused` from the item's answer and starts the run again (a waiting answer restarts it only when the
 * run the board started is gone); withdraw removes the answer. */
  function changeAnswer(project: string, key: string, id: string, what: string): Reply {
    const entry = entryNamed(project);
    if (entry === null) return refused(`${project} is not a registered project`);
    const ctx = answering(entry, key, what === 'withdraw');
    if (typeof ctx === 'string') return refused(ctx);
    const sent = readInbox(ctx.runs, key).find((e) => e.id === id);
    if (sent === undefined) return refused(`${id} has no answer waiting in ${key}`);
    if (what === 'withdraw') {
      removeInbox(ctx.runs, key, id);
    } else {
      const { refused: _why, ...again } = sent;
      writeInbox(ctx.runs, key, again);
      runFor(entry, ctx, sent.way, sent.refused !== undefined);
    }
    return [200, { ok: true }];
  }

  /** Why the project's settings cannot be saved now; '' when they can. A run watches the file a save writes, and
   * stops when it changes. */
  function blockedBy(entry: Entry): string {
    const snap = read(entry)[1];
    const inRun = snap.board.runs.filter((r) => r.alive)
      .flatMap((r) => (Array.isArray(r.data.keys) ? r.data.keys.map(String) : []));
    const held = [...snap.states.values()].filter((s) => s.live || s.inLiveRun).map((s) => s.key);
    const starting = [...spawned].filter(([at, pid]) => JSON.parse(at)[0] === entry.path && processAlive(pid))
      .map(([at]) => String(JSON.parse(at)[1]));
    const key = [...inRun, ...held, ...starting][0];
    return key === undefined ? '' : `a run is building ${key}; saving now would stop it`;
  }

  /** Why the project cannot be read, in one line. */
  function unreadable(e: unknown): string {
    if (e instanceof ConfigError || e instanceof NotSetUp) return e.message;
    throw e;
  }

  function settings(entry: Entry): Found {
    let view: Record<string, unknown>;
    try {
      const p = findProject(entry.path, opts.env);
      view = { ...readSettings(p), blocked: blockedBy(entry), error: '' };
    } catch (e) {
      view = { kind: '', file: '', fields: [], blocked: '', error: unreadable(e) };
    }
    return [JSON.stringify({ project: entry.name, ...view }), JSON_TYPE];
  }

  /** The owner's changes to a project's settings, saved together or not at all. */
  function takeSettings(project: string, text: string): Reply {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return [400, { error: 'bad request' }];
    }
    const changes = typeof body === 'object' && body !== null ? (body as { changes?: unknown }).changes : undefined;
    if (typeof changes !== 'object' || changes === null || Array.isArray(changes)
      || !Object.values(changes).every((v) => v === null || typeof v === 'string' || typeof v === 'number')) {
      return [400, { error: 'bad request' }];
    }
    const entry = entryNamed(project);
    if (entry === null) return refused(`${project} is not a registered project`);
    let p: Project;
    try {
      p = findProject(entry.path, opts.env);
    } catch (e) {
      return refused(unreadable(e));
    }
    const blocked = blockedBy(entry);
    if (blocked) return refused(blocked);
    const problems = saveSettings(p, changes as Changes);
    return problems.length ? refused(problems.join('\n')) : [200, { ok: true }];
  }

  /** One of the key's files from its best copy; null when the name is not one the drawer shows or the key has no
   * such file. A worktree's or the home's file must not resolve out of its folder. */
  function file(entry: Entry, key: string, name: string): Found {
    if (!FILES.includes(name) && name !== RUN && !REVIEW_FILE.test(name)) return null;
    const snap = read(entry)[1];
    const report = snap.reports.get(key);
    if (report !== undefined) {
      return name === 'report.md' && inside(path.dirname(report), report) ? [fs.readFileSync(report, 'utf8'), TEXT_TYPE]
        : null;
    }
    const state = snap.states.get(key);
    const folder = snap.files.get(key);
    if (snap.project === null || state === undefined || folder === undefined) return null;
    if (name === RUN) return state.runner.length ? [JSON.stringify(state.runner, null, 1), JSON_TYPE] : null;
    if (!folder[1].includes(name)) return null;
    if (!state.location.startsWith('branch:')) {
      const kp = projectForKey(snap.project, key);
      const dir = path.join(state.location, path.relative(kp.dataRoot, workFolder(kp, key)));
      if (!inside(dir, path.join(dir, name))) return null;
    }
    const text = folder[0](name);
    return text === null ? null : [text, TEXT_TYPE];
  }

  function specs(entry: Entry): Found {
    const [slot, snap] = read(entry);
    const found = specsOf(slot, snap);
    const index: SpecIndex = found?.index ?? { enabled: false, error: snap.board.cards[0]?.sentence ?? 'not a project',
      base: null, baseCommit: null, areas: [], questions: [] };
    return [JSON.stringify(index), JSON_TYPE];
  }

  function spec(entry: Entry, name: string): Found {
    const [slot, snap] = read(entry);
    const found = specsOf(slot, snap);
    const p = snap.project;
    if (found === null || p === null || p.specsDir === null) return null;
    if (!found.texts.has(name)) {
      let text = specText(p, name);
      if (text !== null && p.kind === 'private' && !inside(p.specsDir, path.join(p.specsDir, name))) text = null;
      found.texts.set(name, text);
    }
    const text = found.texts.get(name) ?? null;
    return text === null ? null : [text, TEXT_TYPE];
  }

  /** The page, with its fonts put where it asks for them. */
  function page(): string {
    const assets = assetsDir();
    return fs.readFileSync(path.join(assets, 'board.html'), 'utf8').replace('<!-- fonts -->', () => fontStyle(assets));
  }

  function route(pathname: string): Found {
    if (pathname === '/') return [page(), HTML_TYPE];
    let parts: string[];
    try {
      parts = pathname.split('/').slice(1).map(decodeURIComponent);
    } catch {
      return null; // a malformed escape
    }
    if (parts[0] !== 'api') return null;
    const [, what, project, a, b] = parts;
    if (parts.length === 2 && what === 'board') return [JSON.stringify(board()), JSON_TYPE];
    const entry = parts.length >= 3 ? entryNamed(project) : null;
    if (entry === null) return null;
    if (parts.length === 4 && what === 'key') {
      const data = drawer(entry, a);
      return data === null ? null : [JSON.stringify(data), JSON_TYPE];
    }
    if (parts.length === 5 && what === 'file') return file(entry, a, b);
    if (parts.length === 3 && what === 'specs') return specs(entry);
    if (parts.length === 3 && what === 'settings') return settings(entry);
    if (parts.length === 3 && what === 'questions') return [JSON.stringify(projectQuestions(entry)), JSON_TYPE];
    if (parts.length === 4 && what === 'spec') return spec(entry, a);
    return null;
  }

  function send(req: http.IncomingMessage, res: http.ServerResponse, code: number, body: string | Buffer,
    type: string): void {
    const data = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    const headers: Record<string, string | number> = { 'Content-Type': type, 'Content-Length': data.length,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'" };
    if (code === 405) headers.Allow = 'GET';
    res.writeHead(code, headers);
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  function fail(req: http.IncomingMessage, res: http.ServerResponse, code: number, message: string): void {
    send(req, res, code, JSON.stringify({ error: message }), JSON_TYPE);
  }

  /** One request that failed past its guards: one line of JSON, never a stack trace. */
  function crash(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, e: unknown): void {
    if (e instanceof BoardFileError) {
      fail(req, res, 500, e.message);
      return;
    }
    const message = e instanceof Error ? `${e.name}: ${(e.message.trim().split('\n')[0] ?? '')}` : String(e);
    process.stderr.write(`asf board: ${pathname}: ${message}\n`);
    fail(req, res, 500, message);
  }

  /** The routes that write: POST /api/settings/<project>, POST /api/answers/<project>, POST
   * /api/answer/<project>/<key>, and its <id>/retry and <id>/withdraw. Any other POST is a 405. */
  async function post(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> {
    let parts: string[] = [];
    try {
      parts = pathname.split('/').slice(1).map(decodeURIComponent);
    } catch { /* a malformed escape matches no route */ }
    const [api, what, project, key, id, change] = parts;
    const own = api === 'api' && (((what === 'answers' || what === 'settings') && parts.length === 3)
      || (what === 'answer' && (parts.length === 4
      || (parts.length === 6 && (change === 'retry' || change === 'withdraw')))));
    if (!own) {
      req.resume();
      fail(req, res, 405, 'read-only: GET only');
      return;
    }
    try {
      let reply: Reply;
      if (parts.length === 6) {
        req.resume();
        reply = changeAnswer(project, key, id, change);
      } else {
        const text = await readBody(req);
        if (text === null) { // too big: answer, then drop the connection instead of reading the rest
          fail(req, res, 400, 'bad request');
          res.once('finish', () => req.destroy());
          return;
        }
        reply = what === 'settings' ? takeSettings(project, text)
          : what === 'answers' ? takeAnswers(project, text) : takeAnswer(project, key, text);
      }
      send(req, res, reply[0], JSON.stringify(reply[1]), JSON_TYPE);
    } catch (e) {
      crash(req, res, pathname, e);
    }
  }

  function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const host = req.headers.host ?? '';
    const port = req.socket.localPort;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      fail(req, res, 403, 'this server answers only 127.0.0.1 and localhost'); // a page elsewhere (DNS rebinding)
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${host}`);
    } catch {
      fail(req, res, 404, 'not found');
      return;
    }
    const given = url.pathname === '/' ? url.searchParams.get('t') : req.headers['x-asf-token'];
    if (typeof given !== 'string' || !sameToken(given, token)) {
      fail(req, res, 403, 'missing or wrong token; open the address asf board printed');
      return;
    }
    if (req.method === 'POST') {
      void post(req, res, url.pathname);
      return;
    }
    if (req.method !== 'GET') {
      fail(req, res, 405, 'read-only: GET only');
      return;
    }
    let found: Found;
    try {
      found = route(url.pathname);
    } catch (e) {
      crash(req, res, url.pathname, e);
      return;
    }
    if (found === null) fail(req, res, 404, 'not found');
    else send(req, res, 200, found[0], found[1]);
  }

  let server: http.Server | null = null;
  const tries = opts.port !== null ? [opts.port]
    : Array.from({ length: MORE_PORTS + 1 }, (_, i) => (opts.firstPort ?? FIRST_PORT) + i);
  for (const n of tries) {
    const s = http.createServer(handle);
    if (await listen(s, n)) {
      server = s;
      break;
    }
  }
  if (server === null) {
    throw new PortTaken(opts.port !== null ? `port ${opts.port} is in use`
      : `ports ${tries[0]} to ${tries[tries.length - 1]} are in use; pass --port <n>`);
  }
  server.on('error', (e) => { process.stderr.write(`asf board: server error: ${e.message}\n`); });
  const port = (server.address() as AddressInfo).port;
  const url = address(port, token);
  fs.mkdirSync(opts.home, { recursive: true });
  const record = boardJsonFile(opts.home);
  const tmp = `${record}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ port, token, pid: process.pid }) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, record);

  const pollMs = (replaySeconds(opts.env, 'ASF_REPLAY_POLL_S') ?? POLL_MS / 1000) * 1000;
  const timer = opts.pollPrs ? setInterval(kick, pollMs) : null;
  kick();
  if (opts.open) openUrl(url);

  const live = server;
  return {
    url,
    port,
    async close() {
      stop.abort();
      if (timer !== null) clearInterval(timer);
      try { // forget this board, unless another has recorded itself since
        if (JSON.parse(fs.readFileSync(record, 'utf8')).token === token) fs.rmSync(record, { force: true });
      } catch { /* gone already */ }
      await new Promise<void>((resolve) => {
        live.close(() => resolve());
        live.closeAllConnections();
      });
      await polling;
    },
  };
}
