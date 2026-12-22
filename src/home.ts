/** The home of private projects: $ASF_HOME, its own git repo, one folder per project under projects/. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { findCommitted, parseConfigText, REPO_NAME, TEAM_FILE } from './config.ts';
import { NotSetUp } from './errors.ts';
import { git, resolvePath, worktrees } from './git.ts';
import { referencesDir } from './kit.ts';
import type { Project } from './store.ts';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A project id: a single folder name under projects/, never `..` or a path. */
export function isProjectId(id: string): boolean {
  return ID_RE.test(id);
}

/** $ASF_HOME, default ~/.asf, with symlinks resolved once it exists (paths in it are compared with real
 * paths). A relative value is refused: each checkout would get its own home. */
export function asfHome(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.ASF_HOME || path.join(os.homedir(), '.asf');
  if (!path.isAbsolute(value)) throw new NotSetUp(`ASF_HOME must be an absolute path (got ${value})`);
  try {
    return fs.realpathSync(value);
  } catch {
    return path.normalize(value); // not made yet
  }
}

export function projectDir(home: string, id: string): string {
  return path.join(home, 'projects', id);
}

/** Every project in `home` with a `workspace:`, as its id and real workspace path, by id. Project configs that
 * cannot be read or parsed are skipped. */
export function workspaceClaims(home: string): Array<{ id: string; workspace: string }> {
  let ids: string[];
  try {
    ids = fs.readdirSync(path.join(home, 'projects')).sort();
  } catch {
    return [];
  }
  const claims: Array<{ id: string; workspace: string }> = [];
  for (const id of ids.filter(isProjectId)) {
    let workspace: unknown;
    try {
      const text = fs.readFileSync(path.join(projectDir(home, id), 'config.yaml'), 'utf8');
      workspace = parseConfigText('config.yaml', text).workspace;
    } catch {
      continue;
    }
    if (typeof workspace === 'string' && path.isAbsolute(workspace)) claims.push({ id, workspace: resolvePath(workspace) });
  }
  return claims;
}

/** The project in `home` whose `workspace:` is `dir` (a real path) or a folder above it, the longest such
 * workspace when several are; null for none. Project configs that cannot be read or parsed are skipped. */
export function claimedBy(home: string, dir: string): { id: string; workspace: string } | null {
  let best: { id: string; workspace: string } | null = null;
  for (const claim of workspaceClaims(home)) {
    const rel = path.relative(claim.workspace, dir);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
    if (best === null || claim.workspace.length > best.workspace.length) best = claim;
  }
  return best;
}

/** The git top of the checkout around `dir`; NotSetUp outside a repo. */
function gitTop(dir: string): string {
  const top = git(['rev-parse', '--show-toplevel'], dir, false);
  if (!top) throw new NotSetUp('not in a git repo; link a project from inside one');
  return fs.realpathSync(top);
}

/** The home, made on first use: a git repo that ignores .DS_Store. */
function ensureHome(home: string): void {
  if (fs.existsSync(path.join(home, '.git'))) return;
  fs.mkdirSync(home, { recursive: true });
  git(['init', '-q'], home);
  fs.writeFileSync(path.join(home, '.gitignore'), '.DS_Store\n', 'utf8');
  git(['add', '--', '.gitignore'], home);
  git(['commit', '-q', '--no-verify', '-m', 'Start the home', '--', '.gitignore'], home);
}

/** The home of the private project `p`: the folder above projects/. */
export function homeOf(p: Project): string {
  return path.dirname(path.dirname(p.dataRoot));
}

/** `paths` (absolute, in `home`) as git pathspecs relative to the home. */
function homeRel(home: string, paths: string[]): string[] {
  return paths.map((f) => path.relative(home, f).split(path.sep).join('/'));
}

/** Commit what changed at `paths` (absolute, in `home`), and nothing else; the line to print. */
function saveDir(home: string, paths: string[], message: string): string {
  const rel = homeRel(home, paths);
  git(['add', '-A', '--', ...rel], home);
  if (!git(['diff', '--cached', '--name-only', '--', ...rel], home)) return 'nothing to save';
  git(['commit', '-q', '--no-verify', '-m', message, '--', ...rel], home);
  return `saved ${git(['rev-parse', '--short', 'HEAD'], home)}`;
}

/** Unstage `paths` (absolute, in the home of `p`) after a save that failed. */
export function unstage(p: Project, paths: string[]): void {
  git(['reset', '-q', '--', ...homeRel(homeOf(p), paths)], homeOf(p), false);
}

/** The name of the repo around `top`: its main checkout's folder (a bare repo's, less `.git`). A submodule or
 * a `--separate-git-dir` repo keeps its git dir elsewhere, so the main checkout is `top` itself there. */
function repoName(top: string): string {
  const gitDir = git(['rev-parse', '--absolute-git-dir'], top);
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], top);
  if (gitDir === common) return path.basename(top);
  return path.basename(worktrees(top)[0].path).replace(/\.git$/, '');
}

/** Set each `[path, value]` in the YAML file `file`, keeping its comments. */
function editConfig(file: string, edits: Array<[path: string[], value: unknown]>): void {
  const doc = parseDocument(fs.readFileSync(file, 'utf8'));
  for (const [keys, value] of edits) doc.setIn(keys, value);
  fs.writeFileSync(file, String(doc), 'utf8');
}

/** Make project `id` in `home` from the config template with `edits` applied and save it. `during` runs after
 * the files are written and before the save; when anything fails, `undo` runs and nothing is left behind, or
 * the next try would take <id>-2. */
function createProject(home: string, id: string, specs: boolean, edits: Array<[string[], unknown]>,
  during: () => void = () => {}, undo: () => void = () => {}): void {
  ensureHome(home);
  const dir = projectDir(home, id);
  let template = fs.readFileSync(path.join(referencesDir(), 'config-template.yaml'), 'utf8');
  if (!specs) template = template.replace(/^(specs:\n {2}enabled: )true/m, '$1false');
  try {
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
    if (specs) fs.mkdirSync(path.join(dir, 'specs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.yaml'), template, 'utf8');
    if (edits.length) editConfig(path.join(dir, 'config.yaml'), edits);
    during();
    saveDir(home, [dir], `Add project ${id}`);
  } catch (e) {
    undo();
    git(['reset', '-q', '--', ...homeRel(home, [dir])], home, false);
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/** The id for a new project: `id`, or `base` (with `-2`, `-3` on a clash); NotSetUp when it is not a valid id
 * or `id` is taken. */
function newId(home: string, id: string | null, base: string): string {
  if (id !== null) {
    if (!ID_RE.test(id)) {
      throw new NotSetUp(`${id} is not a project id: use up to 64 letters, digits, '.', '_' or '-', `
        + 'starting with a letter or digit');
    }
    if (fs.existsSync(projectDir(home, id))) {
      throw new NotSetUp(`project ${id} already exists in ${path.join(home, 'projects')}; run asf link ${id}`);
    }
    return id;
  }
  if (!ID_RE.test(base)) {
    throw new NotSetUp(`the folder name ${base} is not a project id; run asf link <id> --new`);
  }
  let made = base;
  for (let n = 2; fs.existsSync(projectDir(home, made)); n++) made = `${base}-${n}`;
  return made;
}

/** Link the repo around `cwd` to project `id` in the home, creating the project with `create`; the id. */
export function link(cwd: string, id: string | null, opts: { create: boolean; specs: boolean },
  env: NodeJS.ProcessEnv = process.env): string {
  const top = gitTop(cwd);
  const committed = findCommitted(fs.realpathSync(cwd), top);
  if (committed !== null) {
    const file = path.join(committed, TEAM_FILE);
    const shown = path.relative(top, file).startsWith('..') ? file : path.relative(top, file);
    throw new NotSetUp(`this repo has a committed config (${shown}); a project lives in one place`);
  }
  const home = asfHome(env);
  if (!opts.create) {
    if (id === null) throw new NotSetUp('link needs a project id, or --new');
    if (!ID_RE.test(id)) {
      throw new NotSetUp(`${id} is not a project id: use up to 64 letters, digits, '.', '_' or '-', `
        + 'starting with a letter or digit');
    }
    if (!fs.existsSync(projectDir(home, id))) {
      throw new NotSetUp(`no project ${id} in ${path.join(home, 'projects')}; run asf link ${id} --new`);
    }
  } else {
    id = newId(home, id, repoName(top));
    createProject(home, id, opts.specs, []);
  }
  git(['config', '--local', 'asf.project', id], top);
  return id;
}

/** The repo name for a folder: lower-cased, runs of characters outside [a-z0-9-] turned into `-`, cut to 32
 * characters; `-2`, `-3` on a clash with `taken`. */
function nameForFolder(folder: string, taken: string[]): string {
  const base = folder.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 32);
  if (!REPO_NAME.test(base)) throw new NotSetUp(`the folder name ${folder} does not give a repo name; rename it`);
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base.slice(0, 32 - String(n).length - 1)}-${n}`;
  return name;
}

/** What ties the repo at `top` to a project already: its committed config or its asf.project; null for none. */
function claimOf(top: string): string | null {
  const committed = findCommitted(top, top);
  if (committed !== null) return `committed config ${TEAM_FILE}`;
  const id = git(['config', '--local', '--get', 'asf.project'], top, false);
  return id ? `asf.project is ${id}` : null;
}

/** Link the repos in the folders directly below `cwd` (which is not in a repo) as one workspace project in the
 * home, creating it; the id and the repos linked. */
export function linkWorkspace(cwd: string, id: string | null, opts: { specs: boolean },
  env: NodeJS.ProcessEnv = process.env): { id: string; repos: Array<{ name: string; folder: string }> } {
  const ws = fs.realpathSync(cwd);
  if (git(['rev-parse', '--show-toplevel'], ws, false)) {
    throw new NotSetUp('a workspace folder holds the repos and is not one; run this in the folder above them');
  }
  const repos: Array<{ name: string; folder: string }> = [];
  for (const entry of fs.readdirSync(ws, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const dir = path.join(ws, entry.name);
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const gitDir = git(['rev-parse', '--absolute-git-dir'], dir, false);
    const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], dir, false);
    if (!gitDir || gitDir !== common) continue; // not a repo, or a worktree of one
    repos.push({ name: nameForFolder(entry.name, repos.map((r) => r.name)), folder: entry.name });
  }
  if (!repos.length) throw new NotSetUp(`no git repos in the folders directly below ${cwd}`);
  for (const r of repos) {
    const what = claimOf(path.join(ws, r.folder));
    if (what !== null) throw new NotSetUp(`${r.folder} already belongs to a project (${what}); a repo lives in one project`);
  }
  const home = asfHome(env);
  const made = newId(home, id, path.basename(ws));
  const set: string[] = [];
  createProject(home, made, opts.specs, [
    [['workspace'], ws],
    ...repos.map((r): [string[], unknown] => [['repos', r.name, 'path'], r.folder]),
  ], () => {
    for (const r of repos) {
      const top = path.join(ws, r.folder);
      set.push(top);
      git(['config', '--local', 'asf.project', made], top);
      git(['config', '--local', 'asf.repo', r.name], top);
    }
  }, () => {
    for (const top of set) {
      git(['config', '--local', '--unset', 'asf.project'], top, false);
      git(['config', '--local', '--unset', 'asf.repo'], top, false);
    }
  });
  return { id: made, repos };
}

/** Link the repo around `cwd` as repo `name` of the workspace project `id`; a repo that moved is linked again
 * the same way, its path replaced. The repo's folder name. */
export function linkRepo(cwd: string, id: string, name: string, env: NodeJS.ProcessEnv = process.env): string {
  const top = gitTop(cwd);
  const main = resolvePath(worktrees(top)[0].path);
  const what = claimOf(main);
  if (what !== null && what !== `asf.project is ${id}`) {
    throw new NotSetUp(`${path.basename(main)} already belongs to a project (${what}); a repo lives in one project`);
  }
  if (!REPO_NAME.test(name)) {
    throw new NotSetUp(`${name} is not a repo name: use up to 32 lower-case letters, digits or '-', `
      + 'starting with a letter or digit');
  }
  const home = asfHome(env);
  if (!ID_RE.test(id) || !fs.existsSync(projectDir(home, id))) {
    throw new NotSetUp(`no project ${id} in ${path.join(home, 'projects')}`);
  }
  const file = path.join(projectDir(home, id), 'config.yaml');
  const before = fs.readFileSync(file, 'utf8');
  const workspace = parseConfigText('config.yaml', before).workspace;
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) {
    throw new NotSetUp(`project ${id} has no workspace; run asf link --new --workspace in the folder above its repos`);
  }
  const rel = path.relative(resolvePath(workspace), main);
  const inside = rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  try {
    editConfig(file, [[['repos', name, 'path'], inside ? rel : main]]);
    saveDir(home, [file], `Link repo ${name}`);
  } catch (e) {
    fs.writeFileSync(file, before, 'utf8');
    git(['reset', '-q', '--', ...homeRel(home, [file])], home, false);
    throw e;
  }
  git(['config', '--local', 'asf.project', id], top);
  git(['config', '--local', 'asf.repo', name], top);
  return path.basename(main);
}

/** Commit the project's folder in the home's git repo, or just `paths` in it, and nothing else there; the line
 * to print. */
export function save(p: Project, message: string, paths: string[] = [p.dataRoot]): string {
  if (p.kind !== 'private') throw new NotSetUp('save is for private projects; commit in the repo');
  return saveDir(homeOf(p), paths, message);
}
