/** Tidy: remove finished work, its worktree and its branch once the git host says the PR is merged.
 *
 * The only code in the kit that deletes. Anything uncertain is kept: a failed git call counts as
 * "uncommitted changes", an unreachable host cleans nothing, and git's own refusals are respected
 * (`worktree remove` without --force; `branch -d`, and -D only for a tip the host says it merged). */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runCheck } from './check.ts';
import { get } from './config.ts';
import { GitError, git, localBranches, mergedHeads, prState, worktrees } from './git.ts';
import { homeOf, save, unstage } from './home.ts';
import { type WorkRow, workList } from './questions.ts';
import { loadSpecs } from './specs.ts';
import { NotSetUp, type Project, forRepo } from './store.ts';
import { isUnsettled, parsePlan, parseQuestions } from './work.ts';

export const APPROVED_DAYS = 30;

export interface Action {
  /** abandoned?: private work whose PR closed unmerged, or with no PR and a branch nowhere; target is the key */
  kind: 'collapse' | 'remove_worktree' | 'delete_branch' | 'keep' | 'note' | 'abandoned?';
  target: string;
  reason: string;
}

type Say = (line: string) => void;
const stdout: Say = (line) => process.stdout.write(line + '\n');

function dirty(cwd: string, ...args: string[]): boolean {
  try {
    return Boolean(git(['status', '--porcelain', ...args], cwd));
  } catch {
    return true; // cannot tell, so do not touch it
  }
}

function names(branch: string, key: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(branch);
}

function isFile(p: string): boolean {
  return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** `<dir>/<name>/plan.md` for each folder, sorted. */
function plans(dir: string): string[] {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir).sort();
  } catch { /* none */ }
  return entries.map((n) => path.join(dir, n, 'plan.md')).filter(isFile);
}

/** The work folder as the config names it, relative to the repo (private: the project folder), e.g. `work`. */
function workRel(p: Project): string {
  return path.relative(p.dataRoot, p.workDir).split(path.sep).join('/');
}

/** The work folder `dir` has changes not yet committed (private: not yet saved in the home). Ignored files
 * count in the repo, where git would lose them; in the home only .DS_Store is ignored. */
function folderDirty(p: Project, dir: string): boolean {
  if (p.kind === 'private') return dirty(homeOf(p), '--', path.relative(homeOf(p), dir).split(path.sep).join('/'));
  return dirty(p.repo, '--ignored', '--', path.relative(p.repo, dir).split(path.sep).join('/'));
}

/** Rewrite the ` · planned → <key>` mark of every requirement whose home is `key` to `to` (private projects,
 * where tidy clears marks), touching nothing else in the file (line endings and a BOM stay); the IDs changed and
 * the spec files written, and how to put them back. On a failure the specs are put back as they were. */
function rewriteMarks(p: Project, key: string, to: string): { ids: string[]; files: string[]; undo: () => void } {
  const ids: string[] = [];
  const before = new Map<string, Buffer>();
  try {
    for (const spec of p.specsDir === null ? [] : loadSpecs(p.specsDir)) {
      const mine = spec.requirements.filter((r) => r.planned && r.home === key);
      if (!mine.length) continue;
      const raw = fs.readFileSync(spec.path);
      // [line, ending, line, ending, ..., line]: line n is at 2(n-1), as specs.ts splitLines counts them
      const parts = raw.toString('utf8').split(/(\r\n|\r|\n)/);
      for (const r of mine) parts[2 * (r.line - 1)] = parts[2 * (r.line - 1)].replace(/\s*·\s*planned\s*→\s*\S+\s*$/, to);
      before.set(spec.path, raw);
      fs.writeFileSync(spec.path, parts.join(''), 'utf8');
      ids.push(...mine.map((r) => r.id));
    }
  } catch (e) {
    for (const [f, raw] of before) fs.writeFileSync(f, raw);
    throw e;
  }
  return { ids, files: [...before.keys()], undo: () => before.forEach((raw, f) => fs.writeFileSync(f, raw)) };
}

/** The reason nothing can be cleaned at all (planTidy's lone `keep .` action); null when tidy can act. */
export function blocked(actions: Action[]): string | null {
  return actions.length === 1 && actions[0].kind === 'keep' && actions[0].target === '.' ? actions[0].reason : null;
}

/** What tidy would do in `p`'s repo. In a repo of a workspace project, only the keys whose `repo:` is that repo
 * are looked at. Without `notes`, the project-wide notes (specs, `asf check`) are left out; a workspace session
 * takes them once from projectNotes. */
export function planTidy(p: Project, { notes = true }: { notes?: boolean } = {}): Action[] {
  const root = p.repo;
  const base = String(get(p.cfg, 'git.base'));
  const work = workRel(p);
  const trees = worktrees(root);
  const tip = git(['rev-parse', '--verify', '-q', 'refs/heads/' + base], root, false);
  if (trees[0].path !== root || !tip || git(['rev-parse', 'HEAD'], root, false) !== tip) {
    return [{ kind: 'keep', target: '.', reason: `run this from the main checkout with ${base} (or a branch at its tip) checked out` }];
  }
  const states = new Map<string, string>();
  const state = (branch: string): string => { // the host is asked once per branch
    if (!states.has(branch)) states.set(branch, branch ? prState(p.cfg, branch, root) : 'none');
    return states.get(branch) as string;
  };
  const merged = (branch: string): boolean => state(branch) === 'merged';
  const locals = localBranches(root);
  let unreachable = false;
  /** Why private work looks abandoned; '' when it does not. A remote that cannot be asked is not "nowhere". */
  const abandoned = (status: string, branch: string): string => {
    if (!branch) return '';
    const st = state(branch);
    if (st === 'closed') return 'PR closed without a merge';
    // a draft's branch may not be created yet
    if (st !== 'none' || status === 'draft' || locals.includes(branch)) return '';
    if (git(['remote', 'get-url', 'origin'], root, false)) {
      const r = spawnSync('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], { cwd: root, encoding: 'utf8' });
      if (r.status === 0) return '';
      if (r.status !== 2) {
        unreachable = true;
        return '';
      }
    }
    return `no PR and branch ${branch} exists nowhere`;
  };

  const out: Action[] = [];
  const held = new Set<string | null>([trees[0].branch]); // branches that stay: checked out in a kept place, or of kept work
  for (const planPath of plans(p.workDir)) {
    const dir = path.dirname(planPath);
    const key = path.basename(dir);
    const plan = parsePlan(planPath);
    if (p.repoName !== null && plan.header.repo?.trim() !== p.repoName) continue; // another repo's work
    if (p.kind === 'private') {
      const gone = abandoned(plan.status, plan.branch);
      if (gone) {
        held.add(plan.branch);
        out.push({ kind: 'abandoned?', target: key, reason: gone });
        continue;
      }
    }
    const unsettled = parseQuestions(path.join(dir, 'questions.md')).filter(isUnsettled).length;
    let why = '';
    if (!['done', 'partial'].includes(plan.status) || !isFile(path.join(dir, 'report.md'))) why = 'not finished';
    else if (!merged(plan.branch)) why = 'PR not merged';
    else if (unsettled) why = `${unsettled} unsettled items`;
    else if (fs.existsSync(path.join(p.workDir, 'done', key + '.md'))) why = `${work}/done/${key}.md already exists`;
    else if (folderDirty(p, dir)) why = p.kind === 'private' ? 'unsaved changes' : 'uncommitted changes';
    if (why) held.add(plan.branch);
    out.push(why ? { kind: 'keep', target: `${work}/${key}`, reason: why }
      : { kind: 'collapse', target: `${work}/${key}`, reason: 'PR merged' });
  }

  for (const wt of trees.slice(1)) {
    let why = '';
    if (!wt.branch) why = 'no branch checked out';
    else if (!merged(wt.branch)) why = 'PR not merged';
    else if (dirty(wt.path)) why = 'uncommitted changes';
    if (why) held.add(wt.branch);
    out.push({ kind: why ? 'keep' : 'remove_worktree', target: wt.path, reason: why || 'PR merged' });
  }

  for (const b of locals) {
    if (b !== base && !held.has(b)) {
      out.push(merged(b) ? { kind: 'delete_branch', target: b, reason: 'PR merged' } : { kind: 'keep', target: b, reason: 'PR not merged' });
    }
  }
  if (unreachable || [...states.values()].includes('unknown')) {
    return [{ kind: 'keep', target: '.', reason: 'the git host could not be reached; nothing was cleaned' }];
  }

  const rows = workList(p);
  if (notes) out.push(...specNotes(p, rows));
  for (const r of rows.filter((w) => p.repoName === null || w.repo === p.repoName)) {
    const stamp = r.branch ? git(['log', '-1', '--format=%ct', `refs/heads/${r.branch}`], root, false) : '';
    const days = /^\d+$/.test(stamp) ? Math.floor((Date.now() / 1000 - parseInt(stamp, 10)) / 86400) : 0;
    if (r.status === 'approved' && days > APPROVED_DAYS) {
      out.push({ kind: 'note', target: r.key, reason: `approved ${days} days ago and not built` });
    }
  }
  if (notes) out.push(...checkNotes(p));
  return out;
}

/** The local branches of every repo of `p` (of its own repo when it has none); a repo that is gone has none. */
function allBranches(p: Project): string[] {
  if (!p.repos.length) return localBranches(p.repo);
  return p.repos.filter((r) => path.isAbsolute(r.path) && fs.existsSync(r.path)).flatMap((r) => localBranches(r.path));
}

/** A note for each requirement planned for work that has not started anywhere. */
function specNotes(p: Project, rows: WorkRow[]): Action[] {
  const out: Action[] = [];
  const known = new Set(rows.map((r) => r.key));
  const branches = allBranches(p);
  for (const spec of p.specsDir === null ? [] : loadSpecs(p.specsDir)) {
    for (const r of spec.requirements) {
      if (r.planned && r.home && !known.has(r.home) && !fs.existsSync(path.join(p.workDir, r.home))
        && !fs.existsSync(path.join(p.workDir, 'done', r.home + '.md')) && !branches.some((b) => names(b, r.home as string))) {
        out.push({ kind: 'note', target: r.id, reason: `no work started for ${r.home}` });
      }
    }
  }
  return out;
}

function checkNotes(p: Project): Action[] {
  return runCheck(p).filter((pr) => !pr.warning).map((pr) => ({ kind: 'note', target: `${pr.path}:${pr.line}`, reason: pr.message }));
}

/** The notes about the whole project that planTidy leaves out without `notes`. */
export function projectNotes(p: Project): Action[] {
  return [...specNotes(p, workList(p)), ...checkNotes(p)];
}

/** One repo's part of a workspace session's tidy: the project from that repo, null when its folder is gone (its
 * actions are then a lone `keep .` saying so). */
export interface RepoTidy {
  name: string;
  repo: Project | null;
  actions: Action[];
}

/** planTidy for each repo of a workspace session, without the project-wide notes (projectNotes has them). */
export function planWorkspace(p: Project): RepoTidy[] {
  return p.repos.map(({ name }) => {
    let repo: Project;
    try {
      repo = forRepo(p, name);
    } catch (e) {
      if (!(e instanceof NotSetUp)) throw e;
      return { name, repo: null, actions: [{ kind: 'keep', target: '.', reason: e.message }] };
    }
    return { name, repo, actions: planTidy(repo, { notes: false }) };
  });
}

class Refusal extends Error {}

/** Collapse the finished work folder `target` into done/<key>.md; private, clear its marks first. Once the
 * folder starts to go, the paths a save must record are added to `touched`, so a failure after that point still
 * gets saved. */
function collapse(p: Project, target: string, touched: string[]): void {
  const folder = path.resolve(p.dataRoot, target);
  const done = path.join(p.workDir, 'done');
  if (path.dirname(folder) !== path.resolve(p.workDir) || !isFile(path.join(folder, 'report.md'))) {
    throw new Refusal('not a finished work folder');
  }
  if (folderDirty(p, folder)) throw new Refusal(p.kind === 'private' ? 'unsaved changes' : 'uncommitted changes');
  const name = path.basename(folder);
  if (fs.existsSync(path.join(done, name + '.md'))) throw new Refusal(`${name}.md already exists`);
  // merged: what it planned is built. Cleared before the folder goes, so a failure here leaves the work as it was
  const marks = p.kind === 'private' ? rewriteMarks(p, name, '') : { files: [], undo: () => {} };
  try {
    fs.mkdirSync(done, { recursive: true });
    fs.renameSync(path.join(folder, 'report.md'), path.join(done, name + '.md'));
  } catch (e) {
    marks.undo();
    throw e;
  }
  touched.push(folder, path.join(done, name + '.md'), ...marks.files);
  fs.rmSync(folder, { recursive: true, force: true });
}

/** Remove abandoned private work `key`, demote its marks to a bare ` · planned` and save; the IDs demoted.
 * The folder is parked outside the project folder until the save lands; if the save fails, the folder and
 * the specs are put back as they were and it refuses, so nothing is lost or left half-done. */
function abandon(p: Project, key: string): string[] {
  const folder = path.join(p.workDir, key);
  if (p.kind !== 'private' || path.dirname(folder) !== path.resolve(p.workDir) || !fs.existsSync(folder)) {
    throw new Refusal('not a private work folder');
  }
  if (folderDirty(p, folder)) throw new Refusal('unsaved changes; save or discard them first');
  const specs = p.specsDir === null ? [] : loadSpecs(p.specsDir).map((sp) => sp.path);
  const before = new Map(specs.map((f) => [f, fs.readFileSync(f)]));
  let saving = [folder];
  const parked = path.join(homeOf(p), `.abandoning-${p.id}-${key}`);
  fs.rmSync(parked, { recursive: true, force: true });
  fs.renameSync(folder, parked);
  try {
    const demoted = rewriteMarks(p, key, ' · planned');
    saving = [folder, ...demoted.files];
    save(p, `Tidy: abandon ${key}`, saving);
    fs.rmSync(parked, { recursive: true, force: true });
    return demoted.ids;
  } catch (e) {
    unstage(p, saving);
    for (const [f, text] of before) fs.writeFileSync(f, text);
    fs.renameSync(parked, folder);
    throw new Refusal(`could not save: ${e instanceof GitError ? e.stderr.trim().split('\n')[0] : (e as Error).message}`);
  }
}

/** Perform collapse, abandoned?, remove_worktree and delete_branch actions. Committed: file changes are left
 * uncommitted. Private: collapses are saved in the home as one "Tidy merged work", each abandon as its own save.
 * With `only`, just the actions whose target is listed; a listed target with no action is refused, and
 * abandoned? work is acted on only when listed. A refusal (git's or ours) is printed and the rest carries on. */
export function applyTidy(p: Project, actions: Action[], only?: string[], say: Say = stdout): void {
  const root = p.repo;
  const base = String(get(p.cfg, 'git.base'));
  const order: Record<string, number> = { collapse: 0, 'abandoned?': 1, remove_worktree: 2, delete_branch: 3 };
  const todo = actions.filter((a) => a.kind in order && (only === undefined ? a.kind !== 'abandoned?'
    : only.includes(a.target)));
  const targets = new Set(todo.map((a) => a.target));
  for (const gone of (only ?? []).filter((t) => !targets.has(t))) say(`refused ${gone} — no longer listed`);
  let collapsed: string[] = []; // the paths collapses touched, not saved yet
  const saveCollapses = () => {
    if (!collapsed.length || p.kind !== 'private') return;
    const paths = collapsed;
    collapsed = [];
    try {
      save(p, 'Tidy merged work', paths);
    } catch (e) {
      say(`refused save — ${e instanceof GitError ? e.stderr.trim() : (e as Error).message}`);
    }
  };
  for (const a of [...todo].sort((x, y) => order[x.kind] - order[y.kind])) {
    if (a.kind !== 'collapse') saveCollapses();
    try {
      if (a.kind === 'collapse') {
        collapse(p, a.target, collapsed);
      } else if (a.kind === 'abandoned?') {
        const demoted = abandon(p, a.target);
        say(`done abandon ${a.target}`);
        for (const id of demoted) {
          say(`note ${id} — demoted to planned; if ${a.target} reworded it, its old text is in the home's git history`);
        }
        continue;
      } else if (a.kind === 'remove_worktree') {
        if (!worktrees(root).slice(1).some((t) => t.path === a.target)) throw new Refusal('not a linked worktree');
        git(['worktree', 'remove', a.target], root);
      } else {
        if (a.target === base) throw new Refusal('is the base branch');
        // -D only when the host says this exact tip was merged (a squash merge hides that from git)
        const tip = git(['rev-parse', '--verify', '-q', 'refs/heads/' + a.target], root, false);
        const squashed = prState(p.cfg, a.target, root) === 'merged' && mergedHeads(p.cfg, a.target, root).includes(tip);
        git(['branch', squashed && tip ? '-D' : '-d', a.target], root);
      }
      say(`done ${a.kind} ${a.target}`);
    } catch (e) {
      const kind = a.kind === 'abandoned?' ? 'abandon' : a.kind;
      if (e instanceof GitError) say(`refused ${kind} ${a.target} — ${e.stderr.trim()}`);
      else if (e instanceof Refusal || (e as NodeJS.ErrnoException).code) say(`refused ${kind} ${a.target} — ${(e as Error).message}`);
      else throw e;
    }
  }
  saveCollapses();
}
