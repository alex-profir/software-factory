#!/usr/bin/env node
/** asf: the command line. A command is one function plus one entry in COMMANDS. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { answerRun, isRunning } from './answer.ts';
import { hook } from './budget.ts';
import { findRefs, runCheck } from './check.ts';
import { BoardFileError, addProject, readProjects, removeProject } from './board/projects.ts';
import { PortTaken, openUrl, runningBoard, startBoard } from './board/server.ts';
import { ConfigError, RISKS, formatValue, get } from './config.ts';
import { GateRefused, GateStopped } from './errors.ts';
import { record, runGate, status } from './gates.ts';
import { GitError, git, resolvePath, why, worktrees } from './git.ts';
import { asfHome, link, linkRepo, linkWorkspace, save } from './home.ts';
import { mergeKey, mergeLine, mergeSummary } from './merge/merge.ts';
import { NotSetUp, type Project, baseConfig, findProject, forRepo, isWorkspaceSession, projectForKey,
  workFolder } from './store.ts';
import { gather, workList } from './questions.ts';
import { RouteError, base, inHistory, reviewTree, reviewers } from './route.ts';
import { exitCode, run } from './runner.ts';
import { type StartSession, claudeSession } from './session.ts';
import { PREFIX_RE, loadSpecs, nextId, readLines } from './specs.ts';
import { logsDir, runsDir } from './status.ts';
import { applyTidy, blocked, planTidy, planWorkspace, projectNotes } from './tidy.ts';
import { parseReview, parsePlan } from './work.ts';
import { VERSION } from './version.ts';

const KEY = /^[A-Za-z0-9][\w.-]*$/;

type Options = NonNullable<Parameters<typeof parseArgs>[0]>['options'];
type Values = Record<string, string | boolean | string[] | undefined>;

interface Command {
  usage: string;
  options?: Options;
  /** [fewest, most] positionals; most is Infinity for "one or more" */
  positionals: [number, number];
  /** the positionals are work keys, which name folders: anything else is refused before a path is built from it */
  keys?: true;
  run: (values: Values, positionals: string[]) => number | Promise<number>;
}

export function out(line: string): void {
  process.stdout.write(line + '\n');
}

export function err(line: string): void {
  process.stderr.write(line + '\n');
}

/** The project around the current folder; null after printing why. */
function project(): Project | null {
  try {
    return findProject(process.cwd());
  } catch (e) {
    if (e instanceof NotSetUp || e instanceof ConfigError) {
      err(`asf: ${e.message}`);
      return null;
    }
    throw e;
  }
}

function cmdConfigGet(v: Values, [key]: string[]): number {
  const p = project();
  if (p === null) return 1;
  const cfg = typeof v.repo === 'string' ? forRepo(p, v.repo).cfg : p.cfg;
  let value: unknown;
  try {
    value = get(cfg, key);
  } catch {
    err(`asf: no config key ${key}`);
    return 1;
  }
  out(formatValue(value));
  return 0;
}

function cmdWhere(v: Values, [key]: string[]): number {
  const p = project();
  if (p === null) return 1;
  if (v.json) {
    const info: Record<string, string | null | Record<string, string>> = { store: p.kind, id: p.id, repo: p.repo,
      config: p.configPath, work: p.workDir, specs: p.specsDir };
    if (key) info.folder = workFolder(p, key);
    let main = p.repo; // a committed project need not be a git repo; runs need one, but `where` does not
    try {
      main = worktrees(p.repo)[0].path;
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
    }
    info.runs = runsDir(p, main);
    info.logs = logsDir(p, main);
    info.workspace = p.workspace;
    info.repo_name = p.repoName;
    info.repos = Object.fromEntries(p.repos.map((r) => [r.name, r.path]));
    out(JSON.stringify(info, null, 2));
  } else if (key) {
    out(workFolder(p, key));
  } else {
    out(`store: ${p.kind}`);
    if (p.id !== null) out(`id: ${p.id}`);
    if (p.repos.length) {
      out(`workspace: ${p.workspace ?? 'not set'}`);
      out(`repos: ${p.repos.map((r) => r.name).join(', ')}`);
    }
    out(`config: ${p.configPath}`);
    out(`work: ${p.workDir}`);
    out(`specs: ${p.specsDir ?? 'off'}`);
  }
  return 0;
}

function cmdLink(v: Values, [id]: string[]): number {
  const problem = v['no-specs'] && !v.new ? '--no-specs goes with --new'
    : v.workspace && !v.new ? '--workspace goes with --new'
    : v.repo !== undefined && v.new ? '--repo does not go with --new'
    : v.repo !== undefined && id === undefined ? '--repo needs the project id' : null;
  if (problem !== null) {
    err(`asf: ${problem}`);
    err(`usage: ${COMMANDS.link.usage}`);
    return 2;
  }
  if (v.repo !== undefined && id !== undefined) {
    out(`linked ${id}: ${v.repo} (${linkRepo(process.cwd(), id, String(v.repo))})`);
  } else if (v.workspace) {
    const r = linkWorkspace(process.cwd(), id ?? null, { specs: !v['no-specs'] });
    out(`linked ${r.id}: ${r.repos.map((x) => `${x.name} (${x.folder})`).join(', ')}`);
  } else {
    out(`linked ${link(process.cwd(), id ?? null, { create: Boolean(v.new), specs: !v['no-specs'] })}`);
  }
  return 0;
}

function cmdSave(v: Values): number {
  if (typeof v.message !== 'string' || !v.message.trim()) {
    err('asf: save needs -m <message>');
    err('usage: asf save -m <message>');
    return 2;
  }
  const p = project();
  if (p === null) return 1;
  out(save(p, v.message));
  return 0;
}

/** A path for messages: relative to the repo when inside it, else absolute. */
export function shown(p: Project, file: string): string {
  const rel = path.relative(p.repo, file);
  return rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/');
}

async function cmdGate(v: Values, [key]: string[]): Promise<number> {
  const p = project();
  if (p === null) return 1;
  try {
    // the gate runs in a checkout of the key's branch, in the key's repo: not the workspace folder, not another repo
    const target = projectForKey(p, key);
    if (target !== p) {
      throw new GateRefused(`run asf gate ${key} in a checkout of its branch, in repo ${target.repoName} `
        + `(${target.repo})`);
    }
    if (v.status) {
      const reason = status(p, key);
      if (reason) {
        out(reason);
        return 1;
      }
      const { commit, result } = record(p, key);
      out(result === 'none' ? `nothing was checked: gates.final is empty (recorded on ${commit.slice(0, 7)})`
        : `fresh pass on ${commit.slice(0, 7)}`);
      return 0;
    }
    const { cfg, base } = baseConfig(p);
    const g = await untilSignal((stop) => runGate(p, cfg, key, new Date(), base, stop));
    out(g.empty ? `gate: nothing was checked on ${g.commit.slice(0, 7)}, because gates.final is empty in the base config`
      : `gate ${g.passed ? 'pass' : 'fail'} on ${g.commit.slice(0, 7)}; log: ${shown(p, workFolder(p, key))}/gates.log`);
    return g.passed ? 0 : 1;
  } catch (e) {
    if (e instanceof GateRefused) {
      err(`asf: gate refused: ${e.message}`);
      return 2;
    }
    if (e instanceof GateStopped) {
      err(`asf: gate ${e.message}; nothing was recorded`);
      return 2;
    }
    throw e;
  }
}

async function cmdMerge(v: Values, [key]: string[]): Promise<number> {
  if (v.summary ? key !== undefined || v['dry-run'] : key === undefined) {
    err(`usage: ${COMMANDS.merge.usage}`);
    return 2;
  }
  const p = project();
  if (p === null) return 1;
  if (v.summary) {
    const lines = mergeSummary(p, process.env);
    for (const line of lines.length ? lines : ['no work has been decided on yet']) out(line);
    return 0;
  }
  if (process.env.ASF_UNATTENDED) { // the runner decides once the session is over, by its own gate and not by gates.md
    err('asf: a run session does not merge; the runner decides when the work is done');
    return 2;
  }
  const target = projectForKey(p, key);
  if (target !== p) {
    err(`asf: run asf merge ${key} in a checkout of its branch, in repo ${target.repoName} (${target.repo})`);
    return 2;
  }
  const r = await untilSignal((stop) => mergeKey(p, key, { env: process.env, claudeBin: claudeBin(process.env), start: claudeSession,
    clock: () => new Date(), sleep: (s) => sleepUnless(s, stop), signal: stop, log: err, dryRun: Boolean(v['dry-run']) }));
  out(`${key}: ${mergeLine(r)}`);
  return r.reasons.length ? 1 : 0;
}

function cmdNextId(_v: Values, [prefix]: string[]): number {
  if (!PREFIX_RE.test(prefix)) {
    err('asf: prefix must be 2 to 10 capitals or digits, starting with a capital');
    return 1;
  }
  const p = project();
  if (p === null || specsOff(p)) return 1;
  out(nextId(loadSpecs(p.specsDir as string), prefix));
  return 0;
}

function cmdCheck(): number {
  const p = project();
  if (p === null) return 1;
  const problems = runCheck(p);
  for (const pr of problems) out(`${pr.path}:${pr.line}: ${pr.warning ? 'warning: ' : ''}${pr.message}`);
  const failed = problems.some((pr) => !pr.warning);
  if (!failed) out('ok');
  return failed ? 1 : 0;
}

/** Says so and returns true when the project has specs turned off. */
function specsOff(p: Project): boolean {
  if (p.specsDir !== null) return false;
  err('asf: specs are off for this project (specs.enabled: false)');
  return true;
}

function cmdRef(_v: Values, [id]: string[]): number {
  const p = project();
  if (p === null || specsOff(p)) return 1;
  const { definition, cites } = findRefs(p, id);
  if (definition) {
    const [file, line] = definition;
    const lines = readLines(path.resolve(p.repo, file)) ?? [];
    out(`${file}:${line}: ${(lines[line - 1] ?? '').trim()}`);
  } else {
    err(`asf: ${id} is not defined in any spec`);
  }
  for (const c of cites) out(c);
  return definition ? 0 : 1;
}

/** Everything a session reads before it builds `<key>`, in one call: paths, git state, the work files, the cited
 * requirements and the config values a build needs. At `review` and `ready` only the paths and git state: measured
 * there, it saved little, and the tests of review fixes got worse. */
function cmdBrief(_v: Values, [key]: string[]): number {
  const found = project();
  if (found === null) return 1;
  const p = projectForKey(found, key);
  const folder = workFolder(p, key);
  const planFile = path.join(folder, 'plan.md');
  if (!fs.statSync(planFile, { throwIfNoEntry: false })?.isFile()) {
    err(`asf: no plan for ${key} (asf work shows where it lives)`);
    return 1;
  }
  const head = (title: string) => out(`\n## ${title}`);
  out(`# asf brief ${key}`);
  head('where');
  cmdWhere({ json: true }, [key]);
  const cwd = process.cwd();
  head('git');
  out(`branch: ${git(['branch', '--show-current'], cwd, false) || '(detached)'}`);
  const changes = git(['status', '--porcelain'], cwd, false);
  out(`status: ${changes ? `\n${changes}` : 'clean'}`);
  out(git(['log', '--oneline', '-5'], cwd, false));
  const plan = parsePlan(planFile);
  if (['review', 'ready'].includes(plan.status)) {
    head('plan');
    out(`status: ${plan.status}\nThe rest of the brief is for building: read the work files as usual.`);
    return 0;
  }
  for (const name of ['plan.md', 'questions.md', 'handoff.md']) {
    const file = path.join(folder, name);
    head(name);
    out(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd() : '(none)');
  }
  const ids = (plan.header.specs ?? '').split(/[\s,]+/).filter((id) => /^[A-Z][A-Z0-9]*-\d+$/.test(id));
  if (ids.length && !specsOff(p)) {
    head('requirements');
    for (const id of ids) {
      const { definition } = findRefs(p, id);
      if (!definition) {
        out(`${id}: not defined in any spec`);
        continue;
      }
      const [file, line] = definition;
      const lines = readLines(path.resolve(p.repo, file)) ?? [];
      // the requirement's heading and its body, up to the next heading
      out(`${file}:${line}: ${(lines[line - 1] ?? '').trim()}`);
      for (let i = line; i < lines.length && !/^#{1,6}\s/.test(lines[i]); i++) if (lines[i].trim()) out(lines[i]);
    }
  }
  head('config');
  for (const k of ['git.base', 'git.commit', 'gates.every', 'gates.final', 'gates.attempts',
    'testing.tdd', 'testing.rules']) {
    let value: unknown;
    try {
      value = get(p.cfg, k);
    } catch {
      continue;
    }
    out(`${k}: ${formatValue(value)}`);
  }
  return 0;
}

/** `<key>`, or `<key> (<repo>)` in a project with repos when the key's plan names one. */
function keyShown(p: Project, key: string, repo: string | null): string {
  return p.repos.length && repo ? `${key} (${repo})` : key;
}

/** 0: sent to the run; 3: no run is building the key, so the answer is written where the work lives. */
function cmdAnswer(_v: Values, [key, id, text = '']: string[]): number {
  if (!KEY.test(key)) {
    err(`asf: ${key} is not a work key`);
    err(`usage: ${COMMANDS.answer.usage}`);
    return 2;
  }
  const p = project();
  if (p === null) return 1;
  const r = answerRun(p, key, id, text, new Date());
  if (typeof r === 'object') {
    err(`asf: ${r.why}`);
    return 1;
  }
  out(r === 'sent' ? `${key} ${id}: sent to the run, which records it before its next session`
    : `${key} ${id}: no run is building ${key}; nothing was sent`);
  return r === 'sent' ? 0 : 3;
}

function cmdQuestions(v: Values): number {
  const p = project();
  if (p === null) return 1;
  const items = gather(p);
  if (v.json) {
    out(JSON.stringify(items.map((i) => ({ key: i.key, id: i.question.id, kind: i.question.kind,
      title: i.question.title, blocks: i.question.blocks, touches: i.question.touches, location: i.location,
      checked_out: i.checkedOut, running: i.key !== 'specs' && isRunning(p, i.key), repo: i.repo, options: i.question.options,
      from: i.question.from })), null, 2));
    return 0;
  }
  for (const i of items) {
    const q = i.question;
    out(`${keyShown(p, i.key, i.repo)} ${q.id} ${q.kind} blocks ${q.blocks.length} — ${q.title}  [${i.location}]`);
  }
  return 0;
}

function cmdWork(v: Values): number {
  const p = project();
  if (p === null) return 1;
  const rows = workList(p);
  if (v.json) {
    out(JSON.stringify(rows, null, 2));
    return 0;
  }
  for (const w of rows) {
    out(`${keyShown(p, w.key, w.repo)} ${w.status} ${w.size} done ${w.done} open ${w.open} blocked ${w.blocked} `
      + `questions ${w.questions} assumptions ${w.assumptions}  [${w.location}]`);
  }
  return 0;
}

function cmdRoute(v: Values, [key]: string[]): number {
  const risk = v.risk as string | undefined;
  if (risk !== undefined && !RISKS.includes(risk)) {
    err(`asf: --risk must be one of ${RISKS.join(', ')} (got ${risk})`);
    return 2;
  }
  if (v['follow-up'] && !key) {
    err('asf: --follow-up needs a work key');
    return 1;
  }
  if (Boolean(key) === Boolean(risk) || (key && v.surfaces !== undefined)) {
    err('asf: give a work key, or --risk with optional --surfaces; not both');
    return 1;
  }
  const found = project();
  if (found === null) return 1;
  const p = key ? projectForKey(found, key) : found;
  try {
    const { cfg, ref } = base(p);
    let r: string;
    let surfaces: string[];
    if (key) {
      const file = path.join(workFolder(p, key), 'plan.md');
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        err(`asf: no plan for ${key}`);
        return 1;
      }
      const plan = parsePlan(file);
      [r, surfaces] = [plan.risk, plan.surfaces];
    } else {
      [r, surfaces] = [risk as string, String(v.surfaces ?? '').split(',').map((s) => s.trim()).filter(Boolean)];
    }
    const since = (v.since as string | undefined) ?? null;
    const tree = reviewTree(p, process.cwd());
    if (v['follow-up']) {
      const folder = workFolder(p, key);
      const rounds = fs.readdirSync(folder).map((f) => /^review-(\d+)\.md$/.exec(f)).filter((m) => m !== null)
        .sort((a, b) => Number(b[1]) - Number(a[1]));
      if (!rounds.length) {
        err(`asf: ${key} has no earlier review round to follow up`);
        return 1;
      }
      const last = parseReview(path.join(folder, rounds[0][0]));
      const commit = last.header.commit ?? '';
      if (!/^[0-9a-f]{40}$/.test(commit)) {
        err(`asf: ${rounds[0][0]} of ${key} names no reviewed commit`);
        return 1;
      }
      // after a rebase a diff from the old commit would hold the base branch's changes too: a full round then
      if (inHistory(tree, commit)) {
        const round = reviewers(p, cfg, ref, r, surfaces,
          { earlier: last.reviewers.map((x) => x.model), since: commit, tree, work: folder });
        out(JSON.stringify({ ...round, previous: { file: last.path, commit } }, null, 2));
        return 0;
      }
    }
    out(JSON.stringify(reviewers(p, cfg, ref, r, surfaces, { since, tree, work: key ? workFolder(p, key) : null }), null, 2));
    return 0;
  } catch (e) {
    if (e instanceof RouteError) {
      err(`asf: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

function cmdTidy(v: Values, targets: string[]): number {
  if (Boolean(v.apply) !== targets.length > 0) {
    err('asf: --apply takes the targets to remove; without it, tidy takes none');
    err('usage: asf tidy [--apply TARGET...]');
    return 2;
  }
  const p = project();
  if (p === null) return 1;
  if (isWorkspaceSession(p)) return tidyWorkspace(p, v.apply ? targets : null);
  const actions = planTidy(p);
  const stop = blocked(actions);
  if (v.apply && stop !== null) {
    err(`asf: tidy refused: ${stop}`);
    return 1;
  }
  if (v.apply) applyTidy(p, actions, targets);
  else for (const a of actions) out(`${a.kind} ${a.target} — ${a.reason}`);
  return 0;
}

/** Tidy from the workspace folder: each repo's lines prefixed `<repo>: `, then the project's notes. With
 * `targets` (`<repo>:<target>`), apply each in its repo; a repo that cannot be tidied refuses only its own. */
function tidyWorkspace(p: Project, targets: string[] | null): number {
  const plans = planWorkspace(p);
  if (targets === null) {
    for (const { name, actions } of plans) for (const a of actions) out(`${name}: ${a.kind} ${a.target} — ${a.reason}`);
    for (const a of projectNotes(p)) out(`${a.kind} ${a.target} — ${a.reason}`);
    return 0;
  }
  const names = new Set(plans.map((x) => x.name));
  for (const t of targets.filter((x) => !x.includes(':') || !names.has(x.split(':')[0]))) {
    out(`refused ${t} — name its repo: <repo>:<target>`);
  }
  let code = 0;
  for (const { name, repo, actions } of plans) {
    const mine = targets.filter((t) => t.startsWith(name + ':')).map((t) => t.slice(name.length + 1));
    if (!mine.length) continue;
    const stop = blocked(actions);
    if (repo === null || stop !== null) {
      err(`asf: tidy refused: ${name}: ${stop}`);
      code = 1;
    } else {
      applyTidy(repo, actions, mine, (line) => out(`${name}: ${line}`));
    }
  }
  return code;
}

/** The `claude` the run sessions start: ASF_CLAUDE_BIN, else the first executable `claude` on PATH; null when
 * there is none. */
function claudeBin(env: NodeJS.ProcessEnv): string | null {
  if (env.ASF_CLAUDE_BIN) return env.ASF_CLAUDE_BIN;
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const file = path.join(dir, 'claude');
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* not here */ }
  }
  return null;
}

/** Runs `work`, whose signal SIGTERM or Ctrl-C aborts, with the signal's name as the reason. */
async function untilSignal<T>(work: (stop: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const onSignal = (name: NodeJS.Signals) => stop.abort(name);
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  try {
    return await work(stop.signal);
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
  }
}

/** `seconds`, or less when `stop` is aborted. */
function sleepUnless(seconds: number, stop: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (stop.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      stop.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, seconds * 1000);
    stop.addEventListener('abort', done, { once: true });
  });
}

async function cmdRun(v: Values, keys: string[]): Promise<number> {
  if (v.answered && v.apply) {
    err('asf: --answered and --apply cannot be used together');
    err(`usage: ${COMMANDS.run.usage}`);
    return 2;
  }
  if ((v.answered || v.apply) && keys.length !== 1) {
    err(`asf: --${v.apply ? 'apply' : 'answered'} takes exactly one key`);
    err(`usage: ${COMMANDS.run.usage}`);
    return 2;
  }
  const mode = v.apply ? 'apply' : v.answered ? 'answered' : 'build';
  const p = project();
  if (p === null) return 1;
  let start: StartSession = claudeSession;
  let bin: string | null;
  const replay = process.env.ASF_REPLAY; // scripted sessions, for the demo repo only; empty counts as unset
  const evalModule = process.env.ASF_EVAL; // real sessions in a clean environment, recorded; fixture only, empty counts as unset
  if (replay && evalModule) {
    err('asf: ASF_EVAL and ASF_REPLAY cannot both be set');
    return 2;
  }
  if (replay || evalModule) {
    const name = replay ? 'ASF_REPLAY' : 'ASF_EVAL';
    if (git(['config', '--local', '--get', 'asf.fixture'], worktrees(resolvePath(p.repo))[0].path, false) === '') {
      err(`asf: ${name} is set, but this repo is not a replay fixture (git config asf.fixture)`);
      return 2;
    }
    // a path built at run time, so the bundle holds none of the replay or eval code
    if (replay) {
      start = (await import(pathToFileURL(replay).href)).replaySession as StartSession;
      bin = 'replay';
    } else {
      start = (await import(pathToFileURL(evalModule as string).href)).evalSession as StartSession;
      bin = claudeBin(process.env); // real sessions need the real claude
    }
  } else {
    bin = claudeBin(process.env);
  }
  const outcomes = await untilSignal((stop) => run(p, keys, { start, claudeBin: bin,
    clock: () => new Date(), sleep: (s) => sleepUnless(s, stop), out: (t) => process.stdout.write(t),
    env: process.env, dryRun: Boolean(v['dry-run']), stop, mode }));
  if (v['dry-run']) return outcomes.length ? 1 : 0; // a dry run returns only the keys that would not run
  return exitCode(outcomes);
}

/** Never fails a session: any error is swallowed and the exit code is 0. */
function cmdHookContextBudget(): number {
  try {
    const result = hook(JSON.parse(fs.readFileSync(0, 'utf8')), process.env, os.tmpdir());
    if (result) out(JSON.stringify(result));
  } catch { /* never fail the session */ }
  return 0;
}

/** The board in the foreground until Ctrl-C; a board already running is printed (and opened) instead. */
async function cmdBoard(v: Values): Promise<number> {
  let port: number | null = null;
  if (v.port !== undefined) {
    port = /^\d+$/.test(String(v.port)) ? Number(v.port) : NaN;
    if (!(port >= 1 && port <= 65535)) {
      err('asf: --port must be a number from 1 to 65535');
      err(`usage: ${COMMANDS.board.usage}`);
      return 2;
    }
  }
  const home = asfHome();
  const running = await runningBoard(home);
  if (running !== null) {
    out(running);
    if (!v['no-open']) openUrl(running);
    return 0;
  }
  readProjects(home); // a board.yaml that cannot be used stops it here
  let board: Awaited<ReturnType<typeof startBoard>>;
  try {
    board = await startBoard({ home, port, open: !v['no-open'], pollPrs: true, env: process.env });
  } catch (e) {
    if (e instanceof PortTaken) {
      err(`asf: ${e.message}`);
      return 1;
    }
    throw e;
  }
  out(board.url);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await board.close();
  return 0;
}

function cmdBoardAdd(_v: Values, [dir]: string[]): number {
  const home = asfHome();
  const folder = path.resolve(dir ?? process.cwd());
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    err(`asf: ${folder} is not a folder`);
    return 1;
  }
  const listed = readProjects(home).map((e) => e.path);
  const entry = addProject(home, folder);
  out(listed.includes(entry.path) ? `already listed: ${entry.name}` : `added ${entry.name} (${entry.path})`);
  return 0;
}

function cmdBoardRemove(_v: Values, [dir]: string[]): number {
  const home = asfHome();
  const before = readProjects(home);
  if (!removeProject(home, path.resolve(dir))) {
    err(`asf: ${dir} is not on the board`);
    return 1;
  }
  const left = new Set(readProjects(home).map((e) => e.path));
  out(`removed ${before.filter((e) => !left.has(e.path)).map((e) => e.name).join(', ')}`);
  return 0;
}

const COMMANDS: Record<string, Command> = {
  'config get': { usage: 'asf config get <dotted.key> [--repo <name>]', options: { repo: { type: 'string' } },
    positionals: [1, 1], run: cmdConfigGet },
  where: { usage: 'asf where [<KEY>] [--json]', options: { json: { type: 'boolean' } }, positionals: [0, 1], keys: true,
    run: cmdWhere },
  link: { usage: 'asf link [<id>] [--new [--no-specs] [--workspace]] [--repo <name>]',
    options: { new: { type: 'boolean' }, 'no-specs': { type: 'boolean' }, workspace: { type: 'boolean' },
      repo: { type: 'string' } }, positionals: [0, 1], run: cmdLink },
  save: { usage: 'asf save -m <message>', options: { message: { type: 'string', short: 'm' } }, positionals: [0, 0],
    run: cmdSave },
  gate: { usage: 'asf gate <KEY> [--status]', options: { status: { type: 'boolean' } }, positionals: [1, 1], keys: true,
    run: cmdGate },
  merge: { usage: 'asf merge <KEY> [--dry-run] | asf merge --summary',
    options: { 'dry-run': { type: 'boolean' }, summary: { type: 'boolean' } }, positionals: [0, 1], keys: true, run: cmdMerge },
  brief: { usage: 'asf brief <KEY>', positionals: [1, 1], keys: true, run: cmdBrief },
  'next-id': { usage: 'asf next-id <PREFIX>', positionals: [1, 1], run: cmdNextId },
  check: { usage: 'asf check', positionals: [0, 0], run: cmdCheck },
  ref: { usage: 'asf ref <ID>', positionals: [1, 1], run: cmdRef },
  work: { usage: 'asf work [--json]', options: { json: { type: 'boolean' } }, positionals: [0, 0], run: cmdWork },
  questions: { usage: 'asf questions [--json]', options: { json: { type: 'boolean' } }, positionals: [0, 0],
    run: cmdQuestions },
  answer: { usage: 'asf answer <KEY> <Qn> [<text>]', positionals: [2, 3], run: cmdAnswer },
  route: { usage: 'asf route <KEY> [--follow-up] [--since <commit>] | asf route --risk low|medium|high [--surfaces a,b] '
    + '[--since <commit>]',
    options: { 'follow-up': { type: 'boolean' }, since: { type: 'string' }, risk: { type: 'string' }, surfaces: { type: 'string' } }, positionals: [0, 1],
    keys: true, run: cmdRoute },
  tidy: { usage: 'asf tidy [--apply TARGET...]', options: { apply: { type: 'boolean' } }, positionals: [0, Infinity],
    run: cmdTidy },
  run: { usage: 'asf run [--dry-run] [--answered | --apply] <KEY>...',
    options: { 'dry-run': { type: 'boolean' }, answered: { type: 'boolean' }, apply: { type: 'boolean' } },
    positionals: [1, Infinity], keys: true, run: cmdRun },
  board: { usage: 'asf board [--port <n>] [--no-open]',
    options: { port: { type: 'string' }, 'no-open': { type: 'boolean' } }, positionals: [0, 0], run: cmdBoard },
  'board add': { usage: 'asf board add [<path>]', positionals: [0, 1], run: cmdBoardAdd },
  'board remove': { usage: 'asf board remove <path>', positionals: [1, 1], run: cmdBoardRemove },
  'hook context-budget': { usage: 'asf hook context-budget', positionals: [0, 0], run: cmdHookContextBudget },
};

function usageAll(): string {
  return 'usage: ' + Object.values(COMMANDS).map((c) => c.usage).join('\n       ');
}

/** Handles one command line; returns the exit code. */
export async function main(argv: string[]): Promise<number> {
  if (argv[0] === '--version') {
    out(VERSION);
    return 0;
  }
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h') {
    (argv.length ? out : err)(usageAll());
    return argv.length ? 0 : 2;
  }
  const words = argv.length > 1 && Object.hasOwn(COMMANDS, `${argv[0]} ${argv[1]}`) ? 2 : 1;
  const name = argv.slice(0, words).join(' ');
  const cmd = COMMANDS[name];
  if (!cmd) {
    err(`asf: unknown command ${name}`);
    err(usageAll());
    return 2;
  }
  let values: Values;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({ args: argv.slice(words), options: cmd.options ?? {}, strict: true,
      allowPositionals: true }) as { values: Values; positionals: string[] });
  } catch (e) {
    err(`asf: ${(e as Error).message}`);
    err(`usage: ${cmd.usage}`);
    return 2;
  }
  if (positionals.length < cmd.positionals[0] || positionals.length > cmd.positionals[1]) {
    err(`asf: wrong number of arguments for ${name}`);
    err(`usage: ${cmd.usage}`);
    return 2;
  }
  const notKey = cmd.keys ? positionals.find((k) => !KEY.test(k)) : undefined;
  if (notKey !== undefined) {
    err(`asf: ${notKey} is not a work key`);
    err(`usage: ${cmd.usage}`);
    return 2;
  }
  try {
    return await cmd.run(values, positionals);
  } catch (e) {
    if (e instanceof GitError) { // e.g. git outside a repository
      err(`asf: ${argv[0]} failed: ${why(e)}`);
      return 1;
    }
    if (e instanceof NotSetUp || e instanceof ConfigError || e instanceof BoardFileError) {
      err(`asf: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

process.exitCode = await main(process.argv.slice(2));
