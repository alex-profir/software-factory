/** What every key's story shares: the context a scripted session is given, matching an answer to an option, the
 * canned files, and the steps every key ends with. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type Option, parseQuestions } from '../../../src/work.ts';
import { FIXTURE } from '../fixture.ts';
import { openPr, readHost, setChecks } from '../host.ts';
import type { Block, Step } from '../steps.ts';

export interface Ctx {
  key: string;
  cwd: string;
  prompt: string;
  /** apply: the runner's session that applies the board's answers and builds nothing */
  mode: 'apply' | 'build';
  /** the runner's final gates failed on the last commit */
  gateFailed: boolean;
  status: string;
  ticked: number[];
  tasks: number[];
  /** `answer` is the owner's text, without the ` — <name>, <date>` that follows it */
  questions: Array<{ id: string; kind: 'question' | 'assumption'; status: string; answer: string }>;
  scenes: Set<string>;
  /** a session's usage at or past this many tokens is cut at the context ceiling */
  ceilingTokens: number;
  /** the fake host's state file (ASF_REPLAY_HOST) */
  hostFile: string;
  /** the replay's speed; 0 is no pacing (tests) */
  speed: number;
  /** the run has already waited out a usage limit (a `wait` event of that kind in the key's events) */
  limited: boolean;
}

/** The optional scenes, which ASF_REPLAY_SCENES names (comma separated); off unless named. `demo.ts` rejects any
 * other name.
 * - usage-limit: the first build session of list-units hits the usage limit after ticking task 1.
 * - spec-question: the seed commits one open question in specs/_questions.md on main.
 * - ci-red: list-units' PR starts with failing checks, which then re-run and pass. */
export const SCENES = ['usage-limit', 'spec-question', 'ci-red'] as const;

/** The index of the option the answer names (its label, trimmed, case ignored: the board records the picked option's
 * label), else the recommended option's (the first when none is marked). */
export function variant(q: { answer: string }, opts: Option[]): number {
  const named = opts.findIndex((o) => names(q.answer, o));
  if (named >= 0) return named;
  return Math.max(0, opts.findIndex((o) => o.recommended));
}

/** Whether the answer is the option's label, as `variant` compares them. */
export function names(answer: string, option: Option): boolean {
  return option.label.trim().toLowerCase() === answer.trim().toLowerCase();
}

/** The `## Decisions` line for question `id` answered `answer` and built as option `index` of `opts`: the canned
 * decision `decision` when the answer names that option, else the owner's own text and the option it was built as. */
export function decisionLine(id: string, answer: string, opts: Option[], index: number, decision: string): string {
  return names(answer, opts[index]) ? `- ${id}: ${decision.trim()}` : `- ${id}: ${answer.trim()} (built as option ${index + 1})`;
}

/** A canned file of the key, from fixtures/unit-converter/replay/<key>/. */
export function canned(key: string, rel: string): string {
  return fs.readFileSync(path.join(FIXTURE, 'replay', key, rel), 'utf8');
}

/** Whether the key has the canned file. */
export function hasCanned(key: string, rel: string): boolean {
  return fs.existsSync(path.join(FIXTURE, 'replay', key, rel));
}

/** The options of question `id` in the key's canned questions file `file`. */
export function cannedOptions(key: string, file: string, id: string): Option[] {
  return parseQuestions(file, canned(key, file)).find((q) => q.id === id)?.options ?? [];
}

export function read(cwd: string, rel: string): string {
  const file = path.join(cwd, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

export function insertBefore(text: string, marker: string, inserted: string): string {
  const at = text.indexOf(marker);
  if (at < 0) throw new Error(`replay: "${marker}" is not in the file`);
  return text.slice(0, at) + inserted + text.slice(at);
}

/** `text` with `from` replaced by `to`; throws when `from` is not in it, so a canned edit never silently misses. */
export function replaceOnce(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`replay: "${from.trim()}" is not in the file`);
  return text.replace(from, () => to);
}

/** Git in `cwd`; its trimmed output. Throws on failure, which ends the scripted session with an error. */
export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DD HH:MM`, local, as review files have it. */
export function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A canned review file of the key with the reviewed commit and the date filled in. */
export function reviewText(key: string, rel: string, cwd: string): string {
  return canned(key, rel).replace('{commit}', git(cwd, 'rev-parse', 'HEAD')).replace('{date}', stamp(new Date()));
}

/** A tool call of the main agent or a sub-agent. A path is made absolute in `cwd`, as Claude gives it. */
export function tool(cwd: string, name: string, arg: string): Block {
  if (['Read', 'Edit', 'Write'].includes(name)) return { name, input: { file_path: path.join(cwd, arg) } };
  if (name === 'Bash') return { name, input: { command: arg } };
  if (name === 'Grep') return { name, input: { pattern: arg } };
  return { name, input: { description: arg } }; // Agent
}

/** `blocks` as the main agent's, in a step's `blocks`. */
export function main(...blocks: Block[]): Array<{ main: Block }> {
  return blocks.map((b) => ({ main: b }));
}

/** `blocks` as a sub-agent's (a reviewer's), in a step's `blocks`. */
export function sub(...blocks: Block[]): Array<{ sub: Block }> {
  return blocks.map((b) => ({ sub: b }));
}

/** A session that finds nothing to do: it says so and changes nothing. */
export function idle(ctx: Ctx): Step {
  return { tools: [{ text: `Nothing to do for ${ctx.key} at status ${ctx.status}.` }], tokens: 30_000 };
}

/** Adds `line` at the end of the plan's `## Decisions`, creating the section at the end when there is none. */
export function addDecision(plan: string, line: string): string {
  const body = plan.replace(/\n*$/, '\n');
  const at = body.search(/^## Decisions$/m);
  if (at < 0) return `${body}\n## Decisions\n${line}\n`;
  const next = body.slice(at + 1).search(/^## /m); // the section after it, if any
  const end = next < 0 ? body.length : at + 1 + next;
  const before = body.slice(0, end).replace(/\n*$/, '\n');
  return before + line + '\n' + (next < 0 ? '' : '\n' + body.slice(end));
}

/** A `run` that adds each of `lines` to the `## Decisions` of the plan at `plan` (relative to the worktree); the
 * plan is committed with the step. Nothing to add: no `run`. */
export function decide(plan: string, lines: string[]): Step['run'] {
  if (!lines.length) return undefined;
  return (wt) => {
    const file = path.join(wt, plan);
    fs.writeFileSync(file, lines.reduce(addDecision, fs.readFileSync(file, 'utf8')));
  };
}

/** The finish: push, open the PR on the fake host (or find the one the branch has open, whose CI then runs again
 * on the new head), write the report with its URL, commit and push again. The report needs the PR's URL, so this
 * step commits by itself in `run`; the step's own commit then has nothing left. Run again on the same branch, as
 * after an overturn, it updates the report and pushes to the same PR. */
export function finish(ctx: Ctx, title: string, report: (url: string) => string): Step {
  const { cwd, key } = ctx;
  const work = `work/${key}`;
  const branch = `feat/${key}`;
  const again = readHost(ctx.hostFile).some((p) => p.headRefName === branch && p.state === 'OPEN');
  return {
    status: 'done',
    run: (wt) => {
      git(wt, 'push', '-q', '-u', 'origin', branch);
      const pr = openPr(ctx.hostFile, branch, `${key}: ${title}`, git(wt, 'rev-parse', 'HEAD'));
      if (again) setChecks(ctx.hostFile, pr.number, 'none');
      fs.writeFileSync(path.join(wt, work, 'report.md'), report(pr.url));
      fs.rmSync(path.join(wt, work, 'handoff.md'), { force: true });
      git(wt, 'add', '-A', '--', work);
      if (git(wt, 'status', '--porcelain', '--', work)) {
        git(wt, 'commit', '-q', '-m', `${key}: ${again ? 'update' : 'add'} the report`);
      }
      git(wt, 'push', '-q');
    },
    tools: [tool(cwd, 'Bash', `asf gate ${key} --status`), tool(cwd, 'Bash', `git push -u origin ${branch}`),
      tool(cwd, 'Bash', `gh pr list --head ${branch} --state open`),
      ...again ? [] : [tool(cwd, 'Bash', `gh pr create --head ${branch} --title "${key}: ${title}"`)],
      tool(cwd, 'Write', `${work}/report.md`), tool(cwd, 'Bash', 'asf check'),
      { text: again ? 'Done again: the PR has the new commits.' : 'Done: the PR is open, and nothing is left open.' }],
    tokens: 120_000,
  };
}
