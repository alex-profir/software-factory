/** Builds one key: fresh sessions one after another in its worktree, with the final gates between them, until the
 * work is finished, waits for the owner, or a limit ends it. */
import fs from 'node:fs';
import path from 'node:path';
import { setting } from '../config.ts';
import { GateRefused, GateStopped } from '../errors.ts';
import { parkOn } from '../gates.ts';
import { git, why as whyGit } from '../git.ts';
import type { ProjectServers } from '../servers.ts';
import { type SessionEnd, runSession } from '../session.ts';
import { appendActivity, isoLocal, readKey, startActivity, updateRun } from '../status.ts';
import { type Project, baseConfig, findProject, workFolder } from '../store.ts';
import { type Plan, parsePlan, progress } from '../work.ts';
import { type Recording, WAITED, refusal, unapplied } from './answers.ts';
import { type AfterGate, FinalGates } from './final-gates.ts';
import { type Guarded, guarded, tripped } from './guard.ts';
import { hhmm, resetWait } from './limits.ts';
import { leftByRunner } from './locks.ts';
import { type Outcome, finish, outcome } from './outcome.ts';
import { AFTER_CUT, ANSWERED, APPLY, GATE_FAILED_START, LEFT, LEFT_APPLY, PROMPT } from './prompts.ts';
import type { Repo } from './repo.ts';

const CUT_APPLY = 'the apply session was cut before it ended; its answers may be applied only in part';
const GUARD = 'a session changed the config or an approval line';
const NO_PLUGIN = 'the asf plugin is not loaded in run sessions; install it at user scope (see the README)';
const MAX_WAITS = 30;
const OUTAGE = new Set(['overloaded', 'server_error']);
const FIRST_BACKOFF_S = 60;
const MAX_BACKOFF_S = 900;

/** How many review rounds the work folder records (its review-<n>.md files). */
function rounds(folder: string): number {
  try {
    return fs.readdirSync(folder).filter((n) => /^review-\d+\.md$/.test(n)).length;
  } catch {
    return 0;
  }
}

/** "claude exited …"-style detail: what ended the session and its last output. */
function failed(what: string, tail: string[], why = ''): string {
  const lines = tail.slice(-20);
  return `${why}${what}${lines.length ? '; last output:\n' + lines.map((x) => '    ' + x).join('\n') : ' with no output'}`;
}

/** What ended a failed session, for its detail. */
function ending(e: SessionEnd): string {
  if (e.error === 'start') return 'claude could not start';
  return e.error ? `claude ended with ${e.error}` : 'claude ended without a successful result';
}

export interface BuildStart {
  key: string;
  /** the worktree, or with `inPlace` the main checkout or workspace folder */
  wt: string;
  servers: ProjectServers;
  /** the plan's status was not judged yet: record the inbox first and judge it then */
  decide: boolean;
  /** the answers already recorded in this run */
  recorded: string[];
  /** apply mode on a private draft: `wt` is not a worktree, so its changes are never a session's */
  inPlace: boolean;
}

/** One session as the build loop judges it. */
interface Session {
  end: SessionEnd;
  /** the answers it was told to apply */
  given: string[];
  /** it applied answers to a draft */
  onDraft: boolean;
  minutes: number;
  /** what it cost; null when it gave no result */
  used: number | null;
}

/** How a session ended, as the status log records it; the loop acts on it. */
type Verdict = 'guard' | 'stopped' | 'cut' | 'budget' | 'usage-limit' | 'api-error' | 'exit' | 'ok';

export class Build {
  repo: Repo;
  key: string;
  wt: string;
  servers: ProjectServers;
  inPlace: boolean;
  wp: Project;
  folder: string;
  /** see leftByRunner; null in place */
  marker: string | null;
  guard: Guarded;
  gates: FinalGates;

  sessions = 0;
  cost = 0;
  /** sessions whose cost is not known */
  unknown = 0;

  /** the next session applies the recorded answers and builds nothing */
  applying: boolean;
  /** answers recorded, in this run or an earlier one, and not yet seen by a session that ended well */
  named: string[];
  /** the inbox was just recorded: the next session needs no look at it */
  inboxRead: boolean;
  lastRecording: Recording | null = null;
  /** the inbox was recorded just before the work ended */
  recordedAtExit = false;

  /** what the last session or gate leaves for the next prompt */
  afterCut = false;
  note = '';

  /** progress: more tasks ticked, a new status, or one more review round (which `review.max_rounds` bounds) */
  ticked = 0;
  planStatus = '';
  reviewed = 0;
  /** sessions in a row without progress */
  idle = 0;

  waits = 0;
  backoff = FIRST_BACKOFF_S;

  constructor(repo: Repo, start: BuildStart) {
    this.repo = repo;
    this.key = start.key;
    this.wt = start.wt;
    this.servers = start.servers;
    this.inPlace = start.inPlace;
    this.inboxRead = start.decide;
    this.wp = findProject(start.wt, repo.opts.env);
    this.folder = workFolder(this.wp, start.key);
    this.marker = start.inPlace ? null : leftByRunner(start.wt);
    this.applying = repo.opts.mode === 'apply';
    this.guard = guarded(this.wp, start.key);
    this.gates = new FinalGates(this.wp, start.wt, start.key, repo.settings.gateAttempts, repo.opts.clock,
      repo.opts.stop, (text) => repo.log(start.key, text));
    const earlier = unapplied(readKey(repo.status, start.key));
    this.named = [...new Set([...earlier, ...start.recorded])];
  }

  plan(): Plan {
    return parsePlan(path.join(this.folder, 'plan.md'));
  }

  /** The worktree has uncommitted changes. */
  dirty(): boolean {
    return Boolean(git(['status', '--porcelain'], this.wt, false));
  }

  finish(result: string, why = ''): Outcome {
    return finish(this.key, this.folder, result, why, this.sessions, this.cost, this.unknown);
  }

  fail(why: string): Outcome {
    return outcome(this.key, 'failed', why, this.sessions, this.cost);
  }

  /** Record the board's waiting answers. */
  takeInbox(): Recording {
    const r = this.repo.answers.record(this.wp, this.key, this.wt);
    this.named.push(...r.ids.filter((id) => !this.named.includes(id)));
    this.lastRecording = r;
    return r;
  }

  /** Count progress from the plan as it is now. */
  resetProgress(plan: Plan): void {
    this.ticked = progress(plan)[0];
    this.planStatus = plan.status;
    this.idle = 0;
  }

  async run(): Promise<Outcome> {
    if (this.inboxRead) { // the plan's status was not judged yet
      const ended = this.decide();
      if (ended) return ended;
    }
    this.resetProgress(this.plan());
    this.reviewed = rounds(this.folder);
    let o: Outcome | null = null;
    while (o === null) o = await this.step();
    return this.close(o);
  }

  /** Record the inbox, then judge the plan: the end of the work, or null to build. */
  decide(): Outcome | null {
    const r = this.takeInbox();
    const ended = this.repo.answers.afterRecord(this.wp, this.key, this.plan(), r);
    if (!ended) return null;
    if (ended[0] === 'refused') return outcome(this.key, ...ended);
    if (ended[0] !== 'recorded' || !r.ids.length) return this.finish(...ended);
    // the work has no session left to push what was recorded: a PR shows the answer once it is pushed
    const notPushed = this.pushNoted();
    return this.finish(ended[0], notPushed ? `${ended[1]}; not pushed: ${notPushed}` : ended[1]);
  }

  /** One session and what follows from it: how the work ends, or null to go on. */
  async step(): Promise<Outcome | null> {
    const halt = this.repo.halt(this.sessions);
    if (halt) return this.finish(...halt);
    if (!this.inboxRead) this.takeInbox();
    this.inboxRead = false;

    const s = await this.session();
    const e = s.end;
    const plan = this.plan();
    const changed = tripped(this.wp, this.guard, guarded(this.wp, this.key));
    const verdict = this.judge(e, plan, changed);
    this.record(s, verdict);

    if (verdict === 'guard') return this.fail(`${GUARD} (${changed})`);
    if (verdict === 'stopped') return null; // the halt check ends the work
    if (e.plugins !== null && !e.plugins.includes('asf')) return this.fail(NO_PLUGIN);
    if (e.needsAuth.length) {
      return s.onDraft ? this.finish('applied', `${e.needsAuth.join(', ')} not signed in`) : this.parkSignIn(e.needsAuth);
    }
    if (verdict === 'usage-limit' || verdict === 'api-error') return this.wait(verdict, e);
    if (verdict === 'exit' && !this.settled(plan)) { // no retry fixes the other errors
      const waited = e.error === 'rate_limit' || OUTAGE.has(e.error ?? '') ? `${this.waits} waits used; ` : '';
      return this.fail(failed(ending(e), e.tail, waited));
    }
    const cut = verdict === 'cut' || verdict === 'budget'; // the session's budget ends it like the ceiling
    return this.applying ? this.afterApply(plan, cut) : this.afterBuild(plan, cut);
  }

  /** Run the next session to its end, and count its cost. */
  async session(): Promise<Session> {
    const { repo, key, wt, wp } = this;
    const { opts, settings } = repo;
    const given = [...this.named];
    const now = this.plan();
    // an apply session on a draft never parks it: a parked plan with no approved: line is no plan asf takes
    const onDraft = this.applying && (this.inPlace || now.status === 'draft');
    // review, final gates and PR are routine: a session that starts there runs on loop.review's model, unless the
    // work is high risk, where the cheaper model kept fewer of the reviewers' findings
    const reviewing = !this.applying && ['review', 'ready'].includes(now.status) && now.risk !== 'high';
    this.sessions += 1;
    repo.note(key, 'session_start', { n: this.sessions, ...(given.length ? { answers: given } : {}) });
    try {
      startActivity(repo.status, key);
    } catch { /* never fail a run */ }
    const began = opts.clock();
    repo.log(key, `session ${this.sessions} started in ${wt}`);
    // changes an earlier session left (a wait, an error, a stopped run): this session takes them over
    const left = !this.afterCut && this.marker !== null && fs.existsSync(this.marker) && this.dirty();
    if (this.marker !== null) fs.writeFileSync(this.marker, ''); // kept while a session leaves changes, also when the runner is killed mid-session
    // the session cap, and never more than the run has left
    const { usdRun, spent } = repo.shared;
    const cap = usdRun ? Math.min(settings.maxUsd || Infinity, usdRun - spent) : settings.maxUsd || null;
    const abort = new AbortController();
    const onStop = () => abort.abort();
    opts.stop?.addEventListener('abort', onStop, { once: true });
    if (opts.stop?.aborted) abort.abort();
    let end: SessionEnd;
    try {
      end = await runSession(opts.start, {
        prompt: this.prompt(given, left), cwd: wt,
        env: { ...opts.env, ASF_UNATTENDED: '1', ...settings.budgetEnv,
          ...(this.servers.connectorsOff ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } : {}) },
        claudeBin: repo.claudeBin, permissionMode: settings.permissionMode,
        model: reviewing ? settings.reviewModel ?? settings.model : settings.model,
        effort: reviewing ? settings.reviewEffort ?? settings.effort : settings.effort,
        maxBudgetUsd: cap,
        additionalDirectories: wp.kind === 'private' ? [wp.dataRoot] : [], mcpServers: this.servers.servers, abort,
        stderr: () => {},
        activity: (line) => {
          try {
            appendActivity(repo.status, key, opts.clock(), line);
          } catch { /* never fail a run */ }
        },
      }, settings.ceiling, Object.keys(this.servers.servers));
    } finally {
      opts.stop?.removeEventListener('abort', onStop);
    }
    if (this.marker !== null && !this.dirty()) fs.rmSync(this.marker, { force: true });
    const minutes = Math.floor((opts.clock().getTime() - began.getTime()) / 60000);
    const used = this.pay(end, cap, minutes);
    return { end, given, onDraft, minutes, used };
  }

  prompt(given: string[], left: boolean): string {
    if (this.applying) {
      return APPLY(this.key, given, this.wp.kind === 'private' ? this.wp.dataRoot : null) + (left ? LEFT_APPLY : '');
    }
    return PROMPT(this.key) + (this.afterCut ? AFTER_CUT : left ? LEFT : '') + this.note
      + (given.length ? ANSWERED(given) : '');
  }

  /** Add the session's cost to the key's and the run's, and log its end; the cost, null when it is not known. */
  pay(e: SessionEnd, cap: number | null, minutes: number): number | null {
    const used = e.error === 'start' ? 0 : e.cost; // a session that never started cost nothing
    const counted = used === null ? cap ?? 0 : used; // no result: the session's cap bounds it
    this.cost += counted;
    this.repo.shared.spent += counted;
    this.unknown += used === null ? 1 : 0;
    const price = used !== null ? `$${used.toFixed(2)}` : 'cost unknown' + (counted ? ` (counted as $${counted})` : '');
    const how = e.ok ? 'ok' : this.repo.opts.stop?.aborted ? 'stopped' : e.budget ? 'budget' : e.error ?? 'error';
    this.repo.log(this.key, `session ${this.sessions} ended: ${how}, ${price}, ${minutes} min`
      + `${e.cut ? ', cut at the context ceiling' : ''}`);
    return used;
  }

  /** The session itself finished or parked the work: its plan decides then, not an error it ended with. */
  settled(plan: Plan): boolean {
    return ['done', 'partial', 'parked'].includes(plan.status) && plan.status !== this.planStatus;
  }

  judge(e: SessionEnd, plan: Plan, changed: string): Verdict {
    if (changed) return 'guard';
    if (this.repo.opts.stop?.aborted) return 'stopped';
    if (e.cut) return 'cut';
    if (e.budget) return 'budget';
    if (e.ok) return 'ok';
    if (this.settled(plan) || this.waits === MAX_WAITS) return 'exit';
    if (e.error === 'rate_limit') return 'usage-limit';
    return e.error !== null && OUTAGE.has(e.error) ? 'api-error' : 'exit';
  }

  /** Write the session's end to the status log and the run file. */
  record(s: Session, verdict: Verdict): void {
    const e = s.end;
    this.repo.note(this.key, 'session_end', { n: this.sessions, minutes: s.minutes, cost_usd: s.used, end: verdict,
      ...(e.sessionId === null ? {} : { session_id: e.sessionId }), ...(e.usage === null ? {} : { usage: e.usage }),
      ...(verdict === 'ok' ? {} : { tail: e.tail.slice(-20) }) });
    if (verdict === 'ok') this.named = this.named.filter((id) => !s.given.includes(id)); // that session applied them
    const { runFile, spent } = this.repo.shared;
    if (runFile) { // the board's run line shows the spend as it goes
      try {
        updateRun(runFile, { spent });
      } catch { /* never fail a run */ }
    }
  }

  /** Wait out a usage limit or an outage, no later than loop.stop_at. */
  async wait(why: 'usage-limit' | 'api-error', e: SessionEnd): Promise<null> {
    const { opts, shared } = this.repo;
    let seconds: number;
    if (why === 'usage-limit') {
      seconds = resetWait(e.resetsAt, opts.clock(), opts.env);
      this.backoff = FIRST_BACKOFF_S;
    } else {
      seconds = this.backoff;
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_S);
    }
    this.sessions -= 1; // a session that waits does not count
    this.waits += 1;
    if (shared.stop) seconds = Math.max(0, Math.min(seconds, (shared.stop.getTime() - opts.clock().getTime()) / 1000));
    const until = new Date(opts.clock().getTime() + seconds * 1000);
    this.repo.log(this.key, `${why === 'usage-limit' ? 'usage limit' : 'API error'}; next try at ${hhmm(until)}`);
    this.repo.note(this.key, 'wait', { until: isoLocal(until), why });
    await opts.sleep(seconds);
    return null;
  }

  /** After the apply session: the plan's status now decides whether the run builds. */
  afterApply(plan: Plan, cut: boolean): Outcome | null {
    this.applying = false;
    const why = refusal(plan);
    if (why || this.inPlace) { // in place, in the owner's main checkout, the run never builds
      if (this.takeInbox().apply) { // an answer sent during it to be applied now: its own apply session follows
        this.applying = true;
        this.inboxRead = true;
        return null;
      }
      return this.finish('applied', [why, cut ? CUT_APPLY : ''].filter(Boolean).join('; '));
    }
    this.afterCut = cut;
    this.resetProgress(plan);
    return null;
  }

  /** After a session that built, reviewed or finished: gate when it is time, and stop when nothing moves. */
  async afterBuild(plan: Plan, cut: boolean): Promise<Outcome | null> {
    const fixing = this.note.startsWith(GATE_FAILED_START); // this session followed a failed gate
    let g: AfterGate;
    try {
      g = await this.gates.after(plan.status, cut);
    } catch (e) {
      if (!(e instanceof GateStopped)) throw e;
      if (this.dirty()) fs.writeFileSync(leftByRunner(this.wt), ''); // the gate's, not the owner's
      return null; // the halt check ends the work
    }
    if (g.stop) {
      const atExit = ['parked', 'done', 'partial'].includes(g.stop[0]);
      if (atExit && this.takeInbox().freed) { // an answer sent during the last session freed a task: go on
        this.note = '';
        this.afterCut = cut;
        this.inboxRead = true;
        this.resetProgress(this.plan());
        return null;
      }
      this.recordedAtExit = atExit;
      return this.finish(...g.stop);
    }
    this.note = g.note;
    this.afterCut = cut || g.refused;
    const ticked = progress(plan)[0];
    const reviewed = rounds(this.folder);
    const moved = ticked > this.ticked || plan.status !== this.planStatus || reviewed > this.reviewed || g.flipped;
    this.idle = moved ? 0 : this.idle + (fixing ? 0 : 1);
    this.ticked = ticked;
    this.planStatus = plan.status;
    this.reviewed = reviewed;
    return this.idle >= 2
      ? this.finish('stalled', 'no task ticked, no status change and no review round in two sessions in a row') : null;
  }

  /** The last look at the inbox. No run holds the key once this one ends: an answer sent during its last session is
   * recorded when no session could follow anyway (capped, stalled, applied), else it carries why this run could not
   * take it. */
  close(o: Outcome): Outcome {
    if (['capped', 'stalled', 'applied'].includes(o.result)) {
      this.takeInbox();
      this.recordedAtExit = true;
    }
    if (!this.recordedAtExit) this.repo.answers.refuse(this.key, o.detail.split('\n')[0]);
    else if (this.lastRecording?.waited) this.repo.answers.refuse(this.key, WAITED);
    // finished work has no session left to push an answer recorded at its exit, nor applied work what its apply
    // session committed; unfinished work is pushed by the session that finishes it
    const finished = (o.result === 'done' || o.result === 'partial') && this.recordedAtExit && this.lastRecording?.ids.length;
    if (o.result === 'applied' || finished) {
      const notPushed = this.pushNoted();
      if (notPushed) {
        const [first, ...rest] = o.detail.split('\n');
        o.detail = [`${first}; not pushed: ${notPushed}`, ...rest].join('\n');
      }
    }
    return o;
  }

  /** push(), with a failure in the status log. */
  pushNoted(): string {
    const why = this.push();
    if (why) this.repo.note(this.key, 'push_failed', { why });
    return why;
  }

  /** Push the worktree's branch to its upstream, so an answer recorded on finished work reaches its PR. '' when
   * pushed or nothing to push (a private project, no git host, no upstream); else why it was not. */
  push(): string {
    const { wp, wt } = this;
    if (wp.kind !== 'committed' || setting(baseConfig(wp).cfg, 'git.provider', 'none') === 'none') return '';
    if (!git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], wt, false)) return '';
    try {
      // unattended: never wait for credentials (the key's lock is held), never wait forever
      git(['push'], wt, true, { env: { ...this.repo.opts.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 60000 });
    } catch (e) {
      return whyGit(e);
    }
    return '';
  }

  /** A handed-over server that needs signing in: park the work on a question; a run cannot sign in. */
  parkSignIn(names: string[]): Outcome {
    const { wp, key } = this;
    const list = names.join(', ');
    const detail = `${list} not signed in`;
    try {
      parkOn(wp, baseConfig(wp).cfg, key, `sign in to ${list}`, [
        `The MCP server ${list} is not signed in, so a run cannot reach it. What would unblock it?`,
        `1. Sign in to it once with /mcp in Claude Code in ${this.repo.main} (recommended)`,
        "2. Remove it from this project's servers",
      ], 'park on a server that is not signed in');
    } catch (e) {
      if (e instanceof GateRefused) return this.fail(`${detail}; ${e.message}`);
      throw e;
    }
    return outcome(key, 'parked', detail, this.sessions, this.cost);
  }
}
