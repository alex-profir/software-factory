/** The final gates: run the base config's `gates.final`, record the result, tell whether a pass is still fresh. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand } from './command.ts';
import { type Config, get } from './config.ts';
import { GateRefused, GateStopped } from './errors.ts';
import { GitError, git, why } from './git.ts';
import { readHeader, readLines, splitLines } from './specs.ts';
import { literal } from './text.ts';
import { type Project, gateExclude, workFolder, writeRecord } from './store.ts';
import { parsePlan } from './work.ts';

export { GateRefused };

export const LOG_TAIL = 400;
export const NONE_LINE = 'None: gates.final is empty in the base config, so nothing was run.';
export const SHALLOW = 'cannot verify: shallow clone; fetch full history';

export interface Gate {
  /** nothing failed: also true when `empty` */
  passed: boolean;
  /** gates.final is empty, so nothing was checked; recorded as `result: none` */
  empty: boolean;
  commit: string;
  failures: number;
  lines: string[];
}

/** Paths outside `exclude` that differ from `since` in the working tree: the tracked ones, and the untracked. */
function changes(repo: string, exclude: string | null, since: string): { tracked: string[]; untracked: string[] } {
  const spec = exclude === null ? ['.'] : ['.', `:(exclude)${exclude}`];
  const paths = (args: string[]) => git([...args, '--', ...spec], repo).split('\0').filter(Boolean);
  return {
    tracked: paths(['diff', '-z', '--no-renames', '--name-only', since]),
    untracked: paths(['ls-files', '-z', '--others', '--exclude-standard']),
  };
}

/** Paths outside `exclude` that differ from `since` (HEAD when absent) in the working tree, untracked included. */
export function changedOutside(repo: string, exclude: string | null, since = 'HEAD'): string[] {
  const { tracked, untracked } = changes(repo, exclude, since);
  return [...new Set([...tracked, ...untracked])].sort();
}

/** '' when a pass on `commit` still holds; else why not. */
export function staleReason(repo: string, exclude: string | null, commit: string): string {
  const short = commit.slice(0, 7);
  if (spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: repo }).status !== 0) {
    return `stale: ${short} is not in this branch's history`;
  }
  const changed = changedOutside(repo, exclude, commit);
  return changed.length ? `stale: ${changed.slice(0, 5).join(', ')} changed since ${short}` : '';
}

/** The header of the work's gates.md; {} when there is none. */
export function record(p: Project, key: string): Record<string, string> {
  const lines = readLines(path.join(workFolder(p, key), 'gates.md'));
  return lines && lines.length ? readHeader(lines)[0] : {};
}

/** `commit` is not in this shallow clone, so its history cannot be checked. */
function unfetched(repo: string, commit: string): boolean {
  return spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: repo }).status !== 0
    && git(['rev-parse', '--is-shallow-repository'], repo, false) === 'true';
}

/** '' for a fresh pass (or a fresh record that there was nothing to run), else why the work has none (SHALLOW when a shallow clone cannot tell). */
export function status(p: Project, key: string): string {
  const header = record(p, key);
  if (!header.result) return 'no gate has run';
  if (header.result !== 'pass' && header.result !== 'none') return 'the last gate failed';
  if (!header.commit) return 'no gate has run';
  if (unfetched(p.repo, header.commit)) return SHALLOW;
  return staleReason(p.repo, gateExclude(p, key), header.commit);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The lines of a command's output, without the empty one after the last newline. */
function splitOutput(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Refuses (GateRefused), runs, records and commits. A git failure is a refusal, never a pass or a fail.
 * `cfg` is the base config; `base` is where it came from, as `<ref> @ <short hash>`, for the record. An aborted
 * `stop` ends the command in progress and records nothing (GateStopped). */
export async function runGate(p: Project, cfg: Config, key: string, now: Date, base: string, stop?: AbortSignal)
  : Promise<Gate> {
  try {
    return await run(p, cfg, key, now, base, stop);
  } catch (e) {
    if (e instanceof GitError) throw new GateRefused(`git failed: ${why(e)}`);
    throw e;
  }
}

async function run(p: Project, cfg: Config, key: string, now: Date, base: string, stop?: AbortSignal): Promise<Gate> {
  const folder = workFolder(p, key);
  const shown = path.relative(p.repo, folder).startsWith('..') ? folder : path.relative(p.repo, folder);
  const plan = path.join(folder, 'plan.md');
  if (!readLines(plan)) throw new GateRefused(`work folder ${shown} is not in this checkout`);
  const current = git(['branch', '--show-current'], p.repo);
  const branch = parsePlan(plan).header.branch ?? '';
  if (current !== branch) throw new GateRefused(`${branch} is not checked out here (on ${current || 'a detached HEAD'})`);
  const exclude = gateExclude(p, key);
  const { tracked, untracked } = changes(p.repo, exclude, 'HEAD');
  if (tracked.length) {
    throw new GateRefused(`uncommitted changes outside ${shown}: ${[...tracked, ...untracked].sort().join(', ')}; `
      + 'commit them, or stash them with git stash -u, first: the gate tests commits');
  }
  if (untracked.length) { // maybe the owner's own: never advise a stash
    throw new GateRefused(`untracked files outside ${shown}: ${untracked.join(', ')}; commit the ones this work made, and if `
      + 'the rest are not part of it, move the branch to a worktree: the gate tests commits');
  }

  const commit = git(['rev-parse', 'HEAD'], p.repo);
  const final = get(cfg, 'gates.final') ?? [];
  if (!Array.isArray(final) || !final.every((c) => typeof c === 'string')) { // a scalar would crash, or run per character
    throw new GateRefused(`gates.final in the base config must be a list of commands (got ${literal(final)})`);
  }
  const commands: string[] = final;
  const minutes = Number(get(cfg, 'gates.timeout_min') ?? 0);
  let lines: string[] = [];
  const log: string[] = [];
  let ok = true;
  for (const cmd of commands) {
    const r = await runCommand(cmd, p.repo, minutes * 60_000, stop);
    if (stop?.aborted) throw new GateStopped(`stopped while running ${cmd}`);
    const passed = r.code === 0 && !r.timedOut;
    const end = r.timedOut ? `timed out after ${minutes} min` : `exit ${r.code}`;
    let output = splitOutput(r.output);
    if (output.length > LOG_TAIL) output = [`... ${output.length - LOG_TAIL} earlier lines cut`, ...output.slice(-LOG_TAIL)];
    log.push(`$ ${cmd}`, ...output, end, '');
    lines.push(`- ${passed ? 'pass' : 'fail'} · ${end} · ${cmd}`);
    ok = ok && passed;
  }
  const left = changedOutside(p.repo, exclude);
  if (left.length) {
    lines.push(`- fail · left files · ${left.join(', ')}`);
    log.push(`left files: ${left.join(', ')}`, 'add the build output to .gitignore, or stop the command writing it', '');
    ok = false;
  }
  const empty = !commands.length;
  if (empty) lines = [NONE_LINE];

  const previous = parseInt(record(p, key).failures ?? '0', 10);
  const failures = ok ? 0 : (Number.isNaN(previous) ? 0 : previous) + 1;
  const md = [`# ${key} gates`, `result: ${empty ? 'none' : ok ? 'pass' : 'fail'}`, `commit: ${commit}`, `base: ${base}`,
    `date: ${stamp(now)}`, `failures: ${failures}`, '', '## Commands', ...lines];
  writeRecord(p, cfg, key, empty ? 'no final gates' : ok ? 'gate pass' : 'gate fail', 'the gate record', {
    [path.join(folder, 'gates.md')]: md.join('\n') + '\n',
    [path.join(folder, 'gates.log')]: log.length ? log.join('\n').replace(/\n+$/, '') + '\n' : '',
  });
  return { passed: empty || ok, empty, commit, failures, lines };
}

/** The work folder as messages show it: relative to the repo when inside it, else absolute. */
export function shownFolder(p: Project, key: string): string {
  const rel = path.relative(p.repo, workFolder(p, key));
  return rel.startsWith('..') || path.isAbsolute(rel) ? workFolder(p, key) : rel.split(path.sep).join('/');
}

/** Park the work on `question` (its lines after the header): an open question, a task `task` blocked on it
 * after the last task, `status: parked`, recorded as `summary`. */
export function parkOn(p: Project, cfg: Config, key: string, task: string, question: string[], summary: string): void {
  const folder = workFolder(p, key);
  const planPath = path.join(folder, 'plan.md');
  const questionsPath = path.join(folder, 'questions.md');
  const plan = parsePlan(planPath);
  const lines = readLines(planPath) ?? [];
  let old = fs.statSync(questionsPath, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(questionsPath, 'utf8') : '';
  const q = 1 + Math.max(0, ...[...old.matchAll(/^##\s+Q(\d+)\b/gm)].map((m) => parseInt(m[1], 10)));
  const n = 1 + Math.max(0, ...plan.tasks.map((t) => t.number));
  const tasks = lines.findIndex((x) => x.trim() === '## Tasks');
  const at = plan.tasks.length ? plan.tasks[plan.tasks.length - 1].line : tasks >= 0 ? tasks + 1 : lines.length;
  lines.splice(at, 0, `- [ ] ${n}. BLOCKED → Q${q}: ${task}`);
  const status = lines.findIndex((x) => x.startsWith('status:'));
  if (status < 0) throw new GateRefused(`${shownFolder(p, key)}/plan.md has no status line`);
  lines[status] = 'status: parked';
  const entry = [`## Q${q} · question · open`, 'touches:', `blocks: ${n}`, ...question, ''];
  old = splitLines(old).join('\n').replace(/\n+$/, '');
  writeRecord(p, cfg, key, summary, 'the park', {
    [planPath]: lines.join('\n'),
    [questionsPath]: (old ? old + '\n\n' : '') + entry.join('\n'),
  });
}

/** Park the work on failing gates, with a question saying how to unblock it. */
export function park(p: Project, cfg: Config, key: string, why: string): void {
  const rel = shownFolder(p, key);
  parkOn(p, cfg, key, 'make the final gates pass', [
    `The final gates fail: ${why}. The output is in ${rel}/gates.log. What would unblock it?`,
    `1. Fix it in a session with asf:pickup ${key} (recommended)`,
    '2. Change gates.final in the base config',
  ], 'park on failing gates');
}
