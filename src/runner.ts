/** The unattended runner: fresh headless sessions for approved work, one after another, in a worktree.
 * It never creates tickets, never asks and never switches the main checkout. It merges only what the merge check
 * (merge/) finds safe, in a project whose gates.merge is auto.
 *
 * This file runs the keys and prints the summary. In runner/: repo.ts places a key's work, build.ts builds it,
 * final-gates.ts gates it, repo.ts then has it merged or left, answers.ts records what was answered on the board. */
import { ConfigError, MissingKey, get } from './config.ts';
import { NotSetUp } from './errors.ts';
import { GitError, resolvePath, why as whyGit, worktrees } from './git.ts';
import { gather } from './questions.ts';
import { num, stopTime } from './runner/limits.ts';
import { type Outcome, outcome } from './runner/outcome.ts';
import { Repo, type RunOptions, type RunShared } from './runner/repo.ts';
import { loginProblem } from './session.ts';
import { isoLocal, prepareRuns, startRun, updateRun } from './status.ts';
import { type Project, findProject, projectForKey } from './store.ts';

export { gatesEmpty } from './runner/answers.ts';
export { replaySeconds, resetWait } from './runner/limits.ts';
export { exitCode } from './runner/outcome.ts';
export type { RunOptions } from './runner/repo.ts';

const NO_CLAUDE = 'cannot find claude on PATH; set ASF_CLAUDE_BIN to its path';

/** What refuses a run or a key before any work: a config or set-up error, as its outcome detail. */
function setUpError(e: unknown, prefix: string): string {
  if (e instanceof MissingKey) return `config: '${e.message}'`;
  if (e instanceof ConfigError) return `config: ${e.message}`;
  if (e instanceof NotSetUp) return prefix + e.message;
  throw e;
}

/** Build each key in turn, each in its own repo, and print a summary. Dry run: print what would run; return only
 * the refusals. */
export async function run(p: Project, keys: string[], opts: RunOptions): Promise<Outcome[]> {
  const { out, clock } = opts;
  const dryRun = Boolean(opts.dryRun);
  const shared: RunShared = { spent: 0, runFile: null, usdRun: 0, stop: null };
  const repos = new Map<string, Repo | string>(); // per main checkout: its repo, or why its keys are refused
  const byKey = new Map<string, Repo | string>(); // per key: its repo, or why it is refused
  try { // before anything else: asf:dispatch puts its log in there, even for a dry run or a refused one
    prepareRuns(p, p.repo);
  } catch { /* never fail a run */ }
  const repoOf = (kp: Project, main: string, claude: string): Repo | string => {
    try { // the project as seen from the repo's main checkout, wherever the run started
      return new Repo(main, kp.repo === main ? kp : findProject(main, opts.env), claude, opts, shared);
    } catch (e) {
      return setUpError(e, 'config: ');
    }
  };
  // why the whole run is refused: no claude, or one signed out (a dry run too, which would else say "would run")
  let all = opts.claudeBin === null ? NO_CLAUDE : loginProblem(opts.claudeBin, opts.env);
  let limits = p.projectCfg;
  if (!all) {
    try { // the limits of the whole run are the project's, whichever repos its keys are in
      // a committed project's are its main checkout's, wherever the run started
      limits = p.kind === 'committed' ? findProject(worktrees(resolvePath(p.repo))[0].path, opts.env).projectCfg
        : p.projectCfg;
      shared.usdRun = num(limits, 'loop.max_usd_per_run', 0);
      shared.stop = stopTime(get(limits, 'loop.stop_at'), clock());
    } catch (e) {
      all = setUpError(e, 'config: ');
    }
  }
  for (const k of keys) {
    if (all || opts.claudeBin === null) {
      byKey.set(k, all);
      continue;
    }
    let at = '';
    try {
      const kp = projectForKey(p, k);
      at = kp.repo;
      const main = worktrees(resolvePath(kp.repo))[0].path;
      if (!repos.has(main)) repos.set(main, repoOf(kp, main, opts.claudeBin));
      byKey.set(k, repos.get(main) as Repo | string);
    } catch (e) { // e.g. a repo folder that is not a git repo: refuse its keys, run the others
      byKey.set(k, e instanceof GitError ? `git failed in ${at}: ${whyGit(e)}` : setUpError(e, ''));
    }
  }
  const first = [...repos.values()].find((r) => r instanceof Repo);
  if (first && !dryRun) {
    try {
      shared.runFile = startRun(first.status, keys, shared.usdRun, String(get(limits, 'loop.stop_at') || ''),
        process.pid, clock());
    } catch { /* never fail a run */ }
  }
  const outcomes: Outcome[] = [];
  try {
    for (const k of keys) {
      const r = byKey.get(k) as Repo | string;
      let o: Outcome | null;
      if (typeof r === 'string') {
        o = outcome(k, 'refused', r);
      } else {
        try {
          o = await r.one(k, dryRun);
        } catch (e) { // one key's error must not end the run or lose the summary
          o = outcome(k, 'failed', `runner error: ${e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)}`);
        }
      }
      const noter = r instanceof Repo ? r : first;
      if (o && !dryRun && noter) noter.note(k, 'outcome', { result: o.result, detail: o.detail });
      if (o) outcomes.push(o);
    }
  } finally {
    if (shared.runFile) {
      try {
        updateRun(shared.runFile, { spent: shared.spent, ended: isoLocal(clock()) });
      } catch { /* never fail a run */ }
    }
  }
  const items = !dryRun ? gather(p) : [];
  for (const o of outcomes) {
    const kinds = items.filter((i) => i.key === o.key).map((i) => i.question.kind);
    o.questions = kinds.filter((k) => k === 'question').length;
    o.assumptions = kinds.filter((k) => k === 'assumption').length;
    out(`${o.key}: ${o.result} — ${o.detail}\n`);
    if (o.pr) out(`  PR ${o.pr}\n`);
    if (o.merge) out(`  ${o.merge}\n`);
    if (!dryRun) out(`  ${o.questions} open questions, ${o.assumptions} assumptions to confirm\n`);
  }
  if (outcomes.some((o) => o.questions || o.assumptions)) out('Settle them with asf:answer.\n');
  return outcomes;
}
