/** One repo of a run: decides whether a key can be built there, places it in a worktree and starts its build. */
import fs from 'node:fs';
import path from 'node:path';
import { type Config, get, setting } from '../config.ts';
import { GateRefused } from '../errors.ts';
import { GitError, type Worktree, git, resolvePath, why as whyGit, worktrees } from '../git.ts';
import { mergeKey, mergeLine } from '../merge/merge.ts';
import { projectServers } from '../servers.ts';
import type { StartSession } from '../session.ts';
import { appendEvent, isoLocal, runsDir, treesDir } from '../status.ts';
import { type Project, branchForKey, freshBase, workFolder } from '../store.ts';
import { type Plan, parsePlan } from '../work.ts';
import { Answers, type Recording, type RunMode, refusal } from './answers.ts';
import { Build } from './build.ts';
import { type SessionSettings, hhmm, sessionSettings } from './limits.ts';
import { leftByRunner, lockPid, pidAlive, pidFile } from './locks.ts';
import { type Halt, type Outcome, finish, outcome } from './outcome.ts';

/** The start of the reason of a run that finds another run building its key. */
const HELD = 'another run is building it (see ';
const NO_JIRA = 'ANTHROPIC_API_KEY is set, so claude.ai connectors do not load in sessions, and this project has no '
  + 'Atlassian server of its own; add one for this project, or unset ANTHROPIC_API_KEY to run on the Claude login';

export interface RunOptions {
  start: StartSession;
  claudeBin: string | null;
  clock: () => Date;
  sleep: (seconds: number) => Promise<void>;
  /** the run's output, whole lines with their newline */
  out: (text: string) => void;
  env: NodeJS.ProcessEnv;
  dryRun?: boolean;
  /** aborted on SIGTERM or SIGINT, its name the reason: the session or gate in progress is stopped */
  stop?: AbortSignal;
  /** build when absent */
  mode?: RunMode;
}

/** What every runner of one `run` shares: the run's spend and its run file, and the limits of the whole run,
 * read once from the project's own sections. */
export interface RunShared {
  spent: number;
  runFile: string | null;
  /** loop.max_usd_per_run; 0: no cap */
  usdRun: number;
  /** loop.stop_at as a time; null: none */
  stop: Date | null;
}

/** Where a key's work is, and where it would be built. */
interface Place {
  plan: Plan;
  /** null: in place, with no branch */
  branch: string | null;
  /** a workspace project's branch is made at the first build, from the base as it is then */
  create: boolean;
  /** apply mode on a private draft with no branch: applying touches only the home, so the session runs in the repo's
   * main checkout (the workspace folder of a workspace project), where it finds its project; no branch and no
   * worktree are made */
  inPlace: string | null;
  /** the answers already recorded: a private project's need no worktree */
  recorded: Recording | null;
}

type Refuse = (why: string) => Outcome;

export class Repo {
  /** its main checkout */
  main: string;
  p: Project;
  cfg: Config;
  opts: RunOptions;
  mode: RunMode;
  claudeBin: string;
  settings: SessionSettings;
  shared: RunShared;
  trees: string;
  status: string;
  answers: Answers;

  constructor(main: string, p: Project, claudeBin: string, opts: RunOptions, shared: RunShared) {
    this.main = main;
    this.p = p;
    this.cfg = p.cfg;
    this.opts = opts;
    this.mode = opts.mode ?? 'build';
    this.claudeBin = claudeBin;
    this.settings = sessionSettings(p.cfg);
    this.shared = shared;
    this.trees = treesDir(p, main);
    this.status = runsDir(p, main);
    this.answers = new Answers(this.status, this.mode, this);
  }

  log(key: string, text: string): void {
    this.opts.out(`${hhmm(this.opts.clock())} ${key}: ${text}\n`);
  }

  /** Append an event to the key's status log; a full or read-only disk must not fail a run. */
  note(key: string, kind: string, fields: Record<string, unknown> = {}): void {
    try {
      appendEvent(this.status, key, { at: isoLocal(this.opts.clock()), kind, ...fields });
    } catch { /* never fail a run */ }
  }

  /** [result, why] when no further session may start. */
  halt(sessions: number): Halt | null {
    const { usdRun, spent, stop: stopAt } = this.shared;
    const signal = this.opts.stop;
    if (signal?.aborted) return ['stopped', `stopped by ${typeof signal.reason === 'string' ? signal.reason : 'SIGTERM'}`];
    if (stopAt && this.opts.clock() >= stopAt) return ['stopped', 'loop.stop_at passed'];
    const { maxSessions } = this.settings;
    if (sessions >= maxSessions) return ['capped', `loop.max_sessions (${maxSessions}) reached`];
    if (usdRun && spent >= usdRun) return ['capped', `loop.max_usd_per_run ($${usdRun}) reached`];
    return null;
  }

  /** Refuse the key, or place its work in a worktree and build it. Dry run: print where it would run, return null. */
  async one(key: string, dryRun: boolean): Promise<Outcome | null> {
    // answers from the board wait: the plan's status is judged once they are recorded, and a refusal before that
    // is written on them
    const defer = !dryRun && (this.mode !== 'build' || this.answers.waiting(key));
    const refuse: Refuse = (why) => {
      // a live run holding the key records the answers itself: marking them refused would only hide them
      if (defer && !why.startsWith(HELD)) this.answers.refuse(key, why);
      return outcome(key, 'refused', why);
    };
    if (!dryRun && this.mode !== 'build') this.note(key, 'run_started', { source: 'board' });
    const place = this.p.kind === 'private' ? this.placeFromHome(key, defer, refuse) : this.placeFromBranch(key, refuse);
    if ('result' in place) return place;
    const { branch, inPlace } = place;
    const pid = pidFile(this.main, key);
    const tree = inPlace === null ? worktrees(this.main).find((t) => t.branch === branch) : undefined;
    const why = this.obstacle(place, tree, pid, defer);
    if (why) return refuse(why);
    const servers = projectServers(this.main, this.opts.env); // read once: every session of the key gets the same
    if (this.opts.env.ANTHROPIC_API_KEY && setting(this.cfg, 'tickets.provider', '') === 'jira' && !servers.atlassian) {
      return refuse(NO_JIRA);
    }
    const wt = inPlace ?? (tree ? tree.path : path.join(this.trees, key));
    if (dryRun) return this.describe(key, place, wt);
    const halt = this.halt(0);
    if (halt) { // stop_at passed or the run's cap reached: create nothing
      if (defer) this.answers.refuse(key, halt[1]);
      return outcome(key, ...halt);
    }
    // obstacle() looked at the lock for its message; this takes it: two runs that both passed cannot both get here
    if (!lockPid(pid)) return refuse(`${HELD}${pid})`);
    try {
      const failed = this.prepare(place, tree, wt);
      if (failed) return refuse(failed);
      const { recorded } = place;
      const build = new Build(this, { key, wt: resolvePath(wt), servers, decide: defer && recorded === null,
        recorded: recorded?.ids ?? [], inPlace: inPlace !== null });
      const o = await build.run();
      if (o.result === 'done') await this.merge(build, o); // still holding the key: nobody else moves its branch
      return o;
    } finally {
      fs.rmSync(pid, { force: true });
    }
  }

  /** Have finished work merged, or left to the owner, as the project's gates.merge says, and note which on `o`. An
   * error here never undoes that the work is done. */
  async merge(build: Build, o: Outcome): Promise<void> {
    const { opts, shared, settings } = this;
    const { key } = o;
    try {
      const halt = this.halt(0);
      if (halt) {
        if (setting(this.cfg, 'gates.merge', 'person') !== 'person') o.merge = `left to the owner: ${halt[1]}`;
        return;
      }
      const cap = Math.min(settings.maxUsd || Infinity, shared.usdRun ? shared.usdRun - shared.spent : Infinity);
      const r = await mergeKey(build.wp, key, { env: opts.env, claudeBin: this.claudeBin, start: opts.start, clock: opts.clock,
        sleep: opts.sleep, signal: opts.stop, log: (text) => this.log(key, text), gated: build.gates.passedOn,
        ...(cap === Infinity ? {} : { maxUsd: cap }) });
      shared.spent += r.costUsd;
      o.costUsd += r.costUsd;
      if (r.mode === 'person') return;
      o.merge = mergeLine(r) + (r.costUsd ? ` (rating it cost $${r.costUsd.toFixed(2)})` : '');
    } catch (e) {
      o.merge = `left to the owner: the merge check failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    this.log(key, o.merge);
    this.note(key, 'merge', { text: o.merge });
  }

  /** A private project's plan is in the home; the branch is only where the code goes. */
  placeFromHome(key: string, defer: boolean, refuse: Refuse): Place | Outcome {
    const { p } = this;
    const folder = workFolder(p, key);
    const branch = branchForKey(p, key);
    let plan = parsePlan(path.join(folder, 'plan.md'));
    let recorded: Recording | null = null;
    if (!fs.existsSync(plan.path)) return refuse(`no plan for ${key} in ${folder}`);
    if (defer) { // recording writes only in the home: no branch and no worktree needed
      const pid = pidFile(this.main, key);
      if (!lockPid(pid)) return refuse(`${HELD}${pid})`);
      try {
        recorded = this.answers.record(p, key, null);
      } finally {
        fs.rmSync(pid, { force: true });
      }
      plan = parsePlan(plan.path);
      const ended = this.answers.afterRecord(p, key, plan, recorded);
      if (ended) return ended[0] === 'refused' ? outcome(key, ...ended) : finish(key, folder, ...ended, 0, 0, 0);
    }
    const place = { plan, branch, create: false, inPlace: null, recorded };
    if (branch !== null) return place;
    if (this.mode === 'apply' && plan.status === 'draft') {
      return { ...place, inPlace: p.repos.length && p.workspace !== null ? p.workspace : this.main };
    }
    if (p.repos.length && plan.branch && plan.status === 'approved') return { ...place, branch: plan.branch, create: true }; // never built yet
    return refuse(`no local branch ${plan.branch || '(none)'} holds ${key}; fetch or create it`);
  }

  /** A committed project's plan is on the work's own branch. */
  placeFromBranch(key: string, refuse: Refuse): Place | Outcome {
    const rel = `${path.relative(this.p.repo, workFolder(this.p, key)).split(path.sep).join('/')}/plan.md`;
    const branch = branchForKey(this.p, key);
    if (branch === null) return refuse(`no branch holds ${rel}`);
    const plan = parsePlan(rel, git(['show', `refs/heads/${branch}:${rel}`], this.main));
    return { plan, branch, create: false, inPlace: null, recorded: null };
  }

  /** Why the work cannot be built where it is; '' when it can. `defer`: its status is judged later. */
  obstacle(place: Place, tree: Worktree | undefined, pid: string, defer: boolean): string {
    const dirty = tree !== undefined && !tree.isMain && Boolean(git(['status', '--porcelain'], tree.path, false));
    const why = defer ? '' : refusal(place.plan, this.mode === 'apply');
    if (why) return dirty ? `${why} (as committed; ${tree.path} has uncommitted changes)` : why;
    if (tree?.isMain) {
      const repo = this.p.repoName === null ? '' : ` (repo ${this.p.repoName})`;
      return `${place.branch} is checked out in ${tree.path}${repo}; switch that checkout to ${this.base()} first`;
    }
    if (pidAlive(pid)) return `${HELD}${pid})`;
    if (dirty && !fs.existsSync(leftByRunner(tree.path))) { // never hand the owner's edits to a session
      return `${tree.path} has uncommitted changes; commit, stash or discard them, then run again`;
    }
    return '';
  }

  base(): string {
    return String(get(this.cfg, 'git.base'));
  }

  /** The dry run's line for the key: null once printed, else why it would be refused. It changes nothing, so it does
   * not fetch. */
  describe(key: string, place: Place, wt: string): Outcome | null {
    let line = `would run ${place.branch} in ${wt}`;
    if (place.inPlace !== null) line = `would apply its answers in ${wt}`;
    else if (place.create) {
      try {
        line = `would create ${place.branch} from ${freshBase(this.main, this.base())} and run in ${wt}`;
      } catch (e) {
        if (e instanceof GateRefused) return outcome(key, 'refused', e.message);
        throw e;
      }
    }
    this.opts.out(`${key}: ${line}\n`);
    return null;
  }

  /** Make the branch and the worktree the work still needs; why that failed, or ''. */
  prepare(place: Place, tree: Worktree | undefined, wt: string): string {
    const { branch } = place;
    if (branch === null) return ''; // in place
    if (place.create) {
      const failed = this.makeBranch(branch, this.base());
      if (failed) return failed;
    }
    if (tree) return '';
    try {
      git(['worktree', 'add', wt, branch], this.main);
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      let reason = e.stderr.trim();
      if (/already (used by worktree|registered|checked out)/.test(reason)) reason += '; run `git worktree prune`'; // its folder was deleted by hand
      return `git worktree add failed: ${reason}`;
    }
    return '';
  }

  /** Make `branch` from the newer of the local `base` and origin's, fetching origin's first; it touches no
   * checkout. The refusal, or '' when it is made. */
  makeBranch(branch: string, base: string): string {
    if (git(['remote'], this.main).split('\n').includes('origin')) {
      try {
        git(['fetch', 'origin', base], this.main);
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
        return `could not fetch origin/${base}: ${whyGit(e)}`;
      }
    }
    try {
      git(['branch', '--no-track', branch, freshBase(this.main, base)], this.main);
    } catch (e) {
      if (e instanceof GateRefused) return e.message;
      if (e instanceof GitError) return `could not create ${branch}: ${whyGit(e)}`;
      throw e;
    }
    return '';
  }
}
