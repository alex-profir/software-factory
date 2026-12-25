/** `pnpm eval run`: plays one stage of the factory on the fixture, trial after trial, each in its own scratch folder with
 * the real runner and real sessions, scores it outside the run and writes the run record to `.evals/`. Dev only:
 * nothing under src/ imports this. */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { ModelTokens } from '../../src/session.ts';
import { readKey, runsDir } from '../../src/status.ts';
import { findProject } from '../../src/store.ts';
import { parsePlan } from '../../src/work.ts';
import { claudeBin, cleanEnv, trialPath, trialVoid } from './clean.ts';
import { type PlanMark, type RunnerSession, type Stamped, type TrialRecord, digestSession, falseAlarms, phaseBreakdown,
  readReviews, scoreLine, summaryMarkdown, trialsMarkdown } from './digest.ts';
import { END_STATUS, EVAL, type Stage, hasStage, hiddenRun, planStatus, prepareTrial } from './trial.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EVALS = path.join(ROOT, '.evals');
const SESSION = path.join(HERE, 'session.ts');
const ASK = path.join(HERE, 'ask.ts');
const GH = path.join(ROOT, 'scripts', 'replay', 'gh.mjs');
export const RUN_USAGE = 'pnpm eval run <stage> [--key <key>|all] [--runs <n>] [--candidate <path>] [--label <name>] '
  + '[--model <id>] [--wait] [--timeout-min <n>] [--base <ref>]';
const STAGES: Stage[] = ['build', 'review', 'e2e', 'answer'];
/** How often a running trial is checked. */
const POLL_MS = 2000;
/** How long the runner has, after SIGTERM, to stop its session (which sends its result once interrupted) and
 * record it; then its process group is stopped as demo.ts stopAll does. */
const RUNNER_STOP_MS = 60_000;
const GROUP_STOP_MS = 10_000;
const BUILD_TAIL = 20;
/** What a plugin install holds (the manifest, skills with the bundled CLI, the hook, the bin wrapper):
 * sessions load a copy of only these, so the fixture's hidden tests and answer keys are not in the plugin's folder. */
const PLUGIN_PARTS = ['.claude-plugin', 'skills', 'hooks', 'bin', 'agents'];

interface RunOpts {
  stage: Stage;
  keys: string[];
  runs: number;
  candidate: string;
  label: string;
  model: string | null;
  wait: boolean;
  timeoutMs: number;
  /** the ref `changed` is counted from */
  base: string;
}

export interface Meta {
  candidate: string;
  commit: string;
  dirty: boolean;
  /** `--base`: the ref `changed` is counted from */
  base: string;
  /** files changed since the merge base of `base` and HEAD: committed, uncommitted, untracked */
  changed: string[];
  claudeVersion: string;
  /** `--model`; null: claude's default */
  model: string | null;
  /** sha256 of the first valid trial's init: its non-builtin plugins, tools and MCP servers, sorted */
  fingerprint: string | null;
  /** the builtin plugins that init reported; they vary between sessions, so they are outside the fingerprint */
  builtins: string[];
  /** where that init's credential came from; 'none' is the plan login */
  apiKeySource: string | null;
  startedAt: string;
}

/** The trial in progress, for the signal handlers. */
const state: { interrupted: boolean; group: number | null; wake: () => void } = {
  interrupted: false, group: null, wake: () => {},
};

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { ok: r.status === 0, out: r.stdout ?? '' };
}

/** `ms`, or less when a signal wakes the trial. */
function nap(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    state.wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch { /* gone */ }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(done: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
}

/** Stops an `asf run` that leads its own process group: SIGTERM to the runner alone, so it stops its session and
 * records it; then, for what is left of the group, SIGTERM and, after 10 s, SIGKILL. */
async function stopRun(pid: number, exited: () => boolean): Promise<void> {
  try {
    process.kill(pid, 'SIGTERM');
  } catch { /* gone */ }
  await until(exited, RUNNER_STOP_MS);
  if (groupAlive(pid)) {
    signalGroup(pid, 'SIGTERM');
    await until(() => !groupAlive(pid), GROUP_STOP_MS);
  }
  if (groupAlive(pid)) signalGroup(pid, 'SIGKILL');
}

/** The tickets the fixture has fixed plans for. */
function fixtureKeys(): string[] {
  return fs.readdirSync(EVAL).filter((k) => fs.existsSync(path.join(EVAL, k, 'plan.md'))).sort();
}

function options(args: string[]): RunOpts | string {
  let v: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ values: v, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: {
      key: { type: 'string' }, runs: { type: 'string' }, candidate: { type: 'string' }, label: { type: 'string' },
      model: { type: 'string' }, wait: { type: 'boolean' }, 'timeout-min': { type: 'string' }, base: { type: 'string' } } }));
  } catch (e) {
    return (e as Error).message;
  }
  const [stage, ...extra] = positionals;
  if (!STAGES.includes(stage as Stage)) return stage === undefined ? 'give a stage' : `unknown stage ${stage}`;
  if (extra.length) return `unexpected ${extra.join(' ')}`;
  const known = fixtureKeys();
  const key = String(v.key ?? 'list-units');
  if (key !== 'all' && !known.includes(key)) return `unknown key ${key}; the keys are ${known.join(', ')} or all`;
  const keys = (key === 'all' ? known : [key]).filter((k) => hasStage(stage as Stage, k));
  if (!keys.length) return `${key} has no start state for the stage ${stage}`;
  const runs = Number(v.runs ?? 3);
  if (!(Number.isInteger(runs) && runs >= 1)) return `--runs must be a whole number from 1 (got ${v.runs})`;
  const minutes = Number(v['timeout-min'] ?? 90);
  if (!(Number.isFinite(minutes) && minutes > 0)) return `--timeout-min must be a number above 0 (got ${v['timeout-min']})`;
  const candidate = path.resolve(String(v.candidate ?? ROOT));
  if (!fs.existsSync(path.join(candidate, 'src', 'cli.ts'))) return `${candidate} is not an asf checkout (no src/cli.ts)`;
  let label = typeof v.label === 'string' ? v.label : git(candidate, ['rev-parse', '--abbrev-ref', 'HEAD']).out.trim();
  label = label.replaceAll('/', '-');
  if (!/^[\w.-]+$/.test(label)) return `--label must be letters, digits, '.', '_' or '-' (got ${label || 'nothing'})`;
  return { stage: stage as Stage, keys, runs, candidate, label,
    model: typeof v.model === 'string' ? v.model : null, wait: Boolean(v.wait), timeoutMs: minutes * 60_000,
    base: typeof v.base === 'string' ? v.base : 'main' };
}

/** `pnpm build` in the candidate; the last lines of its output when it fails. */
function build(candidate: string): string | null {
  const r = spawnSync('pnpm', ['build'], { cwd: candidate, encoding: 'utf8' });
  if (r.status === 0) return null;
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`;
  return text.trimEnd().split('\n').slice(-BUILD_TAIL).join('\n');
}

/** The candidate's commit, whether it has uncommitted changes, and the files changed since `base`; a message
 * when `base` has no merge base with HEAD. */
function candidateState(candidate: string, base: string): Pick<Meta, 'commit' | 'dirty' | 'base' | 'changed'> | string {
  const commit = git(candidate, ['rev-parse', 'HEAD']).out.trim();
  const dirty = git(candidate, ['status', '--porcelain']).out.trim() !== '';
  const from = git(candidate, ['merge-base', base, 'HEAD']);
  if (!from.ok) return `--base ${base} has no merge base with HEAD in ${candidate}`;
  const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
  const changed = lines(git(candidate, ['diff', '--name-only', '--no-renames', from.out.trim()]).out);
  changed.push(...lines(git(candidate, ['ls-files', '--others', '--exclude-standard']).out));
  return { commit, dirty, base, changed: [...new Set(changed)].sort() };
}

function localDate(d: Date): string {
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The plan at each commit of `branch` that changed it, oldest first. */
function planTimeline(repo: string, branch: string, key: string): PlanMark[] {
  const rel = `work/${key}/plan.md`;
  const marks: PlanMark[] = [];
  for (const line of git(repo, ['log', '--reverse', '--format=%H %cI', `refs/heads/${branch}`, '--', rel]).out.split('\n')) {
    const [commit, at] = line.split(' ');
    if (!commit || !at) continue;
    const shown = git(repo, ['show', `${commit}:${rel}`]);
    if (!shown.ok) continue;
    const plan = parsePlan(rel, shown.out);
    marks.push({ at: new Date(at).toISOString(), commit, status: plan.status,
      ticked: plan.tasks.filter((t) => t.done).length, total: plan.tasks.length });
  }
  return marks;
}

/** The recorded sessions, in order: each `messages/<n>.jsonl` as its lines (a line that is not JSON is skipped). */
function readMessages(dir: string): Stamped[][] {
  const folder = path.join(dir, 'messages');
  if (!fs.existsSync(folder)) return [];
  const files = fs.readdirSync(folder).filter((f) => /^\d+\.jsonl$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b));
  return files.map((f) => fs.readFileSync(path.join(folder, f), 'utf8').split('\n').flatMap((l) => {
    try {
      const v = JSON.parse(l) as Stamped;
      return v && typeof v.at === 'string' && v.msg && typeof v.msg === 'object' ? [v] : [];
    } catch {
      return [];
    }
  }));
}

/** Every `…/bin/asf` a tool result printed other than the staged plugin's own (`command -v asf` showing another
 * install, say): a sign the session ran a CLI that is not the candidate's. */
function foreignCli(sessions: Stamped[][], plugin: string): string[] {
  const own = path.join(plugin, 'bin', 'asf');
  const found = new Set<string>();
  for (const lines of sessions) {
    for (const { msg } of lines) {
      if (msg.type !== 'user') continue;
      for (const m of JSON.stringify(msg.message ?? '').matchAll(/(\/[^\s"'`\\]*)\/bin\/asf(?![\w.-])/g)) {
        if (`${m[1]}/bin/asf` !== own) found.add(`${m[1]}/bin/asf`);
      }
    }
  }
  return [...found].sort();
}

type Init = Record<string, unknown>;

function initOf(lines: Stamped[]): Init | null {
  return lines.find((l) => l.msg.type === 'system' && l.msg.subtype === 'init')?.msg ?? null;
}

const named = (v: unknown): { name: string; path: string }[] => (Array.isArray(v) ? v : [])
  .filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object')
  .map((x) => ({ name: String(x.name ?? ''), path: String(x.path ?? '') }));

function fingerprint(init: Init): { fingerprint: string; builtins: string[] } {
  const plugins = named(init.plugins);
  const items = [
    ...plugins.filter((p) => p.path !== 'builtin').map((p) => `plugin:${p.name}`),
    ...(Array.isArray(init.tools) ? init.tools : []).map((t) => `tool:${String(t)}`),
    ...named(init.mcp_servers).map((s) => `mcp:${s.name}`),
  ].sort();
  return { fingerprint: createHash('sha256').update(items.join('\n')).digest('hex'),
    builtins: plugins.filter((p) => p.path === 'builtin').map((p) => p.name).sort() };
}

/** Where a plugin may keep parts of its own beyond PLUGIN_PARTS: Claude Code loads these from a plugin's root. */
const OTHER_PARTS = ['commands', 'output-styles', 'monitors', '.mcp.json', '.lsp.json', 'settings.json'];

/** The plugin parts `candidate` has that stagePlugin would leave out: a folder or file in OTHER_PARTS, or a path its
 * plugin.json names outside PLUGIN_PARTS. A trial without them would test less than the candidate. */
function unstagedParts(candidate: string): string[] {
  const found = OTHER_PARTS.filter((p) => fs.existsSync(path.join(candidate, p)));
  let manifest: unknown = null;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(candidate, '.claude-plugin', 'plugin.json'), 'utf8'));
  } catch { /* no manifest to read: the session's init shows what loaded */ }
  const paths = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(paths)
    : v !== null && typeof v === 'object' ? Object.values(v).flatMap(paths) : []);
  for (const p of paths(manifest).filter((x) => x.startsWith('./') || x.startsWith('../'))) {
    const top = path.normalize(p).split(path.sep)[0]!;
    if (!PLUGIN_PARTS.includes(top) && !found.includes(p)) found.push(p);
  }
  return found;
}

/** The plugin parts of the checkout `candidate` copied to `to`. */
function stagePlugin(candidate: string, to: string): void {
  for (const part of PLUGIN_PARTS) {
    if (fs.existsSync(path.join(candidate, part))) fs.cpSync(path.join(candidate, part), path.join(to, part), { recursive: true });
  }
}

/** Makes the staged plugin's own `asf` start its runs as recorded trial runs. In the `answer` stage a session starts the
 * runner itself, and session.ts keeps the ASF_EVAL variables from every session, so they come back here. */
function recordRuns(plugin: string, vars: Record<string, string>): void {
  const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const exports = Object.entries(vars).map(([k, v]) => `export ${k}=${quoted(v)}`).join('; ');
  const cli = path.join(plugin, 'skills', 'guide', 'scripts', 'asf.mjs');
  fs.writeFileSync(path.join(plugin, 'bin', 'asf'),
    `#!/bin/sh\nif [ "$1" = run ]; then ${exports}; fi\nexec node ${quoted(cli)} "$@"\n`, { mode: 0o755 });
}

/** Each review-<n>.md in `work` with its round. */
function reviewFiles(work: string): { round: number; text: string }[] {
  if (!fs.existsSync(work)) return [];
  return fs.readdirSync(work).flatMap((f) => {
    const m = /^review-(\d+)\.md$/.exec(f);
    return m ? [{ round: Number(m[1]), text: fs.readFileSync(path.join(work, f), 'utf8') }] : [];
  });
}

function copyIfThere(from: string, to: string): void {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

/** The time the `wait` events set aside, each from its `at` to its `until`, no later than `now`. */
function waited(waits: Record<string, unknown>[], now: number): number {
  return waits.reduce((sum, e) => {
    const from = Date.parse(String(e.at));
    const to = Math.min(Date.parse(String(e.until)), now);
    return sum + (Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, to - from) : 0);
  }, 0);
}

interface Ctx { o: RunOpts; variant: string; bin: string }

/** One trial, start to record. Returns the record and the first session's init. */
async function trial(ctx: Ctx, key: string, n: number): Promise<{ record: TrialRecord; init: Init | null }> {
  const { o } = ctx;
  const dir = path.join(ctx.variant, o.stage, key, String(n));
  fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asf-eval-')));
  let child: ChildProcess | null = null;
  let exited = false;
  try {
    for (const d of ['home', 'bin']) fs.mkdirSync(path.join(scratch, d));
    fs.symlinkSync(GH, path.join(scratch, 'bin', 'gh'));
    const { repo, branch } = prepareTrial(o.stage, key, scratch);
    const plugin = path.join(scratch, 'plugin');
    stagePlugin(o.candidate, plugin);
    const env = cleanEnv(process.env);
    for (const name of Object.keys(env)) if (/^ASF_(REPLAY|EVAL)/.test(name)) delete env[name];
    const judge = { ASF_EVAL: SESSION, ASF_EVAL_CANDIDATE: o.candidate, ASF_EVAL_PLUGIN: plugin, ASF_EVAL_RECORD: dir,
      ...(o.model ? { ASF_EVAL_MODEL: o.model } : {}) };
    if (o.stage === 'answer') recordRuns(plugin, judge);
    Object.assign(env, {
      ASF_HOME: path.join(scratch, 'home'),
      PATH: trialPath(path.join(scratch, 'bin'), path.join(plugin, 'bin'), process.env.PATH ?? ''),
      ASF_REPLAY_HOST: path.join(scratch, 'host.json'),
      ASF_CLAUDE_BIN: ctx.bin,
      ...judge,
    });
    const runs = runsDir(findProject(repo, env), repo);
    const logFile = path.join(dir, 'runs', `${key}.log`);
    const log = fs.openSync(logFile, 'a');
    const started = Date.now();
    try {
      const command = o.stage === 'answer' ? [ASK, key] : [path.join(o.candidate, 'src', 'cli.ts'), 'run', key];
      child = spawn(process.execPath, command, { cwd: repo, env,
        detached: true, stdio: ['ignore', log, log] });
    } finally {
      fs.closeSync(log);
    }
    const pid = child.pid as number;
    state.group = pid;
    let exitCode: number | null = null;
    child.once('exit', (code) => {
      exited = true;
      exitCode = code;
      state.wake();
    });
    child.once('error', () => {
      exited = true;
      state.wake();
    });
    say(`${o.stage} ${key} ${n}: started; the runner's log is ${path.relative(process.cwd(), logFile)}`);

    const end = END_STATUS[o.stage];
    let ending: string | null = null;
    for (;;) {
      if (end !== null && planStatus(repo, branch, key) === end) {
        ending = 'stage-end';
        break;
      }
      if (exited) break;
      if (state.interrupted) {
        ending = 'interrupted';
        break;
      }
      const limits = readKey(runs, key).filter((e) => e.kind === 'wait' && e.why === 'usage-limit');
      if (!o.wait && limits.length) {
        ending = 'usage-limit';
        break;
      }
      // with --wait, the time the runner waits out a usage limit does not count against the timeout
      const left = o.timeoutMs + waited(limits, Infinity) - (Date.now() - started);
      if (left <= 0) {
        ending = 'timeout';
        break;
      }
      await nap(Math.min(POLL_MS, left));
    }
    const timeMs = Date.now() - started - waited(readKey(runs, key)
      .filter((e) => e.kind === 'wait' && e.why === 'usage-limit'), Date.now());
    if (!exited) await stopRun(pid, () => exited);
    else if (groupAlive(pid)) await stopRun(pid, () => true); // the runner ended; what it left goes too
    state.group = null;

    const events = readKey(runs, key);
    let outcome = ending;
    if (outcome === null) { // the run ended by itself
      const last = events.filter((e) => e.kind === 'outcome').pop();
      outcome = end !== null && planStatus(repo, branch, key) === end ? 'stage-end'
        : last ? String(last.result) : `exit ${exitCode}`;
    }
    const partial = ending === 'interrupted' || ending === 'usage-limit';
    for (const f of [`${key}.jsonl`, `${key}.activity`]) copyIfThere(path.join(runs, f), path.join(dir, 'runs', f));
    const runner: RunnerSession[] = events.filter((e) => e.kind === 'session_end').map((e) => ({ n: Number(e.n),
      end: String(e.end), minutes: Number(e.minutes) || 0, costUsd: typeof e.cost_usd === 'number' ? e.cost_usd : null }));
    if (o.stage === 'answer') runner.unshift({ n: 0, end: 'owner', minutes: 0, costUsd: null }); // the owner's session, which no runner recorded

    const lines = readMessages(dir);
    const sessions = lines.map(digestSession);
    const notes: string[] = [];
    const voidWhy = trialVoid(lines.map((l) => {
      const init = initOf(l);
      return init === null ? null
        : { plugins: named(init.plugins), mcpServers: named(init.mcp_servers).map((s) => s.name) };
    }), plugin);
    sessions.forEach((s, i) => {
      if (s.usage === null) {
        notes.push(`session ${i + 1} sent no result: its cost and output tokens are unknown`);
      }
    });
    const others = foreignCli(lines, plugin);
    if (others.length) notes.push(`a tool result shows an asf CLI outside the staged plugin: ${others.join(', ')}`);

    const plan = planTimeline(repo, branch, key);
    let acceptance: Record<string, boolean> = {};
    let caught: string[] = [];
    let missed: string[] = [];
    let alarms: TrialRecord['falseAlarms'] = null;
    const score = path.join(scratch, 'score');
    let reviews: ReturnType<typeof readReviews> = { kept: [], reviewers: [] };
    if (git(repo, ['worktree', 'add', '--detach', score, `refs/heads/${branch}`]).ok) {
      copyIfThere(path.join(score, 'work', key), path.join(dir, 'work'));
      reviews = readReviews(reviewFiles(path.join(dir, 'work')));
      if (voidWhy === null && ending !== 'interrupted') {
        const file = path.join(EVAL, key, o.stage === 'review' ? 'review.test.js' : 'acceptance.test.js');
        const { results, timedOut } = hiddenRun(score, file);
        if (timedOut) notes.push(`the hidden tests (${path.basename(file)}) timed out: every one counts as failed`);
        if (o.stage === 'review') {
          const problems = (JSON.parse(fs.readFileSync(path.join(EVAL, key, 'answer-key.json'), 'utf8')) as
            { problems: { id: string; test: string; file: string; lines: string }[] }).problems;
          caught = problems.filter((p) => results[p.test] === true).map((p) => p.id);
          missed = problems.filter((p) => results[p.test] !== true).map((p) => p.id);
          const unmatched = falseAlarms(reviews.kept, problems);
          alarms = { count: unmatched.length, findings: unmatched.map((f) => `round ${f.round}: ${f.line}`) };
        } else {
          acceptance = results;
        }
      }
    } else {
      notes.push(`could not check out ${branch} to score it`);
    }

    const models: Record<string, ModelTokens> = {};
    for (const s of sessions) {
      for (const [name, m] of Object.entries(s.usage?.models ?? {})) {
        const t = models[name] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
        t.input += m.input;
        t.output += m.output;
        t.cacheRead += m.cacheRead;
        t.cacheWrite += m.cacheWrite;
        t.costUsd += m.costUsd;
      }
    }
    const record: TrialRecord = { stage: o.stage, key, n, outcome, partial, void: voidWhy, timeMs,
      costUsd: Object.values(models).reduce((a, m) => a + m.costUsd, 0), models, acceptance, caught, missed,
      falseAlarms: alarms, reviewers: reviews.reviewers, sessions, notes, plan, phases: phaseBreakdown(lines, plan, end), runner };
    fs.writeFileSync(path.join(dir, 'trial.json'), `${JSON.stringify(record, null, 2)}\n`);
    fs.writeFileSync(path.join(dir, 'summary.md'), summaryMarkdown(record));
    return { record, init: lines[0] ? initOf(lines[0]) : null };
  } finally {
    if (child?.pid !== undefined && !exited) await stopRun(child.pid, () => exited);
    state.group = null;
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** The stage and key's trials side by side, from every trial.json there. */
function writeTrials(variant: string, stage: Stage, key: string): void {
  const folder = path.join(variant, stage, key);
  const trials = fs.readdirSync(folder).filter((d) => /^\d+$/.test(d)).sort((a, b) => Number(a) - Number(b))
    .flatMap((d) => {
      try {
        return [JSON.parse(fs.readFileSync(path.join(folder, d, 'trial.json'), 'utf8')) as TrialRecord];
      } catch {
        return [];
      }
    });
  fs.writeFileSync(path.join(folder, 'summary.md'), trialsMarkdown(trials));
}

/** The next free trial number of a stage and key. */
function nextTrial(variant: string, stage: Stage, key: string): number {
  const folder = path.join(variant, stage, key);
  const taken = fs.existsSync(folder) ? fs.readdirSync(folder).filter((d) => /^\d+$/.test(d)).map(Number) : [];
  return Math.max(0, ...taken) + 1;
}

function onSignal(): void {
  if (state.interrupted) { // a second Ctrl-C: stop now
    if (state.group !== null) signalGroup(state.group, 'SIGKILL');
    process.exit(130);
  }
  state.interrupted = true;
  say('Stopping: the trial in progress is stopped and recorded as partial. Ctrl-C again to quit at once.');
  state.wake();
}

/** `pnpm eval run`: the exit code. */
export async function runCommand(args: string[]): Promise<number> {
  const o = options(args);
  if (typeof o === 'string') {
    process.stderr.write(`pnpm eval: ${o}\nusage: ${RUN_USAGE}\n`);
    return 2;
  }
  const unstaged = unstagedParts(o.candidate);
  if (unstaged.length) {
    process.stderr.write(`pnpm eval: ${o.candidate} has plugin parts a trial does not stage: ${unstaged.join(', ')}; `
      + `add them to PLUGIN_PARTS in scripts/eval/run.ts (and keep the fixture out of them)\n`);
    return 2;
  }
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const bin = claudeBin(process.env);
  if (!bin) {
    process.stderr.write('pnpm eval: cannot find claude on PATH; set ASF_CLAUDE_BIN to its path\n');
    return 2;
  }
  const version = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  const claudeVersion = (version.stdout ?? '').trim();
  say(`Building ${o.candidate}`);
  const failed = build(o.candidate);
  if (state.interrupted) return 130;
  if (failed !== null) {
    process.stderr.write(`pnpm eval: pnpm build failed in ${o.candidate}:\n${failed}\n`);
    return 2;
  }

  const variant = path.join(EVALS, `${localDate(new Date())}-${o.label}`);
  const metaFile = path.join(variant, 'meta.json');
  const checkout = candidateState(o.candidate, o.base);
  if (typeof checkout === 'string') {
    process.stderr.write(`pnpm eval: ${checkout}\n`);
    return 2;
  }
  const now = { candidate: o.candidate, ...checkout, claudeVersion, model: o.model };
  let meta: Meta;
  if (fs.existsSync(metaFile)) {
    meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Meta;
    const differs = (['candidate', 'commit', 'dirty', 'base', 'claudeVersion', 'model'] as const).filter((k) => meta[k] !== now[k]);
    if (differs.length) {
      process.stderr.write(`pnpm eval: ${path.relative(process.cwd(), variant)} holds trials of another ${differs
        .join(', ')}; give another --label\n`);
      return 2;
    }
  } else {
    meta = { ...now, fingerprint: null, builtins: [], apiKeySource: null, startedAt: new Date().toISOString() };
    fs.mkdirSync(variant, { recursive: true });
    fs.writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`);
  }

  const ctx: Ctx = { o, variant, bin };
  for (const key of o.keys) {
    for (let i = 0; i < o.runs && !state.interrupted; i++) {
      const n = nextTrial(variant, o.stage, key);
      const { record, init } = await trial(ctx, key, n);
      writeTrials(variant, o.stage, key);
      if (init !== null && record.void === null) {
        const env = fingerprint(init);
        if (meta.fingerprint === null) {
          meta = { ...meta, ...env, apiKeySource: typeof init.apiKeySource === 'string' ? init.apiKeySource : null };
          fs.writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`);
        } else if (env.fingerprint !== meta.fingerprint) {
          record.notes.push("its first session loaded other plugins, tools or MCP servers than the variant's first trial");
          const dir = path.join(variant, o.stage, key, String(n));
          fs.writeFileSync(path.join(dir, 'trial.json'), `${JSON.stringify(record, null, 2)}\n`);
          fs.writeFileSync(path.join(dir, 'summary.md'), summaryMarkdown(record));
        }
      }
      say(`${o.stage} ${key} ${n}: ${record.outcome}${record.partial ? ' (partial)' : ''}${record.void ? ` (void: ${record.void})` : ''}`
        + `, ${(record.timeMs / 60000).toFixed(1)} min, $${record.costUsd.toFixed(2)}, ${scoreLine(record)}`
        + ` → ${path.relative(process.cwd(), path.join(variant, o.stage, key, String(n)))}`);
    }
    if (state.interrupted) break;
  }
  return state.interrupted ? 130 : 0;
}
