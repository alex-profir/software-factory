/** The answers given on the board: recording them in the work's files, and whether they let it go on. */
import fs from 'node:fs';
import path from 'node:path';
import { type Config, get } from '../config.ts';
import { GateRefused } from '../errors.ts';
import { git } from '../git.ts';
import { readInbox, refuseInbox, removeInbox, writeInbox } from '../inbox.ts';
import { recordAnswer } from '../record.ts';
import type { RunEvent } from '../status.ts';
import { type Project, baseConfig, workFolder, writeRecord } from '../store.ts';
import { type Plan, QUESTION, progress } from '../work.ts';
import type { Halt } from './outcome.ts';

const NOTHING_FREED = 'the answers free no task';
const GATES_EMPTY = 'its plan sets the gates: build it in a session';
export const WAITED = 'questions.md or plan.md has changes a stopped session left; the answer is recorded after the next '
  + 'session takes them over';

/** build (the default); answered: the board started the run for an answer, so it builds only if recording freed a
 * task; apply: one session first applies the recorded answers and builds nothing (on a draft too), then the run
 * builds as a build run would */
export type RunMode = 'build' | 'answered' | 'apply';

/** What recording the inbox did: the items recorded, whether that freed a task (or recorded an overturn), whether
 * one recorded was sent to be applied now (`way: apply`), and whether it stopped at changes a session left in
 * questions.md or plan.md. */
export interface Recording {
  ids: string[];
  freed: boolean;
  apply: boolean;
  waited: boolean;
}

/** Why the runner will not take this plan; '' when it will. `draft`: apply mode, the only one that takes a draft
 * (its session only applies answers). */
export function refusal(plan: Plan, draft = false): string {
  const status = plan.status || 'missing';
  if (draft && status === 'draft') return '';
  if (!['approved', 'building', 'review', 'ready'].includes(status) && !(status === 'parked' && progress(plan)[1])) {
    return `status is ${status}${status === 'parked' ? ' and every open task is blocked' : ''}`;
  }
  return plan.approved ? '' : `status is ${status} but plan.md has no approved: line`;
}

/** The answers the key's status log says were recorded and not yet applied: each `answer_recorded` id that no
 * session given it (`session_start` naming it in `answers`) ended `ok` after. A run names them to its sessions, as
 * it names those it records itself. */
export function unapplied(events: RunEvent[]): string[] {
  let named: string[] = [];
  let given: unknown[] = [];
  for (const e of events) {
    if (e.kind === 'answer_recorded' && typeof e.id === 'string' && !named.includes(e.id)) named.push(e.id);
    else if (e.kind === 'session_start') given = Array.isArray(e.answers) ? e.answers : [];
    else if (e.kind === 'session_end') {
      if (e.end === 'ok') named = named.filter((id) => !given.includes(id));
      given = [];
    }
  }
  return named;
}

/** The base config's gates.every and gates.final are both empty: the plan then has a gates task, which only a
 * session may build. */
export function gatesEmpty(wp: Project): boolean {
  let cfg: Config;
  try {
    cfg = baseConfig(wp).cfg;
  } catch (e) {
    if (e instanceof GateRefused) return false; // the gate refuses it later, with the reason
    throw e;
  }
  const empty = (key: string) => {
    try {
      const v = get(cfg, key);
      return Array.isArray(v) ? v.length === 0 : !v;
    } catch {
      return true;
    }
  };
  return empty('gates.every') && empty('gates.final');
}

/** Where a run writes what happens to a key: its output, and the key's status log. */
export interface Journal {
  log(key: string, text: string): void;
  note(key: string, kind: string, fields?: Record<string, unknown>): void;
}

/** The inbox of one repo's keys. `status`: the folder that holds it. */
export class Answers {
  status: string;
  mode: RunMode;
  journal: Journal;

  constructor(status: string, mode: RunMode, journal: Journal) {
    this.status = status;
    this.mode = mode;
    this.journal = journal;
  }

  waiting(key: string): boolean {
    return readInbox(this.status, key).length > 0;
  }

  /** Mark the key's waiting answers with why this run could not take them; they stay for the next run. */
  refuse(key: string, why: string): void {
    try {
      refuseInbox(this.status, key, why);
    } catch { /* the answers stay either way */ }
  }

  /** Record the key's inbox into its questions.md and plan.md (report.md too for a confirm), one commit per
   * answer, in item order. `wt` is the worktree of a committed project, null for a private one. An item no longer
   * open is dropped, never overwritten. Stops at changes a session left in questions.md or plan.md, and when a
   * commit is refused (every entry left then carries why). */
  record(wp: Project, key: string, wt: string | null): Recording {
    const r: Recording = { ids: [], freed: false, apply: false, waited: false };
    const folder = workFolder(wp, key);
    const qFile = path.join(folder, 'questions.md');
    const pFile = path.join(folder, 'plan.md');
    const rFile = path.join(folder, 'report.md');
    const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
    for (const e of readInbox(this.status, key)) {
      if (wt !== null && wp.kind === 'committed' && git(['status', '--porcelain', '--', qFile, pFile], wt, false)) {
        r.waited = true; // the next session takes those changes over; recording waits until after it
        break;
      }
      const questions = read(qFile) ?? '';
      const plan = read(pFile) ?? '';
      const report = read(rFile);
      if (!questions.split(/\r\n|\n|\r/).some((l) => QUESTION.exec(l)?.[1] === e.id)) { // not settled: kept
        const why = `${e.id} is not in questions.md`;
        try {
          writeInbox(this.status, key, { ...e, refused: why });
        } catch { /* the answer stays either way */ }
        this.journal.log(key, `the answer to ${e.id} was not recorded: ${why}`);
        continue;
      }
      const done = recordAnswer(questions, plan, report, e);
      if (done === null) { // the item is there and no longer open
        removeInbox(this.status, key, e.id);
        this.journal.log(key, `${e.id} was already settled; the board's answer was dropped`);
        continue;
      }
      const texts: Record<string, string> = { [qFile]: done.questions };
      if (done.plan !== plan) texts[pFile] = done.plan;
      if (report !== null && done.report !== null && done.report !== report) texts[rFile] = done.report;
      try {
        writeRecord(wp, baseConfig(wp).cfg, key, `answer ${e.id}`, `the answer to ${e.id}`, texts);
      } catch (err) {
        if (!(err instanceof GateRefused)) throw err;
        this.refuse(key, err.message);
        this.journal.log(key, `the answer to ${e.id} was not recorded: ${err.message}`);
        break;
      }
      this.journal.note(key, 'answer_recorded', { id: e.id, way: e.way, source: e.source ?? 'board' });
      this.journal.log(key, `${e.id} answered ${e.source === 'cli' ? 'with asf answer' : 'on the board'}; recorded`);
      removeInbox(this.status, key, e.id);
      r.ids.push(e.id);
      if (done.freed.length || done.newTask) r.freed = true;
      if (e.way === 'apply') r.apply = true;
    }
    return r;
  }

  /** After the first record, when the plan's status was not judged yet: [result, why] to end the work with, or
   * null to start a session. A run the board started builds only if recording freed a task; in apply mode, a
   * session applies what was recorded, and the plan is judged after it. */
  afterRecord(wp: Project, key: string, plan: Plan, r: Recording): Halt | null {
    const { mode } = this;
    if (mode === 'apply' && r.ids.length) return null; // a session follows: it takes over what recording waited on
    const why = refusal(plan);
    let ended: Halt | null = null;
    if (mode !== 'build') { // answered, or apply with nothing recorded to apply
      if (!r.freed) ended = ['recorded', NOTHING_FREED];
      else if (gatesEmpty(wp)) ended = ['recorded', GATES_EMPTY];
      else if (why) ended = ['recorded', why];
    } else if (why) {
      ended = [r.ids.length ? 'recorded' : 'refused', why];
    }
    if (ended && r.waited) this.refuse(key, WAITED); // no session follows to take the changes over
    return ended;
  }
}
