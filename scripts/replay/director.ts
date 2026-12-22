/** The replay's director: what the owner and the git host would do around the runner. It seeds the starting
 * branches and the host, approves a draft a short pause after its questions are answered, starts the runs, and
 * moves each open PR along (CI running, then green, then merged for real into main). `tick` is one pass; the demo
 * calls it on a timer, the tests in a loop. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { worktrees } from '../../src/git.ts';
import { readKey, runsDir, treesDir } from '../../src/status.ts';
import { findProject } from '../../src/store.ts';
import { parsePlan, parseQuestions } from '../../src/work.ts';
import { FIXTURE } from './fixture.ts';
import { type HostPR, mergePr, readHost, seedHost, setChecks } from './host.ts';
import { opening } from './story.ts';

export interface DirectorOpts {
  /** the scratch repo's main checkout, on main */
  repo: string;
  env: NodeJS.ProcessEnv;
  /** the fake host's state file */
  hostFile: string;
  /** 1 is the normal pace, 2 twice as fast; 0: no pauses at all (tests) */
  speed: number;
  /** starts `asf run <key>` (the demo spawns it detached); resolves once that run is over */
  startRun(key: string): Promise<unknown>;
  /** ms since the epoch; Date.now by default */
  now?: () => number;
  /** PRs go green but are never merged (tests) */
  holdMerge?: boolean;
}

/** Whether the optional scene (ASF_REPLAY_SCENES, comma separated) is on. */
function scene(o: DirectorOpts, name: string): boolean {
  return (o.env.ASF_REPLAY_SCENES ?? '').split(',').some((s) => s.trim() === name);
}

/** The key whose PR the ci-red scene fails first. */
const RED_KEY = 'list-units';

/** The keys the director plays. An approved one is started by the first tick; a draft once the director approves
 * it. */
const KEYS = ['list-units', 'add-temperature-units'];
/** Seconds, at speed 1, from a draft's last question answered to its approval (the owner sees the answered draft in
 * Needs you for a moment), from a PR's CI starting to it passing, and from passing to the merge. */
const APPROVE_S = 5;
const CI_S = 20;
const MERGE_S = 20;
/** Who approves a draft in the replay. */
const APPROVER = 'Factory Replay';

/** What the director remembers between ticks, per host file. */
interface State {
  /** keys whose build has begun: a session started after the approval; never started again */
  started: Set<string>;
  /** keys with a run the director started that is not over yet */
  running: Set<string>;
  /** when each draft's questions were first seen all answered */
  answered: Map<string, number>;
  /** each approved key's number of sessions when the director first saw it approved */
  sessions: Map<string, number>;
  /** when each PR last moved */
  moved: Map<number, number>;
  /** PRs whose red run (the ci-red scene) has begun */
  red: Set<number>;
}
const states = new Map<string, State>();

function state(o: DirectorOpts): State {
  let s = states.get(o.hostFile);
  if (s === undefined) {
    states.set(o.hostFile, s = { started: new Set(), running: new Set(), answered: new Map(), sessions: new Map(),
      moved: new Map(), red: new Set() });
  }
  return s;
}

function git(o: DirectorOpts, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd: o.repo, env: o.env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** `s` seconds at the director's speed, in ms; 0 at speed 0. */
function pause(o: DirectorOpts, s: number): number {
  return o.speed > 0 ? (s * 1000) / o.speed : 0;
}

function today(o: DirectorOpts): string {
  const d = new Date((o.now ?? Date.now)());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The host with the merged feature's PR #1, and each key's branch made from main with its opening files and
 * pushed to origin. The main checkout ends on main. */
export function seed(o: DirectorOpts): void {
  states.delete(o.hostFile);
  const first: HostPR = { number: 1, headRefName: 'feat/convert-length',
    title: 'convert-length: Convert imperial lengths', url: 'https://example.test/unit-converter/pull/1',
    state: 'MERGED', isDraft: false, reviewDecision: '', checks: 'pass',
    headRefOid: git(o, 'rev-parse', 'feat/convert-length'), createdAt: '2026-11-10T16:55:00Z',
    mergedAt: '2026-11-10T16:58:00Z', closedAt: '' };
  seedHost(o.hostFile, [first]);
  if (scene(o, 'spec-question')) { // an open question on main, in no work: the board shows it under the specs
    const rel = 'specs/_questions.md';
    fs.writeFileSync(path.join(o.repo, rel), fs.readFileSync(path.join(FIXTURE, 'replay', 'scenes', 'spec-question.md'), 'utf8'));
    git(o, 'add', '--', rel);
    git(o, 'commit', '-q', '-m', 'Ask how convert should read a decimal comma', '--', rel);
    git(o, 'push', '-q', 'origin', 'main');
  }
  for (const key of KEYS) {
    const { branch, files } = opening(key, o.repo, today(o));
    git(o, 'switch', '-q', '-c', branch, 'main');
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(o.repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(o.repo, rel), text);
    }
    git(o, 'add', '--', ...Object.keys(files));
    git(o, 'commit', '-q', '-m', `${key}: draft the spec change and the plan`);
    git(o, 'switch', '-q', 'main');
    git(o, 'push', '-q', 'origin', branch);
  }
}

/** One pass: approve each draft a pause after its questions are all answered, start each approved key until a
 * session of its build has begun, then move each open PR one stage along once its pause is over. A start the
 * runner refuses because another run holds the key (a run the board started for an answer) is tried again on a
 * later tick, once that run lets go. */
export async function tick(o: DirectorOpts): Promise<void> {
  const s = state(o);
  const now = (o.now ?? Date.now)();
  for (const key of KEYS) {
    if (s.started.has(key) || s.running.has(key)) continue;
    const branch = opening(key, o.repo, today(o)).branch;
    const rel = `work/${key}/plan.md`;
    let status = parsePlan(rel, onBranch(o, branch, rel)).status;
    if (status === 'draft') {
      if (!answered(o, branch, key)) continue;
      if (!s.answered.has(key)) s.answered.set(key, now);
      if (now - (s.answered.get(key) as number) < pause(o, APPROVE_S) || held(o, key)) continue;
      approve(o, key, branch);
      status = 'approved';
    }
    if (status !== 'approved') continue;
    const sessions = sessionsOf(o, key);
    if (!s.sessions.has(key)) s.sessions.set(key, sessions);
    if (sessions > (s.sessions.get(key) as number)) { // its build has begun, whoever started it
      s.started.add(key);
      continue;
    }
    if (held(o, key)) continue; // a board run is recording an answer: start once it lets go
    const over = () => s.running.delete(key);
    o.startRun(key).then(over, over);
    s.running.add(key);
  }
  for (const pr of readHost(o.hostFile)) {
    if (pr.state !== 'OPEN') continue;
    if (!s.moved.has(pr.number)) s.moved.set(pr.number, now);
    const since = now - (s.moved.get(pr.number) as number);
    if (pr.checks === 'none') {
      const red = scene(o, 'ci-red') && pr.headRefName === `feat/${RED_KEY}` && !s.red.has(pr.number);
      if (red) s.red.add(pr.number); // ci-red: the first run of the PR fails, and the re-run is pause(CI_S) later
      setChecks(o.hostFile, pr.number, red ? 'fail' : 'running');
      s.moved.set(pr.number, now);
    } else if (pr.checks === 'fail' && s.red.has(pr.number) && since >= pause(o, CI_S)) {
      setChecks(o.hostFile, pr.number, 'running');
      s.moved.set(pr.number, now);
    } else if (pr.checks === 'running' && since >= pause(o, CI_S)) {
      setChecks(o.hostFile, pr.number, 'pass');
      s.moved.set(pr.number, now);
    } else if (pr.checks === 'pass' && !o.holdMerge && since >= pause(o, MERGE_S)
      && !held(o, pr.headRefName.replace(/^feat\//, ''))) { // a run still pushing would leave its last commit out
      merge(o, pr);
    }
  }
}

/** The text of `rel` on the local branch; '' when it has none. */
function onBranch(o: DirectorOpts, branch: string, rel: string): string {
  const r = spawnSync('git', ['show', `refs/heads/${branch}:${rel}`], { cwd: o.repo, env: o.env, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : '';
}

/** Every question (not assumption) of the key is answered on its branch. */
function answered(o: DirectorOpts, branch: string, key: string): boolean {
  const items = parseQuestions('questions.md', onBranch(o, branch, `work/${key}/questions.md`));
  return items.filter((q) => q.kind === 'question').every((q) => q.status === 'answered');
}

/** The number of sessions the runner has started for the key, from its events. */
function sessionsOf(o: DirectorOpts, key: string): number {
  return readKey(runsDir(findProject(o.repo, o.env), o.repo), key).filter((e) => e.kind === 'session_start').length;
}

/** A run holds the key (its pid file is in the git common dir): it may be committing on the branch right now. */
function held(o: DirectorOpts, key: string): boolean {
  return fs.existsSync(path.resolve(o.repo, git(o, 'rev-parse', '--git-common-dir'), `asf-run-${key}.pid`));
}

/** The owner's approval, as asf:start-ticket writes it: `status: approved` and `approved: <name>, <date>` as the
 * last header line, committed in the key's worktree (added when missing; the runner builds in it). Tried again
 * after a commit that failed, it adds no second `approved:` line and commits what the first try wrote. */
function approve(o: DirectorOpts, key: string, branch: string): void {
  let tree = worktrees(o.repo).find((t) => t.branch === branch)?.path;
  if (tree === undefined) {
    tree = path.join(treesDir(findProject(o.repo, o.env), o.repo), key);
    git(o, 'worktree', 'add', '-q', tree, branch);
  }
  const rel = `work/${key}/plan.md`;
  const file = path.join(tree, rel);
  let text = fs.readFileSync(file, 'utf8');
  if (!/^approved: /m.test(text)) {
    text = text.replace(/^status: draft$/m, 'status: approved');
    const head = text.indexOf('\n\n'); // the header ends at the first blank line
    fs.writeFileSync(file, `${text.slice(0, head)}\napproved: ${APPROVER}, ${today(o)}${text.slice(head)}`);
  }
  if (git(o, '-C', tree, 'status', '--porcelain', '--', rel)) {
    git(o, '-C', tree, 'commit', '-q', '-m', `${key}: approve the draft`, '--', rel);
  }
}

/** Merges the PR's branch into main in the main checkout, pushes main, and marks the PR merged. */
function merge(o: DirectorOpts, pr: HostPR): void {
  git(o, 'merge', '-q', '--no-ff', pr.headRefName, '-m', `Merge pull request #${pr.number} from ${pr.headRefName}`);
  git(o, 'push', '-q', 'origin', 'main');
  mergePr(o.hostFile, pr.number, git(o, 'rev-parse', pr.headRefName));
}
