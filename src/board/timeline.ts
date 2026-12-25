/** A key's timeline for the board drawer: its commits (plus the runner's log and the git host's PR times)
 * read as events. Local and read-only. */
import path from 'node:path';
import { setting } from '../config.ts';
import { git, isAncestor, type PR } from '../git.ts';
import { homeOf } from '../home.ts';
import { readHeader, splitLines } from '../specs.ts';
import { isoLocal, type RunEvent } from '../status.ts';
import { type Project, workFolder } from '../store.ts';
import { SEVERITIES, type Plan, parsePlan, parseQuestions, parseReview } from '../work.ts';

const ERROR = /error|fail|traceback|exception/i;
const EXIT = /^(exit -?\d+|timed out after [\d.]+ min)$/;
const ANSWER = /^answer:\s*(.*?)\s*$/;
const APPROVED_DATE = /,?\s*\d{4}-\d{2}-\d{2}\s*$/;
const REVIEW_FILE = /^review-\d+\.md$/;
const SETTLED = ['answered', 'confirmed', 'overturned'];

const STATUS_TEXT: Record<string, string> = {
  building: 'Started building',
  review: 'Moved to review',
  ready: 'Review finished, ready for the final gates',
  parked: 'Parked',
  done: 'Finished',
  partial: 'Finished, part moved elsewhere',
};
const END_TEXT: Record<string, string> = {
  ok: 'finished',
  exit: 'exited with an error',
  cut: 'was stopped at the context ceiling',
  'usage-limit': 'hit the usage limit',
  'api-error': 'hit an API error',
  guard: 'was stopped by a guard',
};

export interface Event {
  /** ISO, with a UTC offset */
  at: string;
  kind: string;
  text: string;
  detail: string;
  /** `<file>` or `<file>#<anchor>` */
  ref: string;
  routine: boolean;
  source: 'git' | 'runner' | 'host';
  /** machine-readable extras, e.g. a session's minutes */
  data: Record<string, unknown>;
}

function ev(at: string, kind: string, text: string, rest: Partial<Omit<Event, 'at' | 'kind' | 'text'>> = {}): Event {
  return { at, kind, text, detail: '', ref: '', routine: false, source: 'git', data: {}, ...rest };
}

// ---------------------------------------------------------------- gates.log

/** What went wrong in the `block`-th (from 1) `$ <command>` block of a gates.log: its first line that looks
 * like an error, else its last output line, else ''. */
export function firstError(log: string, block: number): string {
  const blocks: string[][] = [];
  for (const line of log.split(/\r\n|\n|\r/)) {
    if (line.startsWith('$ ')) blocks.push([]);
    else if (blocks.length) blocks[blocks.length - 1].push(line);
  }
  if (!(block >= 1 && block <= blocks.length)) return '';
  const output = blocks[block - 1].filter((l) => l.trim() && !EXIT.test(l));
  return output.find((l) => ERROR.test(l)) ?? output[output.length - 1] ?? '';
}

// ---------------------------------------------------------------- git

/** The file at `rev`, '' when it is not there. */
function show(root: string, rev: string, file: string): string {
  return git(['show', `${rev}:${file}`], root, false);
}

function answers(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current = '';
  for (const line of splitLines(text)) {
    if (line.startsWith('## ')) {
      current = /^##\s+(Q\d+)\b/.exec(line)?.[1] ?? '';
    } else {
      const m = ANSWER.exec(line);
      if (m && current) out[current] = m[1];
    }
  }
  return out;
}

function approver(plan: Plan): string {
  return plan.approved.replace(APPROVED_DATE, '').trim();
}

/** [status events but Parked, task events, Parked]: see commitEvents for why they are apart. */
function planEvents(at: string, before: string, after: string, rel: string): [Event[], Event[], Event[]] {
  const next = parsePlan(rel, after);
  const old = before ? parsePlan(rel, before) : null;
  const ref = 'plan.md';
  const status: Event[] = [];
  const parked: Event[] = [];
  if (old === null) status.push(ev(at, 'draft', 'Draft written', { ref }));
  if ((old ? old.status : 'draft') !== next.status) {
    let text = STATUS_TEXT[next.status] ?? '';
    if (next.status === 'approved') {
      const name = approver(next);
      text = name ? `Approved by ${name}` : 'Approved';
    } else if (next.status === 'draft') {
      text = 'Back to draft';
    }
    if (text) (next.status === 'parked' ? parked : status).push(ev(at, 'status', text, { ref }));
  }
  const was = new Map((old?.tasks ?? []).map((t) => [t.number, t]));
  const tasks: Event[] = [];
  for (const t of next.tasks) {
    const prev = was.get(t.number);
    if (t.done && !prev?.done) tasks.push(ev(at, 'tick', `Task ${t.number} ticked: ${t.text}`, { ref, routine: true }));
    if (t.blockedOn && !t.done && (prev ? prev.blockedOn : null) !== t.blockedOn) {
      tasks.push(ev(at, 'blocked', `Task ${t.number} blocked on ${t.blockedOn}`, { ref }));
    }
  }
  return [status, tasks, parked];
}

/** [asked, answered] */
function questionEvents(at: string, before: string, after: string, rel: string): [Event[], Event[]] {
  const old = new Map((before ? parseQuestions(rel, before) : []).map((q) => [q.id, q]));
  const said = answers(after);
  const asked: Event[] = [];
  const answered: Event[] = [];
  for (const q of parseQuestions(rel, after)) {
    const ref = `questions.md#${q.id}`;
    const prev = old.get(q.id);
    if (!prev) asked.push(ev(at, 'asked', `${q.kind === 'assumption' ? 'Assumed' : 'Asked'} ${q.id}: ${q.title}`, { ref }));
    if (SETTLED.includes(q.status) && (!prev || prev.status !== q.status)) {
      answered.push(ev(at, 'answered', `${q.id} ${q.status}`, { detail: said[q.id] ?? '', ref }));
    }
  }
  return [asked, answered];
}

function gateEvent(at: string, after: string, log: string): Event | null {
  const [header] = readHeader(splitLines(after));
  if (header.result === 'pass') return ev(at, 'gate', 'Final gates passed', { ref: 'gates.md' });
  if (header.result === 'none') return ev(at, 'gate', 'No final gates to run: nothing was checked', { ref: 'gates.md' });
  if (header.result !== 'fail') return null;
  const raw = (header.failures ?? '1').trim();
  const failures = /^[+-]?\d+$/.test(raw) ? parseInt(raw, 10) : 1;
  const commands: string[] = [];
  let inCommands = false;
  for (const line of splitLines(after)) {
    if (line.startsWith('## ')) inCommands = line.slice(3).trim() === 'Commands';
    else if (inCommands && line.startsWith('- ')) commands.push(line.slice(2));
  }
  const text = `Final gates failed (${failures} in a row)`;
  for (const [i, cmd] of commands.entries()) {
    if (!cmd.startsWith('fail')) continue;
    if (cmd.startsWith('fail · left files')) { // not a command: it has no block in gates.log
      return ev(at, 'gate', text, { detail: cmd, ref: 'gates.log' });
    }
    const error = firstError(log, i + 1);
    return ev(at, 'gate', text, { detail: error ? `${cmd}: ${error}` : cmd, ref: `gates.log#${i + 1}` });
  }
  return ev(at, 'gate', text, { ref: 'gates.md' });
}

function reviewEvents(at: string, name: string, after: string, rel: string): Event[] {
  const review = parseReview(path.posix.join(rel, name), after);
  const counts = SEVERITIES.map((s) => [review.kept.filter((k) => k[0] === s).length, s] as const)
    .filter(([n]) => n).map(([n, s]) => `${n} ${s}`);
  const detail = `${review.kept.length} kept${counts.length ? ` (${counts.join(', ')})` : ''}`;
  return [ev(at, 'review', `Review round ${review.round}: ${review.verdict || 'no verdict'}`, { detail, ref: name })];
}

function reportEvents(at: string, before: string, after: string): Event[] {
  const next = readHeader(splitLines(after))[0];
  const old = before ? readHeader(splitLines(before))[0] : null;
  if (old !== null && old.status === next.status && old.pr === next.pr) return [];
  return [ev(at, 'report', `Report written: ${next.status ?? ''}`, { detail: next.pr ?? '', ref: 'report.md' })];
}

function commitEvents(root: string, rel: string, commit: string, at: string): Event[] {
  const changed = git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', '--no-renames', commit, '--', rel],
    root, false).split('\n');
  const names = new Set(changed.filter((c) => c.startsWith(`${rel}/`)).map((c) => c.slice(rel.length + 1)));
  const now: Record<string, string> = {};
  const was: Record<string, string> = {};
  for (const name of names) {
    if (['plan.md', 'questions.md', 'gates.md', 'report.md'].includes(name) || REVIEW_FILE.test(name)) {
      now[name] = show(root, commit, `${rel}/${name}`);
      was[name] = show(root, `${commit}^`, `${rel}/${name}`);
    }
  }
  // Within a commit, causes come before effects: an answer before the work it unblocks, a question and the
  // blocked task before the park they cause.
  let status: Event[] = [];
  let tasks: Event[] = [];
  let parked: Event[] = [];
  let asked: Event[] = [];
  let answered: Event[] = [];
  if (now['plan.md']) [status, tasks, parked] = planEvents(at, was['plan.md'], now['plan.md'], `${rel}/plan.md`);
  if (now['questions.md']) [asked, answered] = questionEvents(at, was['questions.md'], now['questions.md'], `${rel}/questions.md`);
  const ticks = tasks.filter((e) => e.kind === 'tick');
  const blocked = tasks.filter((e) => e.kind === 'blocked');
  const later: Event[] = [];
  if (now['gates.md'] && now['gates.md'] !== was['gates.md']) {
    const gate = gateEvent(at, now['gates.md'], show(root, commit, `${rel}/gates.log`));
    if (gate) later.push(gate);
  }
  for (const name of Object.keys(now).filter((n) => REVIEW_FILE.test(n) && now[n] && !was[n]).sort()) {
    later.push(...reviewEvents(at, name, now[name], rel));
  }
  if (now['report.md']) later.push(...reportEvents(at, was['report.md'], now['report.md']));
  const drafts = status.filter((e) => e.kind === 'draft');
  status = status.filter((e) => e.kind !== 'draft');
  return [...drafts, ...answered, ...status, ...ticks, ...asked, ...blocked, ...later, ...parked];
}

/** The changed paths under `rel` in a worktree; `status`: its `git status --porcelain` lines, already read. */
function uncommitted(location: string, rel: string, status?: string[]): string[] {
  // --no-optional-locks: read-only, so it never takes index.lock from a session committing in that worktree
  const lines = status ?? git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', `${rel}/`],
    location, false).split('\n');
  return lines.filter((l) => l.trim()).map((l) => {
    const file = l.trim().replace(/^\S+\s+/, '');
    return file.split(' -> ').pop()?.replace(/^"+|"+$/g, '').trim() ?? file;
  });
}

function ancestor(root: string, branch: string, base: string): boolean {
  try {
    return isAncestor(branch, base, root);
  } catch {
    return false;
  }
}

/** commitEvents, or one event saying the commit's work files could not be read: a file that once broke a
 * parser stays in the history after it is fixed, and must not cost the key its whole timeline. */
function readableCommitEvents(root: string, rel: string, commit: string, at: string): Event[] {
  try {
    return commitEvents(root, rel, commit, at);
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).trim().split('\n')[0];
    const name = e instanceof Error ? e.name : 'Error';
    return [ev(at, 'unreadable', `Commit ${commit.slice(0, 7)}: its work files could not be read`,
      { detail: why ? `${name}: ${why}` : name })];
  }
}

/** The key's commits as events, oldest first, then one `uncommitted` event when `location` is a worktree
 * whose work folder has changes. A committed project reads its repo's history: `branch` null, or one already
 * merged into the base, reads the base's. A private project's work folder is in the home, so its history is
 * the home's whole, whatever the branch. `commits` keeps each commit's events by (work folder, commit id),
 * which never change, so a new commit costs only its own reads; `status`: the worktree's
 * `git status --porcelain` lines for the folder, already read. */
export function gitEvents(p: Project, key: string, branch: string | null, location: string,
  commits?: Map<string, Event[]>, status?: string[]): Event[] {
  const isPrivate = p.kind === 'private';
  const root = isPrivate ? homeOf(p) : p.repo;
  const rel = path.relative(root, workFolder(p, key)).split(path.sep).join('/');
  let range = 'HEAD';
  if (!isPrivate) {
    const base = setting(p.cfg, 'git.base', 'main');
    range = branch === null || ancestor(root, branch, base) ? base : `${base}..${branch}`;
  }
  const events: Event[] = [];
  const log = git(['log', '--reverse', '--format=%H%x00%cI', range, '--', `${rel}/`], root, false);
  for (const line of log.split('\n')) {
    const [commit, at] = line.split('\0');
    if (!commit) continue;
    const slot = JSON.stringify([rel, commit]);
    let found = commits?.get(slot);
    if (found === undefined) {
      found = readableCommitEvents(root, rel, commit, at ?? '');
      commits?.set(slot, found);
    }
    events.push(...found);
  }
  if (!location.startsWith('branch:')) {
    const paths = uncommitted(isPrivate ? root : location, rel, status);
    if (paths.length) {
      events.push(ev(isoLocal(new Date()), 'uncommitted', 'Uncommitted changes in progress', { detail: paths.join(', ') }));
    }
  }
  return events;
}

// ---------------------------------------------------------------- runner and host

function sessionEnd(e: RunEvent, start: number): Event {
  const how = String(e.end ?? '');
  const minutes = e.minutes ?? 0;
  const cost = e.cost_usd;
  const spent = typeof cost === 'number' ? `$${cost.toFixed(2)}` : 'cost unknown';
  const data: Record<string, unknown> = { start };
  for (const k of ['n', 'minutes', 'cost_usd', 'end', 'tail']) data[k] = e[k] ?? null;
  return ev(String(e.at ?? ''), 'session_end', `Session ${e.n ?? ''} ${END_TEXT[how] ?? how}`,
    { detail: `${minutes} min · ${spent}`, ref: `run#${start}`, routine: how === 'ok', source: 'runner', data });
}

/** The runner's ISO `until` as HH:MM in its own offset (the runner writes local time); other text as it is. */
function clock(when: unknown): string {
  const m = /^\d{4}-\d{2}-\d{2}[T ](\d{2}):(\d{2})/.exec(String(when));
  return m ? `${m[1]}:${m[2]}` : String(when);
}

function sessionStart(e: RunEvent, start: number, retry: boolean): Event {
  return ev(String(e.at ?? ''), 'session_start', `Session ${e.n ?? ''} started`,
    { ref: `run#${start}`, source: 'runner', data: { n: e.n ?? null, start, retry } });
}

/** A session_start and a session_end event per session, plus wait, merge and outcome events, from the runner's log.
 * A session is named by its session_start's place in the log (`start` in `data`, and the `run#<start>` ref),
 * since its number starts again at 1 each run. A session_start with the number of the one before it, after a
 * wait, is that session tried again (`retry`). The end carries the session's minutes, cost and tail in `data`. */
export function runnerEvents(events: RunEvent[]): Event[] {
  const out: Event[] = [];
  let start = -1;
  let waited = false;
  events.forEach((e, i) => {
    if (e.kind === 'session_start') {
      out.push(sessionStart(e, i, waited && start >= 0 && events[start].n === e.n));
      start = i;
      waited = false;
    } else if (e.kind === 'session_end') {
      out.push(sessionEnd(e, start >= 0 ? start : i));
    } else if (e.kind === 'wait') {
      waited = true;
      out.push(ev(String(e.at ?? ''), 'wait', `Waiting until ${clock(e.until ?? '')}`,
        { detail: String(e.why ?? ''), source: 'runner' }));
    } else if (e.kind === 'answer_recorded') {
      out.push(ev(String(e.at ?? ''), 'answered', `${String(e.id ?? '')} answered on the board`, { source: 'runner' }));
    } else if (e.kind === 'run_started' && e.source === 'board') {
      out.push(ev(String(e.at ?? ''), 'started', 'run started from the board', { source: 'runner' }));
    } else if (e.kind === 'merge') {
      const text = String(e.text ?? '');
      out.push(ev(String(e.at ?? ''), 'merge', text.charAt(0).toUpperCase() + text.slice(1), { source: 'runner' }));
    } else if (e.kind === 'outcome') {
      waited = false;
      out.push(ev(String(e.at ?? ''), 'outcome', `Run ended: ${e.result ?? ''}`,
        { detail: String(e.detail ?? ''), source: 'runner' }));
    }
  });
  return out;
}

/** Opened, merged and closed times of a pull request; CI and review state have no time, so they are not
 * events. */
export function hostEvents(pr: PR | null): Event[] {
  if (pr === null) return [];
  const out: Event[] = [];
  const stamps: Array<[string, string, string, string]> = [
    [pr.createdAt, 'pr', `PR #${pr.number} opened`, pr.url],
    [pr.mergedAt, 'merged', 'Merged', ''],
    [pr.mergedAt ? '' : pr.closedAt, 'closed', 'Closed without merging', ''],
  ];
  for (const [stamp, kind, text, detail] of stamps) {
    if (stamp) out.push(ev(stamp, kind, text, { detail, source: 'host' }));
  }
  return out;
}

const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** One list, oldest first; events at the same time keep the order they came in. An event whose `at` is not
 * a time with an offset (a damaged log line) is left out, so it cannot break the whole timeline. */
export function merge(...lists: Event[][]): Event[] {
  const stamped: Array<[number, Event]> = [];
  for (const events of lists) {
    for (const e of events) {
      if (!WITH_OFFSET.test(e.at)) continue; // one without an offset cannot be ordered against the rest
      const when = Date.parse(e.at.replace(' ', 'T'));
      if (!Number.isNaN(when)) stamped.push([when, e]);
    }
  }
  stamped.sort((a, b) => a[0] - b[0]);
  return stamped.map(([, e]) => e);
}
