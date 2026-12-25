/** Review routing: which reviewers to start, with which brief, model and effort, from the base config. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Config, ConfigError, DEFAULTS, DEFAULT_EFFORT, MODELS, MissingKey, RISKS, get } from './config.ts';
import { GateRefused } from './errors.ts';
import { git } from './git.ts';
import { referencesDir } from './kit.ts';
import { type Project, baseConfig } from './store.ts';
import { isUnsettled, parseQuestions } from './work.ts';

export const PREVIEW_PORT = 4317;

/** Routing could not be worked out; the message is the one-line reason. */
export class RouteError extends Error {}

/** The base config and the ref it came from; null when the base branch is checked out (the working tree). */
export function base(p: Project): { cfg: Config; ref: string | null } {
  if (p.kind === 'private') return { cfg: p.cfg, ref: null }; // one config, in the home
  try {
    const current = git(['branch', '--show-current'], p.repo, false);
    if (current && current === get(p.cfg, 'git.base')) return { cfg: p.cfg, ref: null };
  } catch (e) {
    if (e instanceof ConfigError || e instanceof MissingKey) throw new RouteError(`cannot read the base config: ${e.message}`);
    throw e;
  }
  try {
    const { cfg, ref } = baseConfig(p);
    return { cfg, ref };
  } catch (e) {
    if (e instanceof GateRefused) throw new RouteError(e.message);
    throw e;
  }
}

/** Copy the brief at `brief` (from `ref`, or the working tree) into `folder`; its new path. */
function projectBrief(p: Project, ref: string | null, name: string, brief: string, folder: string): string {
  const rel = path.normalize(brief);
  let inside = !path.isAbsolute(brief) && rel !== '..' && !rel.startsWith('..' + path.sep);
  const root = p.dataRoot; // committed: the repo; private: the project folder in the home
  if (inside && ref === null) {
    const target = path.resolve(root, rel);
    inside = target.startsWith(fs.realpathSync(root) + path.sep);
  }
  if (!inside) {
    throw new RouteError(`brief for ${name} must be a path inside the ${p.kind === 'private' ? 'project folder' : 'repo'}: `
      + brief);
  }
  let text: string | null = null;
  if (ref === null) {
    const source = path.join(root, rel);
    if (fs.statSync(source, { throwIfNoEntry: false })?.isFile()) text = fs.readFileSync(source, 'utf8');
  } else {
    const r = spawnSync('git', ['show', `${ref}:${rel.split(path.sep).join('/')}`], { cwd: p.repo, encoding: 'utf8' });
    if (r.status === 0) text = r.stdout;
  }
  if (text === null) throw new RouteError(`brief for ${name} not found: ${brief}`);
  // in their own folder, so no surface name can land on testing-rules.md; encoded, so none can leave it
  const out = path.join(folder, 'briefs', `${encodeURIComponent(name)}.md`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text, 'utf8');
  return out;
}

function builtinBrief(name: string): string {
  const file = path.join(referencesDir(), `reviewer-${name}.md`);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new RouteError(`brief for ${name} not found: ${file}`);
  return file;
}

type Entry = Record<string, unknown>;
const isMap = (v: unknown): v is Entry => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The tree under review: the checkout route runs in when it belongs to the project's repo (a private project's
 * `repo` is the main checkout, also when the review runs in a worktree), else the project's repo. */
export function reviewTree(p: Project, cwd: string): string {
  const read = (dir: string, what: string) => {
    const r = spawnSync('git', ['rev-parse', '--path-format=absolute', what], { cwd: dir, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const top = read(cwd, '--show-toplevel');
  return top && read(cwd, '--git-common-dir') === read(p.repo, '--git-common-dir') ? top : p.repo;
}

/** Whether `commit` is still part of `tree`'s history: false after a rebase, or for a commit git does not know. */
export function inHistory(tree: string, commit: string): boolean {
  return spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: tree }).status === 0;
}

/** Files nobody reviews by reading them. */
const LOCKFILES = ['**/package-lock.json', '**/pnpm-lock.yaml', '**/*.lock'];
/** Surfaces that run however small the diff is. */
const ALWAYS = ['security', 'data'];

/** The changes in `tree` since `since`, written once to a file in `folder` for every reviewer to read, with the
 * number of changed lines and the untracked files (listed, not written). Lockfiles and work files are left out. */
function writeChanges(p: Project, tree: string, since: string, folder: string) {
  const work = p.kind === 'committed' ? path.relative(p.repo, p.workDir).split(path.sep).join('/') : '';
  const paths = ['--', ':(top)', ...LOCKFILES.map((f) => `:(top,exclude,glob)${f}`),
    ...(work && !work.startsWith('..') ? [`:(top,exclude)${work}`] : [])];
  const run = (args: string[]) => {
    const r = spawnSync('git', args, { cwd: tree, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new RouteError(`cannot read the changes since ${since}: ${r.stderr.trim().split('\n')[0]}`);
    return r.stdout;
  };
  const commit = run(['rev-parse', '--verify', '--end-of-options', `${since}^{commit}`]).trim();
  const diff = path.join(folder, 'change.diff');
  run(['diff', '--no-color', '--no-ext-diff', '--stat=120', '--patch', `--output=${diff}`, commit, ...paths]);
  let lines = run(['diff', '--numstat', commit, ...paths]).split('\n')
    .reduce((sum, row) => sum + (Number(row.split('\t')[0]) || 0) + (Number(row.split('\t')[1]) || 0), 0);
  const untracked = run(['ls-files', '-z', '--others', '--exclude-standard', ...paths]).split('\0').filter(Boolean);
  for (const file of untracked) {
    try {
      lines += fs.readFileSync(path.join(tree, file), 'utf8').split('\n').length - 1;
    } catch { /* gone, or not a file */ }
  }
  return { diff, lines, untracked };
}

/** The items of the key's questions.md the owner settled, as written there, in a file for the reviewers; null when
 * there is none. An item still open is the builder's own choice, and stays out. */
function settledItems(questions: string, folder: string): string | null {
  const file = path.join(questions, 'questions.md');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = text.split(/\r?\n/);
  const items = parseQuestions(file, text);
  const settled = items.flatMap((q, i) => (isUnsettled(q) ? []
    : [lines.slice(q.line - 1, (items[i + 1]?.line ?? lines.length + 1) - 1).join('\n').trimEnd()]));
  if (!settled.length) return null;
  const out = path.join(folder, 'settled.md');
  fs.writeFileSync(out, `${settled.join('\n\n')}\n`, 'utf8');
  return out;
}

/** The reviewers for `risk` and `surfaces` under `cfg`, the base config read at `ref` (null: working tree). */
export function reviewers(p: Project, cfg: Config, ref: string | null, risk: string, surfaces: string[],
  { earlier = null, since = null, tree = p.repo, work = null }: { earlier?: string[] | null; since?: string | null; tree?: string;
    /** the key's work folder */ work?: string | null } = {}) {
  if (!RISKS.includes(risk)) throw new RouteError(`unknown risk ${risk}; use ${RISKS.join(' | ')}`);
  const review = isMap(cfg.review) ? cfg.review : {};
  const routing = isMap(review.routing) ? review.routing : {};
  const routed = isMap(routing[risk]) ? routing[risk] as Entry : {};
  const defaults = ((DEFAULTS.review as Entry).routing as Record<string, Entry>)[risk];
  const model = String(routed.model || defaults.model);
  const effort = String(routed.effort || DEFAULT_EFFORT);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'asf-review-'));
  const rules = path.join(folder, 'testing-rules.md');
  let text: unknown = '';
  try {
    text = get(cfg, 'testing.rules');
  } catch { /* none */ }
  fs.writeFileSync(rules, String(text || ''), 'utf8');
  const changes = since === null ? { diff: null, lines: null, untracked: [] } : writeChanges(p, tree, since, folder);

  const shared = {
    risk, rules, ...changes,
    project_rules: review.rules ? projectBrief(p, ref, 'review.rules', String(review.rules), folder) : null,
    settled: work === null ? null : settledItems(work, folder),
    // who looks again at a finding the session wants to drop
    check: { brief: builtinBrief('check'), model, effort },
  };

  if (earlier !== null) {
    // a later round: one reviewer checks the last round's findings, on a model no weaker than any that raised them
    const best = [model, ...earlier].reduce((a, b) => (MODELS.indexOf(b) > MODELS.indexOf(a) ? b : a));
    return { ...shared, reviewers: [{ name: 'follow-up', brief: builtinBrief('follow-up'), model: best, effort }],
      skipped: [], small: [] };
  }

  // one base reviewer: fresh-eyes below high risk, adversarial at high (on real work it found more that no other did)
  const base = risk === 'high' ? ['adversarial'] : ['fresh-eyes'];
  const out: Entry[] = base.map((name) => ({ name, brief: builtinBrief(name), model, effort }));
  const known = isMap(review.surfaces) ? review.surfaces : {};
  const skipped: string[] = [];
  // a small diff below high risk needs no reviewer of its looks or of a project's own surface
  const limit = Number(review.small_diff_lines) || 0;
  const tiny = risk !== 'high' && changes.lines !== null && changes.lines > 0 && changes.lines <= limit;
  const small: string[] = [];
  for (const name of [...new Set(surfaces)]) { // once each, first occurrence order
    const entry = known[name];
    if (!isMap(entry)) {
      skipped.push(name);
      continue;
    }
    if (tiny && !ALWAYS.includes(name)) {
      small.push(name);
      continue;
    }
    const brief = entry.brief;
    const one: Entry = {
      name,
      brief: brief ? projectBrief(p, ref, name, String(brief), folder) : builtinBrief(name),
      model: entry.model || model,
      effort: entry.effort || DEFAULT_EFFORT,
    };
    if (entry.preview) {
      one.preview = String(entry.preview);
      one.port = PREVIEW_PORT;
    }
    out.push(one);
  }
  return { ...shared, reviewers: out, skipped, small };
}
