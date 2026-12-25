/** The project and its store: where the config, the specs and the work live, and what differs by store. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type Config, ConfigError, LOCAL_FILE, MissingKey, TEAM_FILE, findCommitted, get, loadLayers, repoConfig, repoNames,
  setting } from './config.ts';
import { GateRefused, NotSetUp } from './errors.ts';
import { GitError, Objects, git, isAncestor, localBranches, resolvePath, why, worktrees } from './git.ts';
import { asfHome, claimedBy, homeOf, isProjectId, projectDir, save, unstage } from './home.ts';
import { parsePlan } from './work.ts';

export { NotSetUp };

export type StoreKind = 'committed' | 'private';

/** One repo of a workspace project. */
export interface RepoEntry {
  name: string;
  /** the repo's main checkout, absolute; its real path when it exists */
  path: string;
}

export interface Project {
  kind: StoreKind;
  /** committed: the folder holding the config; private: the git top of the current checkout; in a workspace
   * session, the workspace folder */
  repo: string;
  /** committed: repo; private: <home>/projects/<id> */
  dataRoot: string;
  id: string | null;
  configPath: string;
  /** committed: working tree + local file; private: config.yaml; in a repo of a workspace project, that repo's
   * effective config; in a workspace session, projectCfg */
  cfg: Config;
  workDir: string;
  /** null when specs.enabled is false */
  specsDir: string | null;
  /** problems `asf check` reports about the set-up itself, each against an absolute file */
  conflicts: Array<{ file: string; message: string }>;
  /** the workspace folder of a project with repos, real when it exists; null otherwise */
  workspace: string | null;
  /** empty for a single-repo project */
  repos: RepoEntry[];
  /** the current repo; null in a workspace session or a single-repo project */
  repoName: string | null;
  /** the project's own sections, with workspace and repos; the same object as cfg for a single-repo project */
  projectCfg: Config;
}

function isFile(p: string): boolean {
  return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** Where the local overrides file may be: in the folder, then in the main checkout (a linked worktree shares it). */
export function localFiles(dir: string): string[] {
  const here = path.join(dir, LOCAL_FILE);
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) return [here];
  return [...new Set([here, path.join(path.dirname(path.resolve(dir, r.stdout.trim())), LOCAL_FILE)])];
}

/** The local overrides file that applies in `dir`; null when there is none. */
export function localFile(dir: string): string | null {
  return localFiles(dir).find(isFile) ?? null;
}

function specsOn(cfg: Config): boolean {
  try {
    return get(cfg, 'specs.enabled') !== false;
  } catch {
    return true;
  }
}

function specsDir(cfg: Config, dir: string): string | null {
  return specsOn(cfg) ? path.join(dir, setting(cfg, 'paths.specs', 'specs')) : null;
}

/** What a private project's folder in the home holds: its config, and its workspace and repos when it has any.
 * Repo paths resolve against the workspace when relative. */
function privateData(id: string, env: NodeJS.ProcessEnv) {
  const home = asfHome(env);
  const dataRoot = projectDir(home, id);
  if (!fs.statSync(dataRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new NotSetUp(`asf.project is ${id} but ${dataRoot} does not exist; set ASF_HOME, `
      + `or run asf link ${id} --new`);
  }
  const configPath = path.join(dataRoot, 'config.yaml');
  if (!isFile(configPath)) throw new NotSetUp(`${configPath} does not exist; the project ${id} has no config`);
  const projectCfg = loadLayers(fs.readFileSync(configPath, 'utf8'), 'config.yaml', null);
  const names = repoNames(projectCfg);
  const ws = projectCfg.workspace;
  const workspace = names.length && typeof ws === 'string' && path.isAbsolute(ws) ? resolvePath(ws) : null;
  const repos: RepoEntry[] = names.map((name) => {
    const raw = (projectCfg.repos as Record<string, { path?: unknown }>)[name]?.path;
    const written = typeof raw === 'string' ? raw : '';
    // a relative path with no workspace to resolve against stays relative, which forRepo reports as missing
    const full = workspace === null || path.isAbsolute(written) ? written : path.join(workspace, written);
    return { name, path: path.isAbsolute(full) && fs.existsSync(full) ? fs.realpathSync(full) : full };
  });
  return { dataRoot, configPath, projectCfg, workspace, repos, workDir: path.join(dataRoot, 'work'),
    specsDir: specsOn(projectCfg) ? path.join(dataRoot, 'specs') : null };
}

/** The private project `id`, from the checkout around `start`: its folder in the home holds the config, the
 * specs and the work, in a fixed layout. In a project with repos, the checkout's `asf.repo` must name one. */
function privateProject(start: string, id: string, env: NodeJS.ProcessEnv): Project {
  const data = privateData(id, env);
  let repoName: string | null = null;
  let cfg = data.projectCfg;
  if (data.repos.length) {
    const name = git(['config', '--local', '--get', 'asf.repo'], start, false);
    if (!name) {
      throw new NotSetUp(`this repo is linked to project ${id}, which has several repos, but not as one of them; `
        + `run asf link ${id} --repo <name>`);
    }
    if (!data.repos.some((r) => r.name === name)) {
      throw new NotSetUp(`${notARepo(name, id, data.repos)}; run asf link ${id} --repo <name>`);
    }
    repoName = name;
    cfg = repoConfig(data.projectCfg, name);
  }
  const repo = fs.realpathSync(git(['rev-parse', '--show-toplevel'], start));
  const conflicts: Project['conflicts'] = [];
  const committed = findCommitted(start, repo); // a config above the repo belongs to another repo
  if (committed !== null) {
    conflicts.push({ file: path.join(committed, TEAM_FILE), message: `asf.project is ${id} in git `
      + `config, and ${TEAM_FILE} is a committed config; keep one (git config --unset asf.project, `
      + 'or remove the file)' });
  }
  return { kind: 'private', repo, id, cfg, conflicts, repoName, ...data };
}

function notARepo(name: string, id: string | null, repos: RepoEntry[]): string {
  return `${name} is not a repo of project ${id} (${repos.map((r) => r.name).join(', ')})`;
}

/** The workspace session of the project claiming `start` (a folder outside every git repo); null when no
 * project with repos claims it. */
function workspaceSession(start: string, env: NodeJS.ProcessEnv): Project | null {
  let home: string;
  try {
    home = asfHome(env);
  } catch {
    return null; // a bad ASF_HOME is reported where a repo names a project
  }
  const claim = claimedBy(home, start);
  if (claim === null) return null;
  const data = privateData(claim.id, env);
  if (!data.repos.length) return null; // without repos it is a single-repo project, found only from its repo
  return { kind: 'private', repo: data.workspace ?? claim.workspace, id: claim.id, cfg: data.projectCfg,
    conflicts: [], repoName: null, ...data };
}

/** The project around `cwd`: private when the local git config names one, else committed. Throws NotSetUp
 * when there is none, ConfigError on a bad config. */
export function findProject(cwd: string, env: NodeJS.ProcessEnv = process.env): Project {
  const start = fs.realpathSync(cwd);
  const id = git(['config', '--local', '--get', 'asf.project'], start, false);
  if (id && !isProjectId(id)) {
    throw new NotSetUp(`asf.project is ${id}, which is not a project id; run asf link <id> to fix it`);
  }
  if (id) return privateProject(start, id, env);
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: start, encoding: 'utf8' });
  if (top.status !== 0) {
    const session = workspaceSession(start, env);
    if (session !== null) return session;
  }
  const found = findCommitted(start);
  if (found === null) {
    throw new NotSetUp('no project here: no asf.project in git config and no asf.config.yaml here or '
      + 'in a parent folder; run the asf:setup skill');
  }
  // git paths (`git show <ref>:<name>`, worktree folders) are relative to the git top, so the config must be there
  const topDir = top.status === 0 ? fs.realpathSync(top.stdout.trim()) : found;
  if (topDir !== found) {
    throw new NotSetUp(`${path.join(found, TEAM_FILE)} is not at the root of this git repo (${topDir}); `
      + 'asf reads its config from the repo root, so move it there');
  }
  const configPath = path.join(found, TEAM_FILE);
  const conflicts: Project['conflicts'] = [];
  const cfg = loadLayers(fs.readFileSync(configPath, 'utf8'), TEAM_FILE, localFile(found));
  return {
    kind: 'committed', repo: found, dataRoot: found, id: null, configPath, cfg,
    workDir: path.join(found, setting(cfg, 'paths.work', 'work')), specsDir: specsDir(cfg, found), conflicts,
    workspace: null, repos: [], repoName: null, projectCfg: cfg,
  };
}

/** A session in the workspace folder of a project with repos: no current repo. */
export function isWorkspaceSession(p: Project): boolean {
  return p.repos.length > 0 && p.repoName === null;
}

/** `p` as seen from its repo `name`: that repo's main checkout and effective config. NotSetUp when `name` is
 * not one of its repos, or its folder is gone. */
export function forRepo(p: Project, name: string): Project {
  const entry = p.repos.find((r) => r.name === name);
  if (entry === undefined) throw new NotSetUp(notARepo(name, p.id, p.repos));
  if (!path.isAbsolute(entry.path) || !fs.existsSync(entry.path)) {
    throw new NotSetUp(`repo ${name} of project ${p.id} is at ${entry.path}, which does not exist; `
      + `run asf link ${p.id} --repo ${name} in its new place`);
  }
  return { ...p, repo: entry.path, cfg: repoConfig(p.projectCfg, name), repoName: name };
}

/** The `repo:` line of `key`'s plan in the home; null when there is none. NotSetUp when `key` has no plan. */
export function keyRepo(p: Project, key: string): string | null {
  const file = path.join(workFolder(p, key), 'plan.md');
  if (!isFile(file)) throw new NotSetUp(`no plan for ${key}`);
  return parsePlan(file).header.repo || null;
}

/** The project to act on `key` with: `p` itself for a single-repo project or when `p` is already in the key's
 * repo (so a linked worktree stays the checkout), else `p` from the key's repo. */
export function projectForKey(p: Project, key: string): Project {
  if (!p.repos.length) return p;
  const name = keyRepo(p, key);
  if (name === null) {
    throw new NotSetUp(`${key} has no repo: line in its plan; project ${p.id} has several repos `
      + `(${p.repos.map((r) => r.name).join(', ')})`);
  }
  return name === p.repoName ? p : forRepo(p, name);
}

/** The work folder of `key`, absolute. */
export function workFolder(p: Project, key: string): string {
  return path.join(p.workDir, key);
}

/** The committed config as it is at `ref` (the team file from git), plus the local file. `label` names
 * the ref in messages. */
function configAt(p: Project, ref: string, label = ref): Config {
  const name = path.basename(p.configPath);
  const r = spawnSync('git', ['show', `${ref}:${name}`], { cwd: p.repo, encoding: 'utf8' });
  if (r.status !== 0) throw new ConfigError(0, `cannot read ${name} at ${label}: ${(r.stderr ?? '').trim()}`);
  return loadLayers(r.stdout, name, localFile(p.repo));
}

/** The newer of the local branch `base` and origin's in `repo`, as a ref. Refuses when they have diverged,
 * since then neither is plainly the team's current base. */
export function freshBase(repo: string, base: string): string {
  const local = git(['rev-parse', '--verify', '-q', `refs/heads/${base}`], repo, false);
  const remote = git(['rev-parse', '--verify', '-q', `refs/remotes/origin/${base}`], repo, false);
  const localRef = `refs/heads/${base}`;
  const remoteRef = `refs/remotes/origin/${base}`;
  if (!local) return remote ? remoteRef : `origin/${base}`;
  if (!remote || local === remote || isAncestor(remote, local, repo)) return localRef;
  if (isAncestor(local, remote, repo)) return remoteRef; // a local base branch nobody pulled
  throw new GateRefused(`${base} and origin/${base} have diverged; bring ${base} up to date with `
    + `origin/${base} first, so the gate knows which config is the team's`);
}

/** The config the gate and the reviewers judge by, the base it came from as `<ref> @ <short hash>`, and the
 * ref it was read at (null: the working tree). Committed: the config as committed on git.base, read from the
 * newer of the local branch and origin/<base>; refuses a git.base the branch under test has pointed elsewhere. */
export function baseConfig(p: Project): { cfg: Config; base: string; ref: string | null } {
  if (p.kind === 'private') { // one config, in the home: no base branch is involved
    const home = homeOf(p);
    return { cfg: p.cfg, base: `home @ ${git(['rev-parse', '--short', 'HEAD'], home, false) || 'unsaved'}`, ref: null };
  }
  try {
    const named = get(p.cfg, 'git.base');
    const current = git(['branch', '--show-current'], p.repo);
    if (current && String(named) === current) {
      throw new GateRefused(`git.base is ${current}, the branch under test; the gate needs the base branch's config`);
    }
    const ref = freshBase(p.repo, String(named));
    const label = ref.replace(/^refs\/(heads|remotes)\//, '');
    const cfg = configAt(p, ref, label);
    const old = get(configAt(p, git(['merge-base', 'HEAD', ref], p.repo)), 'git.base');
    if (old !== named) {
      throw new GateRefused(`git.base changed on this branch (${String(old)} → ${String(named)}); `
        + "the gate reads the base branch's config");
    }
    return { cfg, base: `${label} @ ${git(['rev-parse', '--short', ref], p.repo)}`, ref };
  } catch (e) {
    if (e instanceof ConfigError) throw new GateRefused(`cannot read the base config: ${e.message}`);
    if (e instanceof MissingKey) throw new GateRefused(`cannot read the base config: '${e.message}'`);
    if (e instanceof GitError) throw new GateRefused(`git failed: ${why(e)}`);
    throw e;
  }
}

/** The config a merge is decided by: the one at origin's base, which no session can change without a merge, after the
 * checks `baseConfig` makes. Private: the home's. `fetch` false: origin's base was fetched just before. */
export function originConfig(p: Project, fetch = true): Config {
  const { cfg } = baseConfig(p);
  if (p.kind === 'private') return cfg;
  const base = String(get(cfg, 'git.base'));
  try {
    if (fetch) git(['fetch', '-q', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], p.repo);
    return configAt(p, `refs/remotes/origin/${base}`, `origin/${base}`);
  } catch (e) {
    if (e instanceof ConfigError) throw new GateRefused(`cannot read the base config: ${e.message}`);
    if (e instanceof GitError) throw new GateRefused(`cannot fetch ${base}: ${why(e)}`);
    throw e;
  }
}

/** The work's local branch, or null for none. Committed: the branch holding <work>/<key>/plan.md whose
 * `branch:` header is its own name. Private: the plan lives in the home, so the branch is the plan's `branch:`
 * header, when that branch exists here. */
export function branchForKey(p: Project, key: string): string | null {
  if (p.kind === 'private') {
    const branch = parsePlan(path.join(workFolder(p, key), 'plan.md')).branch;
    return branch && git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`], p.repo, false) ? branch : null;
  }
  const rel = `${path.relative(p.repo, workFolder(p, key)).split(path.sep).join('/')}/plan.md`;
  for (const branch of localBranches(p.repo)) {
    const text = git(['show', `refs/heads/${branch}:${rel}`], p.repo, false);
    if (text && parsePlan(rel, text).branch === branch) return branch;
  }
  return null;
}

/** The repo-relative path that changes may touch without making a gate pass stale; null for none. */
export function gateExclude(p: Project, key: string): string | null {
  if (p.kind === 'private') return null; // the work folder is in the home, not in the repo
  return path.relative(p.repo, workFolder(p, key)).split(path.sep).join('/');
}

/** Write `texts` ({absolute path: text}) and record them: committed, a commit of those paths alone with the
 * git.commit template of `cfg`; private, a save of those files alone in the home as `<key>: <summary>`. On a
 * failure put them back as they were and refuse, so nothing half-written stays (for the gate record: nothing
 * that reads as a fresh pass). */
export function writeRecord(p: Project, cfg: Config, key: string, summary: string, what: string,
  texts: Record<string, string>): void {
  const files = Object.keys(texts);
  const before = files.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));
  for (const f of files) fs.writeFileSync(f, texts[f], 'utf8');
  const rel = files.map((f) => path.relative(p.repo, f));
  try {
    if (p.kind === 'private') {
      save(p, `${key}: ${summary}`, files);
    } else {
      const message = String(get(cfg, 'git.commit')).replaceAll('{key}', key).replaceAll('{summary}', summary);
      git(['add', '-f', '--', ...rel], p.repo);
      git(['commit', '--no-verify', '-m', message, '--', ...rel], p.repo);
    }
  } catch (e) {
    if (p.kind === 'private') unstage(p, files);
    else git(['reset', '-q', '--', ...rel], p.repo, false);
    files.forEach((f, i) => {
      const old = before[i];
      if (old === null) fs.rmSync(f, { force: true });
      else fs.writeFileSync(f, old);
    });
    throw new GateRefused(`could not ${p.kind === 'private' ? 'save' : 'commit'} ${what}: ${why(e)}`);
  }
}

/** One place a work folder lives: a worktree, a branch checked out nowhere, or the home. */
export interface Copy {
  key: string;
  branch: string | null;
  location: string;
  checkedOut: boolean;
  plan: string | null;
  questions: string | null;
  /** on a branch: each file of the work folder -> its blob id */
  files: Record<string, string>;
}

/** Lower wins: the work's own branch, then a checked-out copy. */
export function rank(c: Copy): [boolean, boolean] {
  const own = c.plan !== null && parsePlan('plan.md', c.plan).branch === c.branch;
  return [!own, !c.checkedOut];
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function posix(p: string): string {
  return p.split(path.sep).join('/');
}

/** A private project's one copy per key, from the home: each work folder holding a plan or questions, and
 * <specs>/_questions.md as key `specs` when specs are on. Its location is the project folder. */
function privateCopies(p: Project): Copy[] {
  const out: Copy[] = [];
  const add = (key: string, plan: string | null, questions: string | null) => {
    if (plan === null && questions === null) return;
    const branch = plan === null ? null : (parsePlan('plan.md', plan).header.branch ?? null);
    out.push({ key, branch, location: p.dataRoot, checkedOut: true, plan, questions, files: {} });
  };
  if (p.specsDir !== null) add('specs', null, readText(path.join(p.specsDir, '_questions.md')));
  let names: string[] = [];
  try {
    names = fs.readdirSync(p.workDir).sort();
  } catch { /* no work yet */ }
  for (const name of names) {
    const d = path.join(p.workDir, name);
    add(name, readText(path.join(d, 'plan.md')), readText(path.join(d, 'questions.md')));
  }
  return out;
}

/** Every work folder, and <specs>/_questions.md as key `specs` (no plan), in every place: each worktree and
 * each local branch checked out nowhere. A branch git cannot list throws, or with `errors` is left out and
 * recorded there as `branch:<name>` -> why. */
export function readCopies(p: Project, opts: { errors?: Record<string, string>; objects?: Objects } = {}): Copy[] {
  if (p.kind === 'private') return privateCopies(p);
  const work = posix(path.relative(p.repo, p.workDir));
  const specQs = p.specsDir === null ? null : posix(path.relative(p.repo, path.join(p.specsDir, '_questions.md')));
  const objects = opts.objects ?? new Objects();
  const trees = worktrees(p.repo);
  const out: Copy[] = [];
  for (const wt of trees) {
    const found: Array<[string, string | null, string | null]> = [];
    if (specQs !== null) found.push(['specs', null, readText(path.join(wt.path, specQs))]);
    let names: string[] = [];
    try {
      names = fs.readdirSync(path.join(wt.path, work)).sort();
    } catch { /* no work folder here */ }
    for (const name of names) {
      const d = path.join(wt.path, work, name);
      found.push([name, readText(path.join(d, 'plan.md')), readText(path.join(d, 'questions.md'))]);
    }
    for (const [key, plan, qs] of found) {
      if (plan !== null || qs !== null) {
        out.push({ key, branch: wt.branch, location: wt.path, checkedOut: true, plan, questions: qs, files: {} });
      }
    }
  }
  const checkedOut = new Set(trees.map((t) => t.branch));
  for (const branch of localBranches(p.repo).filter((b) => !checkedOut.has(b)).sort()) {
    let listing: Record<string, string>;
    try {
      listing = objects.listing(p.repo, `refs/heads/${branch}`, work + '/', ...(specQs === null ? [] : [specQs]));
    } catch (e) {
      if (!opts.errors || !(e instanceof GitError)) throw e;
      opts.errors['branch:' + branch] = e.stderr.trim().split('\n')[0] || `git ls-tree exited ${e.code}`;
      continue;
    }
    const folders: Record<string, Record<string, string>> = {};
    for (const [name, blob] of Object.entries(listing)) {
      const parts = name === specQs ? ['specs', 'questions.md'] : name.slice(work.length + 1).split('/');
      if (parts.length === 2) (folders[parts[0]] ??= {})[parts[1]] = blob;
    }
    const keys = Object.keys(folders).filter((k) => 'plan.md' in folders[k] || 'questions.md' in folders[k]).sort();
    const texts = objects.texts(p.repo, keys.flatMap((k) => ['plan.md', 'questions.md'].filter((n) => n in folders[k])
      .map((n) => folders[k][n])));
    for (const key of keys) {
      const files = folders[key];
      const pick = (n: string) => (n in files ? (texts[files[n]] || null) : null);
      out.push({ key, branch, location: 'branch:' + branch, checkedOut: false, plan: pick('plan.md'),
        questions: pick('questions.md'), files });
    }
  }
  return out;
}
