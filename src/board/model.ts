/** The board: for each key, its column, the sentence and next step on its card, and its chips. Red ("needs")
 * is only for work that will not move until the owner acts; what could use the owner without blocking gets an
 * amber chip in its own column. Local and read-only.
 *
 * Each project is read once per change, not once per request: `snapshot` checks a cheap stamp (the refs, the
 * worktrees, the work folders' file times, the runner's files, the PR tables) and answers the last read while
 * it holds, and every part it reads again is kept by what it was read from (see Cache). A workspace project is
 * one entry; each key's branch, PR, pid file and runner status are read in its own repo. */
import fs from 'node:fs';
import path from 'node:path';
import { setting } from '../config.ts';
import { NotSetUp } from '../errors.ts';
import { GitError, Objects, type PR, type Worktree, git, why, worktrees } from '../git.ts';
import { homeOf } from '../home.ts';
import { type InboxEntry, readInbox } from '../inbox.ts';
import { type WorkRow, gather, workList } from '../questions.ts';
import { readHeader, readLines, splitLines } from '../specs.ts';
import { type LiveRun, type RunEvent, liveRuns, processAlive, readKey, runsDir } from '../status.ts';
import { type Copy, type Project, findProject, forRepo, projectForKey, readCopies, workFolder } from '../store.ts';
import { type Question, type Review, isUnsettled, parsePlan, parseQuestions, parseReview, progress } from '../work.ts';
import type { Entry } from './projects.ts';
import { type Event, gitEvents, hostEvents, merge, runnerEvents } from './timeline.ts';

const REVIEW_FILE = /^review-(\d+)\.md$/;
const H1 = /^#\s+\S+\s*(.*?)\s*$/;
const STOPPED_IT = ['failed', 'stalled', 'refused'];
const LIMITS: Record<string, string> = {
  capped: 'The run stopped at its cap; it continues next run.',
  stopped: 'The run stopped at the stop time; it continues next run.',
};
const WORKING = ['approved', 'building', 'review', 'ready'];
const ROUND_CHIP = /^r\d+ [·✓]/; // a review round's chip: the agent's work, not the owner's
const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
// Work from outside the runner this long after a session that never ended started is the owner carrying on;
// sooner, it is the dying session's own commits. The page gets it with each drawer.
export const LOST_SESSION_MS = 3 * 60 * 60 * 1000;

/** Repo main checkout -> its PR table (null: the host could not be asked). */
export type PrTables = Record<string, Record<string, PR> | null>;

export interface KeyState {
  key: string;
  title: string;
  status: string;
  branch: string;
  /** a worktree path, the project's folder in the home, or branch:<name> */
  location: string;
  done: number;
  total: number;
  blocked: number;
  unsettled: Question[];
  /** gates.md's header; empty when there is none */
  gate: Record<string, string>;
  /** the first `- fail` line of gates.md's ## Commands, without the `- ` */
  firstFail: string;
  /** the latest review round */
  review: Review | null;
  /** report.md's `pr:`, a URL or `none`; '' without a report */
  reportPr: string;
  pr: PR | null;
  /** false when the git host could not be asked */
  prKnown: boolean;
  provider: string;
  /** the branch is merged into git.base, as git says */
  mergedLocal: boolean;
  /** the key's runner events */
  runner: RunEvent[];
  live: boolean;
  inLiveRun: boolean;
  runDied: boolean;
  planError: string;
  tidied: boolean;
  lastAt: string;
  /** the newest commit or host event (no runner event, no uncommitted changes) */
  byHandAt: string;
  /** the run file of the run that died mid-session */
  diedRun: LiveRun | null;
  /** the key could not be read at all */
  readError: string;
  /** the plan's `repo:` line; null when there is none */
  repo: string | null;
  /** the owner's answers from the board that no run has recorded yet */
  sent: InboxEntry[];
  /** a session is running that was given recorded answers to apply */
  applying: boolean;
}

export interface Card {
  project: string;
  repo: string | null;
  key: string;
  title: string;
  column: 'needs' | 'approved' | 'building' | 'review' | 'ready' | 'done';
  sentence: string;
  /** a command, or '' */
  nextStep: string;
  /** a URL, or '' */
  link: string;
  /** [red|amber|green|blue|grey, text] */
  chips: Array<[string, string]>;
  progress: [number, number];
  costUsd: number | null;
  minutes: number | null;
  live: boolean;
  lastAt: string;
  /** in Needs you because something failed (CI, the run, the gates, an unreadable plan or project) */
  failed: boolean;
}

// ---------------------------------------------------------------- classify

/** Milliseconds since the epoch, for an ISO time with an offset; null for anything else. */
function time(at: string): number | null {
  if (!WITH_OFFSET.test(at)) return null;
  const when = Date.parse(at.replace(' ', 'T'));
  return Number.isNaN(when) ? null : when;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** HH:MM in local time: host events are in UTC. */
function hhmm(at: string): string {
  const when = time(at);
  if (when === null) return '';
  const d = new Date(when);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The runner's last outcome for the key when nothing has happened since: no session after it, no live
 * session, and no commit or PR event newer than it (the owner may have carried on by hand). */
function lastOutcome(s: KeyState): RunEvent | null {
  if (s.live) return null;
  let last: RunEvent | null = null;
  for (const e of s.runner) {
    if (e.kind === 'outcome') last = e;
    else if (e.kind === 'session_start') last = null;
  }
  if (last === null) return null;
  const at = time(String(last.at ?? ''));
  const newest = time(s.lastAt);
  return at === null || newest === null || newest <= at ? last : null;
}

/** The key's latest `push_failed` event while no session has started since: the runner writes it before its own
 * outcome, and a later session pushes again. A run that starts no session pushes nothing. */
function pushFailed(runner: RunEvent[]): RunEvent | null {
  let failed: RunEvent | null = null;
  for (const e of runner) {
    if (e.kind === 'push_failed') failed = e;
    else if (e.kind === 'session_start') failed = null;
  }
  return failed;
}

/** A session is running that was given answers: the latest session_start names some. */
function applyingAnswers(live: boolean, runner: RunEvent[]): boolean {
  if (!live) return false;
  for (let i = runner.length - 1; i >= 0; i--) {
    if (runner[i].kind !== 'session_start') continue;
    const answers = runner[i].answers;
    return Array.isArray(answers) && answers.length > 0;
  }
  return false;
}

/** The last session_start with no session_end after it. */
function dangling(runner: RunEvent[]): RunEvent | null {
  let start: RunEvent | null = null;
  for (const e of runner) {
    if (e.kind === 'session_start') start = e;
    else if (e.kind === 'session_end') start = null;
  }
  return start;
}

/** [n, HH:MM] of the last session that started and never ended. */
function diedIn(s: KeyState): [string, string] {
  const start = dangling(s.runner);
  return start ? [String(start.n ?? '?'), hhmm(String(start.at ?? ''))] : ['?', ''];
}

/** The run died mid-session and nothing has picked the key up since: no live run lists it (one will pick it
 * up), and nothing outside the runner happened to it more than 3 hours after that session started. */
function died(s: KeyState): boolean {
  if (!s.runDied || s.inLiveRun) return false;
  const start = dangling(s.runner);
  const began = start ? time(String(start.at ?? '')) : null;
  const later = time(s.byHandAt);
  return began === null || later === null || later - began <= LOST_SESSION_MS;
}

function firstBlocking(qs: Question[]): Question | null {
  const questions = qs.filter((q) => q.kind === 'question');
  return questions.find((q) => q.blocks.length) ?? questions[0] ?? qs[0] ?? null;
}

export function landed(s: KeyState): boolean {
  const finished = s.status === 'done' || s.status === 'partial';
  return s.tidied || (s.pr !== null && (s.pr.state === 'merged' || s.pr.state === 'closed'))
    || (finished && s.provider === 'none' && s.mergedLocal);
}

/** [sentence, next step, whether something failed] when the key will not move without the owner, the first
 * matching case. A draft, a park or a PR waiting on the owner is not a failure. */
function needs(s: KeyState): [string, string, boolean] | null {
  const { key, pr } = s;
  const finished = s.status === 'done' || s.status === 'partial';
  if (s.readError) return [`Its files cannot be read: ${s.readError}`, 'asf check', true];
  if (s.planError) return [`plan.md cannot be read: ${s.planError}`, 'asf check', true];
  const refused = s.sent.find((e) => e.refused);
  if (refused) return [`Your answer to ${refused.id} was not recorded: ${refused.refused}`, '', true];
  if (s.status === 'draft') return ['The draft waits for your approval.', `asf:start-ticket ${key}`, false];
  if (s.status === 'parked') {
    if (s.unsettled.length && s.unsettled.every((q) => s.sent.some((e) => e.id === q.id))) return null;
    const q = firstBlocking(s.unsettled);
    return [q ? `Stopped. It needs your answer: ${q.title}` : 'Stopped. It needs your answer.', `asf:answer ${key}`,
      false];
  }
  if (pr !== null && pr.state === 'open') {
    if (pr.ci === 'fail') {
      const failing = pr.failing.length ? ` (${pr.failing.join(', ')})` : '';
      return [`PR #${pr.number}: CI is red${failing}.`, '', true];
    }
    if (pr.review === 'changes_requested') {
      return [`PR #${pr.number}: changes requested.`, `asf:pickup ${key}`, false];
    }
    if (!pr.draft && (pr.ci === 'pass' || pr.ci === 'none')) {
      return [`PR #${pr.number} is green: review and merge it.`, '', false];
    }
  }
  if (finished && pr === null && s.reportPr === 'none' && s.provider !== 'none' && !s.tidied) {
    return ['Finished, but no PR was opened.', `asf:pickup ${key}`, false];
  }
  if (finished && s.provider === 'none' && !s.mergedLocal) return [`Ready to merge locally: ${s.branch}.`, '', false];
  if (!landed(s)) {
    const last = lastOutcome(s);
    if (last !== null && STOPPED_IT.includes(String(last.result))) {
      const detail = String(last.detail || '').trim();
      // refused: the detail says what to do, and it is not always asf:pickup
      return [`The run stopped it: ${detail ? detail.split(/\r\n|\n|\r/)[0] : String(last.result)}`,
        last.result === 'refused' ? '' : `asf:pickup ${key}`, true];
    }
    if (died(s)) {
      const [n, at] = diedIn(s);
      return [`The run died during session ${n} at ${at}.`, `asf:dispatch ${key}`, true];
    }
  }
  if ((s.status === 'review' || s.status === 'ready') && s.gate.result === 'fail' && !s.live && !s.inLiveRun) {
    return [s.firstFail ? `The final gates fail: ${s.firstFail}.` : 'The final gates fail.', `asf:pickup ${key}`,
      true];
  }
  return null;
}

/** What a live run is waiting for, when its last word on the key is a wait (a usage limit or an API error);
 * '' otherwise. */
function waiting(s: KeyState): string {
  const last = s.runner[s.runner.length - 1];
  if (!s.inLiveRun || last === undefined || last.kind !== 'wait') return '';
  const until = hhmm(String(last.until ?? ''));
  const what = last.why === 'usage-limit' ? 'Waiting for the usage limit' : 'Waiting after an API error';
  return until ? `${what} until ${until}.` : `${what}.`;
}

/** [column, sentence] for a key that does not need the owner. */
function column(s: KeyState): [Card['column'], string] {
  const pr = s.pr;
  const part = s.status === 'partial' ? ' · partial' : '';
  if (s.tidied || (pr !== null && pr.state === 'merged')) return ['done', `Merged${part}.`];
  if (pr !== null && pr.state === 'closed') return ['done', `Closed without merging${part}.`];
  if (s.status === 'parked') return ['building', 'Answer sent; the run picks it up.']; // needs() let it through
  const wait = waiting(s);
  if (wait && (s.status === 'approved' || s.status === 'building')) return ['building', wait];
  // the plan says building only from its first task's commit: a session at work on it is building already
  if (s.status === 'approved' && !s.live) return ['approved', s.inLiveRun ? 'Queued.' : 'Approved, not started.'];
  if (s.status === 'approved' || s.status === 'building') {
    return ['building', s.live ? `Working on task ${Math.min(s.done + 1, s.total)} of ${s.total}.`
      : `Building, ${s.done} of ${s.total} tasks done.`];
  }
  if (s.status === 'review') {
    const n = (s.review ? s.review.round : 0) + 1;
    return ['review', s.live ? `Review round ${n}: reviewers are checking.` : 'In review.'];
  }
  if (s.status === 'ready') return ['ready', 'Ready for the final gates.'];
  // done or partial, not landed and not waiting on the owner
  if (pr !== null && pr.ci === 'running') return ['ready', `PR #${pr.number}: CI is running.`];
  if (pr !== null && pr.draft) return ['ready', `PR #${pr.number} is a draft.`];
  if (s.provider === 'none' && s.mergedLocal) return ['done', `Merged${part}.`];
  return ['ready', 'PR state unknown.'];
}

function chips(s: KeyState, col: Card['column']): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (WORKING.includes(s.status) && col !== 'done' && !s.live && !s.inLiveRun) {
    const at = hhmm(s.lastAt);
    out.push(['amber', at ? `idle since ${at}` : 'idle']);
  }
  const open = s.unsettled.filter((q) => !s.sent.some((e) => e.id === q.id)); // an answer sent is not open for you
  if (open.length && col === 'done') {
    out.push(['amber', `${plural(open.length, 'item', 'items')} to settle`]);
  } else if (open.length) {
    const questions = open.filter((q) => q.kind === 'question').length;
    const assumptions = open.length - questions;
    if (questions) out.push(['amber', `${plural(questions, 'question', 'questions')} for you`]);
    if (assumptions) out.push(['amber', `${plural(assumptions, 'assumption', 'assumptions')} to confirm`]);
  }
  if (col === 'review' || col === 'ready') {
    const n = s.review ? s.review.round : 0;
    if (s.review !== null && s.review.verdict === 'changes requested') {
      out.push(['amber', `r${n} · ${s.review.kept.length} to fix`]);
    } else if (s.review !== null) {
      out.push(['green', `r${n} ✓`]);
    }
    if (s.live && s.status === 'review') out.push(['blue', `r${n + 1} · running`]);
  }
  if (s.sent.length && !s.sent.some((e) => e.refused)) out.push(['blue', 'answer sent']);
  if (s.applying) out.push(['blue', 'applying your answer']);
  const failedPush = pushFailed(s.runner);
  if (failedPush !== null) out.push(['amber', `answer recorded, not pushed: ${String(failedPush.why ?? '')}`]);
  return out;
}

/** [cost in USD, minutes] over the key's sessions. The cost sums the sessions whose cost is known, and is null
 * when none is: an unknown cost must not read $0.00. */
function spent(runner: RunEvent[]): [number | null, number | null] {
  const ends = runner.filter((e) => e.kind === 'session_end');
  if (!ends.length) return [null, null];
  const costs = ends.filter((e) => typeof e.cost_usd === 'number').map((e) => e.cost_usd as number);
  const minutes = ends.filter((e) => typeof e.minutes === 'number')
    .reduce((sum, e) => sum + Math.trunc(e.minutes as number), 0);
  return [costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) * 100) / 100 : null, minutes];
}

/** The card of a key, but the project's name. */
export function classify(s: KeyState): Omit<Card, 'project'> {
  const need = needs(s);
  let col: Card['column'];
  let sentence: string;
  let nextStep = '';
  let failed = false;
  let found: Array<[string, string]> = [];
  if (need) {
    [sentence, nextStep, failed] = need;
    col = 'needs';
  } else {
    [col, sentence] = column(s);
    const last = lastOutcome(s);
    if (col !== 'done' && last !== null && String(last.result) in LIMITS) sentence += ' ' + LIMITS[String(last.result)];
    found = chips(s, col);
  }
  const link = s.pr !== null ? s.pr.url : /^https?:\/\//.test(s.reportPr) ? s.reportPr : '';
  const [costUsd, minutes] = spent(s.runner);
  return { repo: s.repo, key: s.key, title: s.title, column: col, sentence, nextStep, link, chips: found,
    progress: [s.done, s.total], costUsd, minutes, live: s.live, lastAt: s.lastAt, failed };
}

/** A card in Needs you for what could not be read at all: a project, or a key whose repo is gone. */
function failedCard(project: string, repo: string | null, key: string, title: string, sentence: string,
  progress: [number, number]): Card {
  return { project, repo, key, title, column: 'needs', sentence, nextStep: '', link: '', chips: [], progress,
    costUsd: null, minutes: null, live: false, lastAt: '', failed: true };
}

/** The headline: cards that need the owner, other cards with a chip for the owner (idle, questions,
 * assumptions, items to settle; not a review round's chip) plus the open spec-level questions, and cards with
 * a live session. */
export function counts(cards: Array<Pick<Card, 'column' | 'chips' | 'live'>>, specQuestions: number):
  { needs: number; could: number; working: number } {
  const ownerChip = (c: Pick<Card, 'chips'>) =>
    c.chips.some(([color, text]) => color === 'amber' && !ROUND_CHIP.test(text));
  return {
    needs: cards.filter((c) => c.column === 'needs').length,
    could: cards.filter((c) => c.column !== 'needs' && ownerChip(c)).length + specQuestions,
    working: cards.filter((c) => c.live).length,
  };
}

// ---------------------------------------------------------------- reading a key

/** A file of the key's work folder by name; null when it is not there. */
export type Reader = (name: string) => string | null;

function posix(p: string): string {
  return p.split(path.sep).join('/');
}

/** [read a file of the work folder by name, the folder's file names], from a worktree, the home or a branch.
 * On a branch, `copy` (the key's readCopies entry there) names the files and `objects` keeps their texts. */
function files(p: Project, main: string, location: string, key: string, copy: Copy | undefined,
  objects: Objects): [Reader, string[]] {
  const rel = posix(path.relative(p.dataRoot, workFolder(p, key)));
  if (location.startsWith('branch:')) {
    let blobs: Record<string, string>;
    if (copy !== undefined) {
      blobs = { ...copy.files };
    } else {
      blobs = {};
      for (const [file, blob] of Object.entries(objects.listing(main, `refs/heads/${location.slice(7)}`, rel + '/'))) {
        const name = file.slice(rel.length + 1);
        if (!name.includes('/')) blobs[name] = blob;
      }
    }
    const names = Object.keys(blobs).sort();
    objects.texts(main, names.filter((n) => n.endsWith('.md')).map((n) => blobs[n])); // one git call for the lot
    const read = (name: string) => (Object.hasOwn(blobs, name) ? objects.texts(main, [blobs[name]])[blobs[name]] ?? null
      : null);
    return [read, names];
  }
  const folder = path.join(location, rel);
  const read = (name: string) => {
    try {
      return fs.readFileSync(path.join(folder, name), 'utf8');
    } catch {
      return null;
    }
  };
  let names: string[] = [];
  try {
    names = fs.readdirSync(folder).sort();
  } catch { /* no folder here */ }
  return [read, names];
}

function firstFail(gates: string): string {
  let inCommands = false;
  for (const line of splitLines(gates)) {
    if (line.startsWith('## ')) inCommands = line.slice(3).trim() === 'Commands';
    else if (inCommands && line.startsWith('- fail')) return line.slice(2);
  }
  return '';
}

function runKeys(r: LiveRun): unknown[] {
  return Array.isArray(r.data.keys) ? r.data.keys : [];
}

/** [a live session, the key in a live run, the run that died mid-session or null] from the run files not
 * ended. */
function runsFor(key: string, runner: RunEvent[], runs: LiveRun[]): [boolean, boolean, LiveRun | null] {
  const inLiveRun = runs.some((r) => r.alive && runKeys(r).includes(key));
  let start: RunEvent | null = null;
  for (const e of runner) {
    if (e.kind === 'session_start') start = e;
    else if (e.kind === 'session_end' || e.kind === 'outcome') start = null;
  }
  if (start === null) return [false, inLiveRun, null];
  const began = time(String(start.at ?? ''));
  let mine = runs.filter((r) => runKeys(r).includes(key));
  if (began !== null) { // the run it belongs to: the latest that started before it
    let best: [number, LiveRun] | null = null;
    for (const r of mine) {
      const t = time(String(r.data.started ?? ''));
      if (t !== null && t <= began && (best === null || t > best[0])) best = [t, r];
    }
    mine = best ? [best[1]] : [];
  }
  if (!mine.length) return [false, inLiveRun, null];
  const alive = mine.some((r) => r.alive);
  return [alive, inLiveRun, alive ? null : mine[mine.length - 1]];
}

/** `gitEvents`, kept in the cache while `stamp` holds: the base's and the branch's heads (the home's HEAD in a
 * private project) and the work folder's uncommitted changes. Without a stamp, read every time. The list
 * returned may be shared: do not change it. */
function cachedGitEvents(p: Project, key: string, branch: string | null, location: string, cache: Cache,
  stamp: string | null, status?: string[]): Event[] {
  if (stamp === null) return gitEvents(p, key, branch, location, cache.commits, status);
  const slot = JSON.stringify([key, branch, location]);
  const hit = cache.events.get(slot);
  if (hit !== undefined && hit[0] === stamp) return hit[1];
  const events = gitEvents(p, key, branch, location, cache.commits, status);
  cache.events.set(slot, [stamp, events]);
  return events;
}

function blank(key: string, provider: string): KeyState {
  return { key, title: '', status: '', branch: '', location: '', done: 0, total: 0, blocked: 0, unsettled: [], gate: {},
    firstFail: '', review: null, reportPr: '', pr: null, prKnown: true, provider, mergedLocal: false, runner: [],
    live: false, inLiveRun: false, runDied: false, planError: '', tidied: false, lastAt: '', byHandAt: '',
    diedRun: null, readError: '', repo: null, sent: [], applying: false };
}

/** A key whose work folder `asf:tidy` collapsed into <work>/done/<key>.md (its report); `lastAt`: the time
 * of the last commit to it. */
function tidiedState(provider: string, location: string, file: string, lastAt: string): KeyState {
  const lines = readLines(file) ?? [];
  const m = lines.length ? H1.exec(lines[0]) : null;
  const header = readHeader(lines)[0];
  return { ...blank(path.basename(file, '.md'), provider), title: m ? m[1] : '', status: header.status ?? '',
    location, reportPr: header.pr ?? '', mergedLocal: true, tidied: true, lastAt };
}

/** One line on what went wrong: git's own message for a git call that failed. */
function whyOf(e: unknown): string {
  if (e instanceof GitError) return why(e);
  if (!(e instanceof Error)) return String(e);
  const text = e.message.trim();
  return text ? `${e.name}: ${text.split('\n')[0]}` : e.name;
}

// ---------------------------------------------------------------- the snapshot

export interface Board {
  cards: Card[];
  counts: { needs: number; could: number; working: number };
  /** open, unsettled spec-level items (specs/_questions.md) */
  specQuestions: number;
  /** the runs to show: live ones, and one that died while it matters */
  runs: LiveRun[];
  host: 'ok' | 'pending' | 'unknown';
}

/** One read of a project: the board's answer and what a drawer needs, shared until the stamp changes. */
export interface Snapshot {
  stamp: string;
  /** the PR tables this read used, by repo main checkout */
  prs: PrTables;
  /** null when the entry could not be read as a project */
  project: Project | null;
  /** the commit the history of tidied keys is read at: the base (committed) or the home's HEAD (private) */
  baseId: string | null;
  specQuestions: number;
  board: Board;
  states: Map<string, KeyState>;
  cards: Map<string, Card>;
  /** each key's timeline; a tidied key's is read when asked (see timelineOf) */
  events: Map<string, Event[]>;
  /** each key's work folder, but tidied and unreadable keys */
  files: Map<string, [Reader, string[]]>;
  /** tidied keys' reports */
  reports: Map<string, string>;
}

type RunsMemo = Map<string, [string, Record<string, unknown> | null]>;

/** What the board keeps between reads of one entry, each part keyed by what it was read from, so none goes
 * stale. */
export class Cache {
  last: Snapshot | null = null;
  /** branch listings by commit, file texts by blob */
  objects = new Objects();
  /** cachedGitEvents' cache: [key, branch, location] -> [stamp, events] */
  events = new Map<string, [string, Event[]]>();
  /** [work folder, commit id] -> that commit's events, which never change */
  commits = new Map<string, Event[]>();
  /** runs folder -> liveRuns' memo of its run files */
  runs = new Map<string, RunsMemo>();
  /** checkout (or home) -> [what it was read at, its work folder's `git status` lines] */
  dirty = new Map<string, [string, string[]]>();
  /** repo main checkout -> [the refs, the branches merged into the base then] */
  merged = new Map<string, [string, string[]]>();
  /** [base commit, key] -> its last commit's time */
  landed = new Map<string, string>();
  /** repo main checkout -> its git common dir, where runs keep their pid files */
  pids = new Map<string, string>();
}

/** What the stamp read of one repo, for the build to use rather than read again. */
interface RepoSeen {
  p: Project;
  main: string;
  refsText: string;
  /** refname -> commit id */
  refs: Map<string, string>;
  listing: string;
  trees: Worktree[];
  /** worktree path -> its HEAD commit */
  treeHeads: Map<string, string>;
  /** pid file name -> its process is alive */
  running: Map<string, boolean>;
  runsDir: string;
  runs: LiveRun[];
}

interface Seen {
  /** repo name ('' in a single-repo project) -> what was read, or why it could not be */
  repos: Map<string, RepoSeen | string>;
  /** a key's location (worktree, or the project's folder in the home) -> its work folder's file stats */
  folders: Map<string, string>;
  /** private: the home's HEAD */
  homeHead: string | null;
  /** every run file not ended, once per runs folder */
  runs: LiveRun[];
}

/** Every file below `folder` as [path, mtime, size]: what tells an edit without asking git. */
function stats(folder: string): string {
  let names: string[];
  try {
    names = (fs.readdirSync(folder, { recursive: true }) as string[]).sort();
  } catch {
    return '[]';
  }
  const out: Array<[string, string, number]> = [];
  for (const rel of names) {
    let st: fs.BigIntStats;
    try {
      st = fs.statSync(path.join(folder, rel), { bigint: true });
    } catch {
      continue;
    }
    if (!st.isDirectory()) out.push([rel, String(st.mtimeNs), Number(st.size)]);
  }
  return JSON.stringify(out);
}

function stat(file: string): Array<string | number> {
  try {
    const st = fs.statSync(file, { bigint: true });
    return [file, String(st.mtimeNs), Number(st.size)];
  } catch {
    return [];
  }
}

/** A pid file holds a pid that is a live process. */
function pidAlive(file: string): boolean {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return /^\d+$/.test(text) && processAlive(parseInt(text, 10));
  } catch {
    return false;
  }
}

/** Each repo of the project as [name, the project seen from it], or [name, why not] when its folder is gone;
 * a single-repo project is its own one repo, named ''. */
function repoProjects(p: Project): Array<[string, Project | string]> {
  if (!p.repos.length) return [['', p]];
  return p.repos.map((r): [string, Project | string] => {
    try {
      return [r.name, r.name === p.repoName ? p : forRepo(p, r.name)];
    } catch (e) {
      if (e instanceof NotSetUp) return [r.name, e.message];
      throw e;
    }
  });
}

/** One repo's part of the stamp: two git calls (the worktrees, the refs) and the pid files. */
function lookRepo(rp: Project, cache: Cache): RepoSeen {
  const listing = git(['worktree', 'list', '--porcelain'], rp.repo);
  const trees = worktrees(rp.repo, listing);
  const main = trees[0].path;
  let common = cache.pids.get(main);
  if (common === undefined) {
    common = path.resolve(main, git(['rev-parse', '--git-common-dir'], main));
    cache.pids.set(main, common);
  }
  const refsText = git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes'], main,
    false);
  const refs = new Map<string, string>();
  for (const line of refsText.split('\n')) {
    const at = line.indexOf(' ');
    if (at > 0) refs.set(line.slice(at + 1), line.slice(0, at));
  }
  const treeHeads = new Map<string, string>();
  for (const block of listing.split('\n\n')) {
    const lines = block.split('\n');
    const wt = lines.find((x) => x.startsWith('worktree '))?.slice(9);
    if (wt) treeHeads.set(resolveDir(wt), lines.find((x) => x.startsWith('HEAD '))?.slice(5) ?? '');
  }
  const running = new Map<string, boolean>();
  let names: string[] = [];
  try {
    names = fs.readdirSync(common).filter((n) => /^asf-run-.*\.pid$/.test(n)).sort();
  } catch { /* no git dir to read */ }
  for (const name of names) running.set(name, pidAlive(path.join(common, name)));
  return { p: rp, main, refsText, refs, listing, trees, treeHeads, running, runsDir: runsDir(rp, main), runs: [] };
}

function resolveDir(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** The stamp: per repo the worktrees, the refs and the pid files; the work folders' and the spec questions'
 * file times; the runner's files. Nothing the board shows changes without one of these changing. */
function look(p: Project, cache: Cache): [unknown[], Seen] {
  const repos = new Map<string, RepoSeen | string>();
  const parts: unknown[] = [];
  for (const [name, rp] of repoProjects(p)) {
    if (typeof rp === 'string') {
      repos.set(name, rp);
      parts.push([name, rp]);
      continue;
    }
    try {
      const rs = lookRepo(rp, cache);
      repos.set(name, rs);
      parts.push([name, rs.listing, rs.refsText, [...rs.running]]);
    } catch (e) {
      repos.set(name, whyOf(e));
      parts.push([name, whyOf(e)]);
    }
  }
  const folders = new Map<string, string>();
  const specQs: unknown[] = [];
  let homeHead: string | null = null;
  if (p.kind === 'private') { // the work and the specs are in the home, whatever the checkout
    folders.set(p.dataRoot, stats(p.workDir));
    homeHead = git(['rev-parse', '--verify', '-q', 'HEAD'], homeOf(p), false) || null;
    if (p.specsDir !== null) specQs.push(stat(path.join(p.specsDir, '_questions.md')));
  } else {
    const rs = repos.get('');
    const work = path.relative(p.repo, p.workDir);
    const qs = p.specsDir === null ? null : path.relative(p.repo, path.join(p.specsDir, '_questions.md'));
    for (const t of typeof rs === 'object' ? rs.trees : []) {
      folders.set(t.path, stats(path.join(t.path, work)));
      if (qs !== null) specQs.push(stat(path.join(t.path, qs)));
    }
  }
  const byDir = new Map<string, LiveRun[]>();
  const logs: unknown[] = [];
  for (const rs of repos.values()) {
    if (typeof rs === 'string') continue;
    let runs = byDir.get(rs.runsDir);
    if (runs === undefined) {
      let names: string[] = [];
      try {
        names = fs.readdirSync(rs.runsDir).sort();
      } catch { /* no runs yet */ }
      logs.push(names.map((n) => stat(path.join(rs.runsDir, n))));
      let memo = cache.runs.get(rs.runsDir);
      if (memo === undefined) cache.runs.set(rs.runsDir, memo = new Map());
      runs = liveRuns(rs.runsDir, memo);
      byDir.set(rs.runsDir, runs);
    }
    rs.runs = runs;
  }
  const runs = [...byDir.values()].flat();
  const stamp = [parts, [...folders], specQs, homeHead, logs, runs];
  return [stamp, { repos, folders, homeHead, runs }];
}

function commitOf(rs: RepoSeen, name: string): string | null {
  const oid = rs.refs.get(`refs/heads/${name}`) ?? rs.refs.get(`refs/remotes/${name}`) ?? rs.refs.get(name);
  return oid || git(['rev-parse', '--verify', '-q', `${name}^{commit}`], rs.main, false) || null;
}

/** The repo-relative (or home-relative, private) path of the key's work folder, as gitEvents reads it. */
function historyRel(p: Project, key: string): string {
  return posix(path.relative(p.kind === 'private' ? homeOf(p) : p.repo, workFolder(p, key)));
}

/** The `git status` lines of the key's work folder in a checkout (the home, private), from one status of its
 * whole work folder, asked again only when its files or its HEAD moved. Read-only: never takes index.lock from a
 * runner session committing in that worktree. */
function dirtyLines(p: Project, rs: RepoSeen, seen: Seen, location: string, key: string, cache: Cache): string[] {
  const isPrivate = p.kind === 'private';
  const root = isPrivate ? homeOf(p) : location;
  const work = posix(path.relative(isPrivate ? root : p.repo, p.workDir));
  const at = JSON.stringify([seen.folders.get(location) ?? null,
    isPrivate ? seen.homeHead : rs.treeHeads.get(location) ?? null]);
  let hit = cache.dirty.get(root);
  if (hit === undefined || hit[0] !== at) {
    hit = [at, git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', work + '/'], root,
      false).split('\n').filter((l) => l.trim())];
    cache.dirty.set(root, hit);
  }
  const rel = `${historyRel(p, key)}/`;
  return hit[1].filter((l) => l.includes(rel));
}

/** Everything the board and the drawer need about one workList row, read from the key's best copy, in the
 * key's repo. */
function readKeyState(p: Project, rs: RepoSeen, seen: Seen, row: WorkRow, table: Record<string, PR> | null,
  copy: Copy | undefined, cache: Cache, merged: string[], baseId: string | null
): [KeyState, Event[], [Reader, string[]]] {
  const { key, location, branch } = row;
  const [read, names] = files(p, rs.main, location, key, copy, cache.objects);
  const rel = posix(path.relative(p.dataRoot, workFolder(p, key)));
  const plan = parsePlan(`${rel}/plan.md`, read('plan.md') ?? '');
  let planError = '';
  if (plan.errors.length) {
    const [line, message] = plan.errors[0];
    planError = line ? `line ${line}: ${message}` : message;
  }
  const [done, open, blocked] = progress(plan);
  const unsettled = parseQuestions(`${rel}/questions.md`, read('questions.md') ?? '').filter(isUnsettled);
  const gates = read('gates.md') ?? '';
  const rounds = names.map((n) => [REVIEW_FILE.exec(n), n] as const).filter(([m]) => m)
    .map(([m, n]) => [parseInt((m as RegExpExecArray)[1], 10), n] as const).sort((a, b) => a[0] - b[0]);
  const lastRound = rounds[rounds.length - 1];
  const review = lastRound ? parseReview(`${rel}/${lastRound[1]}`, read(lastRound[1]) ?? '') : null;
  const report = read('report.md');
  const pr = table !== null && branch && Object.hasOwn(table, branch) ? table[branch] : null;
  const runner = readKey(rs.runsDir, key);
  const running = rs.running.get(`asf-run-${key}.pid`) ?? false;
  const [live, inLiveRun, diedRun] = runsFor(key, runner, rs.runs);
  const have = branch && rs.refs.has(`refs/heads/${branch}`) ? branch : null; // else gitEvents reads the base
  const dirty = location.startsWith('branch:') ? undefined : dirtyLines(p, rs, seen, location, key, cache);
  let stamp: string | null = null;
  if (baseId !== null) {
    stamp = JSON.stringify(p.kind === 'private' ? [baseId, dirty ?? []]
      : [[baseId, have ? rs.refs.get(`refs/heads/${have}`) : baseId], dirty ?? []]);
  }
  const timeline = merge(cachedGitEvents(p, key, have, location, cache, stamp, dirty), runnerEvents(runner),
    hostEvents(pr));
  const timed = timeline.filter((e) => e.kind !== 'uncommitted'); // its time is now, not when the changes were made
  const byHand = timed.filter((e) => e.source !== 'runner');
  const state: KeyState = {
    key, title: plan.title, status: row.status, branch, location, done, total: done + open + blocked, blocked,
    unsettled, gate: gates ? readHeader(splitLines(gates))[0] : {}, firstFail: firstFail(gates), review,
    reportPr: report ? readHeader(splitLines(report))[0].pr ?? '' : '', pr, prKnown: table !== null,
    provider: setting(p.cfg, 'git.provider', 'none'), mergedLocal: Boolean(branch) && merged.includes(branch),
    runner, live: running || live, inLiveRun, runDied: diedRun !== null && !running, planError, tidied: false,
    lastAt: timed.length ? timed[timed.length - 1].at : '', byHandAt: byHand.length ? byHand[byHand.length - 1].at : '',
    diedRun, readError: '', repo: row.repo, sent: readInbox(rs.runsDir, key), applying: false,
  };
  state.applying = applyingAnswers(state.live, runner);
  return [state, timeline, [read, names]];
}

/** A tidied key's last time: its folder's last commit that added or changed a file (so not the tidy that
 * removed it), on the base (committed) or in the home (private), as its timeline's last event would say; one
 * `git log -1`, kept by that commit. */
function landedAt(p: Project, root: string, rev: string, key: string, baseId: string | null, cache: Cache): string {
  const slot = JSON.stringify([baseId ?? '', key]);
  const hit = baseId !== null ? cache.landed.get(slot) : undefined;
  if (hit !== undefined) return hit;
  const at = git(['log', '-1', '--format=%cI', '--diff-filter=AM', baseId ?? rev, '--', `${historyRel(p, key)}/`], root,
    false);
  if (baseId !== null) cache.landed.set(slot, at);
  return at;
}

function hostOf(mains: string[], prs: PrTables, pending: boolean): Board['host'] {
  return mains.every((m) => Object.hasOwn(prs, m) && prs[m] !== null) ? 'ok' : pending ? 'pending' : 'unknown';
}

function mainsOf(seen: Seen): string[] {
  return [...seen.repos.values()].filter((rs): rs is RepoSeen => typeof rs !== 'string').map((rs) => rs.main);
}

function build(entry: Entry, p: Project, prs: PrTables, pending: boolean, stamp: string, seen: Seen,
  cache: Cache): Snapshot {
  const errors = new Map<string, string>(); // key -> why it cannot be read; its card says so, the rest serve
  const found: Record<string, string> = {};
  const copies = readCopies(p, { errors: found, objects: cache.objects });
  for (const [key, w] of Object.entries(found)) errors.set(key, w);
  const rows = workList(p, copies);
  const single = seen.repos.get('');
  const baseId = p.kind === 'private' ? seen.homeHead
    : typeof single === 'object' ? commitOf(single, setting(p.cfg, 'git.base', 'main')) : null;
  for (const rs of seen.repos.values()) {
    if (typeof rs === 'string') continue;
    if (cache.merged.get(rs.main)?.[0] !== rs.refsText) {
      const base = setting(rs.p.cfg, 'git.base', 'main');
      const merged = git(['branch', '--merged', base, '--format=%(refname)'], rs.main, false);
      const names = merged ? merged.split('\n').map((r) => r.replace(/^refs\/heads\//, '')) : [];
      cache.merged.set(rs.main, [rs.refsText, names]);
    }
  }
  const best = new Map(copies.map((c) => [JSON.stringify([c.key, c.location]), c]));
  const states = new Map<string, KeyState>();
  const events = new Map<string, Event[]>();
  const filesOf = new Map<string, [Reader, string[]]>();
  const order: Array<[string, Card | null]> = []; // null: the card is classify's of its state
  for (const row of rows) {
    let kp: Project;
    try {
      kp = projectForKey(p, row.key);
    } catch (e) {
      if (!(e instanceof NotSetUp)) throw e;
      const title = parsePlan('plan.md', best.get(JSON.stringify([row.key, row.location]))?.plan ?? '').title;
      order.push([row.key, failedCard(entry.name, row.repo, row.key, title, e.message,
        [row.done, row.done + row.open + row.blocked])]);
      continue;
    }
    const rs = seen.repos.get(p.repos.length ? kp.repoName ?? '' : '');
    if (rs === undefined || typeof rs === 'string') {
      order.push([row.key, failedCard(entry.name, row.repo, row.key, '', rs ?? `${row.key}: no repo to read it in`,
        [row.done, row.done + row.open + row.blocked])]);
      continue;
    }
    try {
      const table = Object.hasOwn(prs, rs.main) ? prs[rs.main] : null;
      const [state, timeline, reader] = readKeyState(kp, rs, seen, row, table,
        best.get(JSON.stringify([row.key, row.location])), cache, cache.merged.get(rs.main)?.[1] ?? [],
        kp.kind === 'private' ? seen.homeHead : baseId);
      states.set(row.key, state);
      events.set(row.key, timeline);
      filesOf.set(row.key, reader);
      order.push([row.key, null]);
    } catch (e) { // a failing git call: this key's card says so
      errors.set(row.key, whyOf(e));
    }
  }
  const reports = new Map<string, string>();
  const provider = setting(p.cfg, 'git.provider', 'none');
  const listed = new Set(order.map(([key]) => key));
  const doneDir = p.kind === 'private' ? path.join(p.workDir, 'done')
    : typeof single === 'object' ? path.join(single.main, path.relative(p.repo, p.workDir), 'done') : null;
  let tidied: string[] = [];
  try {
    if (doneDir !== null) tidied = fs.readdirSync(doneDir).filter((n) => n.endsWith('.md')).sort();
  } catch { /* nothing tidied */ }
  for (const name of tidied) {
    const key = name.slice(0, -3);
    const file = path.join(doneDir as string, name);
    if (listed.has(key) || errors.has(key) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    try {
      const root = p.kind === 'private' ? homeOf(p) : (single as RepoSeen).main;
      const rev = p.kind === 'private' ? 'HEAD' : setting(p.cfg, 'git.base', 'main');
      const location = p.kind === 'private' ? p.dataRoot : root;
      states.set(key, tidiedState(provider, location, file, landedAt(p, root, rev, key, baseId, cache)));
      reports.set(key, file);
      order.push([key, null]);
    } catch (e) {
      errors.set(key, whyOf(e));
    }
  }
  for (const [key, w] of [...errors].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    states.set(key, { ...blank(key, provider), readError: w });
    order.push([key, null]);
  }
  // keep only what the current heads and copies name, so a long-running board's object cache stays bounded
  const heads = [...seen.repos.values()].flatMap((rs) => typeof rs === 'string' ? []
    : [...rs.refs].filter(([ref]) => ref.startsWith('refs/heads/')).map(([, oid]) => oid));
  cache.objects.keep(heads, copies.flatMap((c) => Object.values(c.files)));
  const rels = new Set([...states.keys()].map((key) => historyRel(p, key)));
  for (const slot of [...cache.commits.keys()]) if (!rels.has(JSON.parse(slot)[0])) cache.commits.delete(slot);
  for (const slot of [...cache.landed.keys()]) if (JSON.parse(slot)[0] !== (baseId ?? '')) cache.landed.delete(slot);
  const cards = new Map<string, Card>();
  for (const [key, card] of order) {
    cards.set(key, card ?? { project: entry.name, ...classify(states.get(key) as KeyState) });
  }
  const deaths = [...states.values()].filter((s) => s.diedRun !== null && died(s)).map((s) => s.diedRun);
  const specQuestions = gather(p, copies).filter((i) => i.key === 'specs').length;
  const list = [...cards.values()];
  const board: Board = {
    cards: list, counts: counts(list, specQuestions), specQuestions,
    runs: seen.runs.filter((r) => r.alive || deaths.includes(r)), // a dead run while it matters
    host: hostOf(mainsOf(seen), prs, pending),
  };
  return { stamp, prs, project: p, baseId, specQuestions, board, states, cards, events, files: filesOf, reports };
}

/** The snapshot of an entry that is not a project (gone, or not set up): one failed card saying why. */
function failedSnapshot(entry: Entry, stamp: string, sentence: string): Snapshot {
  const card = failedCard(entry.name, null, '', '', sentence, [0, 0]);
  return { stamp, prs: {}, project: null, baseId: null, specQuestions: 0,
    board: { cards: [card], counts: counts([card], 0), specQuestions: 0, runs: [], host: 'ok' },
    states: new Map(), cards: new Map([['', card]]), events: new Map(), files: new Map(), reports: new Map() };
}

function open(entry: Entry, env: NodeJS.ProcessEnv): Project {
  if (!fs.existsSync(entry.path)) throw new NotSetUp(`${entry.path}: not found`);
  return findProject(entry.path, env);
}

/** The entry read once: the last snapshot in `cache` while its stamp holds and its repos' PR tables are the same
 * tables, else a new one. `prs`: by repo main checkout (see repoMains); `pending`: the git host has not
 * answered yet (its tables are missing until it does). */
export function snapshot(entry: Entry, prs: PrTables | null, cache: Cache, pending: boolean,
  env: NodeJS.ProcessEnv = process.env): Snapshot {
  // gone, not set up, a config that cannot be read, or a read that failed past the per-key guards (a project
  // that is no git repo): one card says so, every other entry serves
  const failed = (e: unknown) => {
    const sentence = e instanceof NotSetUp ? e.message : whyOf(e);
    const stamp = JSON.stringify(['failed', sentence]);
    if (cache.last?.stamp !== stamp) cache.last = failedSnapshot(entry, stamp, sentence);
    return cache.last;
  };
  let p: Project;
  try {
    p = open(entry, env);
  } catch (e) {
    return failed(e);
  }
  try {
    const [parts, seen] = look(p, cache);
    const stamp = JSON.stringify([parts, pending]);
    const used: PrTables = {};
    for (const main of mainsOf(seen)) if (prs !== null && Object.hasOwn(prs, main)) used[main] = prs[main];
    const last = cache.last;
    const same = last !== null && Object.keys(last.prs).length === Object.keys(used).length
      && Object.keys(used).every((m) => Object.hasOwn(last.prs, m) && last.prs[m] === used[m]);
    if (last !== null && last.stamp === stamp && same) return last;
    cache.last = build(entry, p, used, pending, stamp, seen, cache);
    return cache.last;
  } catch (e) {
    return failed(e);
  }
}

/** The main checkouts whose PR tables the entry needs, in its config's repo order; [] when it is not a project. */
export function repoMains(entry: Entry, env: NodeJS.ProcessEnv = process.env): string[] {
  let p: Project;
  try {
    p = open(entry, env);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const [, rp] of repoProjects(p)) {
    if (typeof rp === 'string') continue;
    try {
      out.push(worktrees(rp.repo)[0].path);
    } catch { /* not a git repo any more: its keys say so */ }
  }
  return out;
}

/** A key's timeline: kept in the snapshot, or for a tidied key the history of its folder. */
export function timelineOf(snap: Snapshot, key: string, cache: Cache): Event[] {
  const p = snap.project;
  if (p === null || !snap.reports.has(key)) return snap.events.get(key) ?? [];
  const base = setting(p.cfg, 'git.base', 'main');
  const stamp = snap.baseId ? JSON.stringify([snap.baseId, '']) : null;
  return merge(cachedGitEvents(p, key, null, `branch:${base}`, cache, stamp));
}
