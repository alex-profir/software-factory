/** git and git-host helpers: worktrees, branches that carry work, pull request state. */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type Config, get } from './config.ts';

export class GitError extends Error {
  stderr: string;
  code: number;
  constructor(args: string[], code: number, stderr: string) {
    super(`git ${args.join(' ')} exited ${code}`);
    this.stderr = stderr;
    this.code = code;
  }
}

/** Stdout of `git <args>`, stripped. With check=false a failure (or no git) gives ''. */
export function git(args: string[], cwd: string, check = true, over: { env?: NodeJS.ProcessEnv; timeout?: number } = {}): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...over });
  if (r.error) {
    if (check) throw r.error;
    return '';
  }
  if (r.status !== 0) {
    if (check) throw new GitError(args, r.status ?? -1, r.stderr ?? '');
    return '';
  }
  return r.stdout.trim();
}

/** The first line of a git error, for one-line reasons. */
export function why(e: unknown): string {
  if (e instanceof GitError) return e.stderr.trim().split('\n')[0] || e.message;
  return e instanceof Error ? e.message : String(e);
}

/** `ancestor` is in the history of `commit` (or is it). GitError when git cannot tell. */
export function isAncestor(ancestor: string, commit: string, cwd: string): boolean {
  const args = ['merge-base', '--is-ancestor', ancestor, commit];
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status === 0 || r.status === 1) return r.status === 0;
  throw new GitError(args, r.status ?? -1, r.stderr ?? '');
}

export interface Worktree {
  path: string;
  branch: string | null;
  isMain: boolean;
}

/** Every worktree, the main checkout first. One whose folder is gone (deleted by hand) is left out,
 * so its branch reads as checked out nowhere. `listing`: `git worktree list --porcelain` already read. */
export function worktrees(root: string, listing?: string): Worktree[] {
  const out: Worktree[] = [];
  for (const block of (listing ?? git(['worktree', 'list', '--porcelain'], root)).split('\n\n')) {
    let wtPath: string | null = null;
    let branch: string | null = null;
    let gone = false;
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) wtPath = resolvePath(line.slice(9));
      else if (line.startsWith('branch refs/heads/')) branch = line.slice(18);
      gone = gone || line.startsWith('prunable');
    }
    if (wtPath && (!out.length || (!gone && isDir(wtPath)))) out.push({ path: wtPath, branch, isMain: !out.length });
  }
  return out;
}

function isDir(p: string): boolean {
  return fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** The real path when it exists, else the absolute path. */
export function resolvePath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** Full names, since `%(refname:short)` turns a branch into `heads/<name>` when a tag shares its name. */
function branchNames(text: string): string[] {
  return text ? text.split('\n').map((r) => r.replace(/^refs\/heads\//, '')) : [];
}

export function localBranches(root: string): string[] {
  return branchNames(git(['for-each-ref', '--format=%(refname)', 'refs/heads'], root));
}

const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Tree listings and file texts read from git, kept by object id: what an id names never changes, so a
 * second read of an unchanged branch costs no git call. */
export class Objects {
  private trees = new Map<string, Record<string, string>>();
  private blobs = new Map<string, string>();

  /** path -> blob id of every file under `paths` at `rev`; kept when `rev` is a commit id.
   * GitError when git cannot read `rev`. */
  listing(root: string, rev: string, ...paths: string[]): Record<string, string> {
    const slot = JSON.stringify([rev, paths]);
    const hit = this.trees.get(slot);
    if (hit) return hit;
    const out: Record<string, string> = {};
    for (const entry of git(['ls-tree', '-r', '-z', rev, '--', ...paths], root).split('\0')) {
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const parts = entry.slice(0, tab).split(/\s+/);
      if (parts.length === 3 && parts[1] === 'blob') out[entry.slice(tab + 1)] = parts[2];
    }
    if (OBJECT_ID.test(rev)) this.trees.set(slot, out);
    return out;
  }

  /** blob id -> its text (CRLF normalised, stripped), read in one `git cat-file --batch` for the ids not
   * kept yet. An id git does not have is left out. */
  texts(root: string, ids: string[]): Record<string, string> {
    const missing = [...new Set(ids.filter((i) => !this.blobs.has(i)))].sort();
    if (missing.length) {
      const r = spawnSync('git', ['cat-file', '--batch'], { cwd: root, input: missing.join('\n') + '\n',
        maxBuffer: 256 * 1024 * 1024 });
      const data: Buffer = r.status === 0 && r.stdout ? r.stdout : Buffer.alloc(0);
      let at = 0;
      while (at < data.length) {
        const end = data.indexOf(0x0a, at);
        if (end < 0) break;
        const head = data.subarray(at, end).toString('ascii').split(' ');
        if (head.length !== 3) { // `<id> missing`
          at = end + 1;
          continue;
        }
        const size = parseInt(head[2], 10);
        const text = data.subarray(end + 1, end + 1 + size).toString('utf8');
        this.blobs.set(head[0], text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim());
        at = end + 1 + size + 1;
      }
    }
    const out: Record<string, string> = {};
    for (const i of ids) if (this.blobs.has(i)) out[i] = this.blobs.get(i) as string;
    return out;
  }

  /** Forget the listings of other commits, and the texts that neither a kept listing nor `blobs` names, so a
   * long-running reader keeps only what the current heads use. */
  keep(commits: Iterable<string>, blobs: Iterable<string> = []): void {
    const heads = new Set(commits);
    for (const slot of [...this.trees.keys()]) if (!heads.has(JSON.parse(slot)[0])) this.trees.delete(slot);
    const named = new Set(blobs);
    for (const listing of this.trees.values()) for (const id of Object.values(listing)) named.add(id);
    for (const id of [...this.blobs.keys()]) if (!named.has(id)) this.blobs.delete(id);
  }
}

const HOST_MAX_BUFFER = 64 * 1024 * 1024; // the default 1 MiB would turn a big PR list into "host unreachable"

function hostCommand(cmd: string[], cwd: string): unknown[] | null {
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd, encoding: 'utf8', timeout: 30000, maxBuffer: HOST_MAX_BUFFER });
  if (r.error || r.status !== 0) return null;
  try {
    const parsed = JSON.parse(r.stdout || '[]');
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** merged | open | closed | none | unknown, as the git host (or, with provider none, git) says.
 * Any open PR wins over a merged one: a branch with a newer PR in review is still in use. */
export function prState(cfg: Config, branch: string, cwd: string): 'merged' | 'open' | 'closed' | 'none' | 'unknown' {
  const provider = get(cfg, 'git.provider');
  let states: Set<string>;
  try {
    if (provider === 'none') {
      const merged = branchNames(git(['branch', '--merged', `refs/heads/${String(get(cfg, 'git.base'))}`,
        '--format=%(refname)'], cwd));
      return merged.includes(branch) ? 'merged' : 'open';
    }
    if (provider !== 'github') return 'unknown';
    const prs = hostCommand(['gh', 'pr', 'list', '--head', branch, '--state', 'all', '--json', 'state,url'], cwd);
    if (prs === null) return 'unknown';
    states = new Set(prs.map((pr) => String((pr as Record<string, unknown>).state).toLowerCase()));
  } catch {
    return 'unknown';
  }
  for (const state of ['open', 'merged', 'closed'] as const) if (states.has(state)) return state;
  return states.size ? 'unknown' : 'none';
}

/** Head commits of the branch's merged PRs, as the host says; [] when none or it cannot be asked.
 * A squash merge hides these from git, so this is how a merged branch is told from one with later commits. */
export function mergedHeads(cfg: Config, branch: string, cwd: string): string[] {
  if (get(cfg, 'git.provider') !== 'github') return [];
  const prs = hostCommand(['gh', 'pr', 'list', '--head', branch, '--state', 'merged', '--json', 'headRefOid'], cwd);
  return prs === null ? [] : prs.map((pr) => String((pr as Record<string, unknown>).headRefOid));
}

export interface PR {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  review: 'approved' | 'changes_requested' | 'review_required' | '';
  ci: 'pass' | 'fail' | 'running' | 'none';
  failing: string[];
  createdAt: string;
  mergedAt: string;
  closedAt: string;
}

const CI_FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']);
const CI_PENDING = new Set(['PENDING', 'EXPECTED']);

/** pass | fail | running | none for a PR's statusCheckRollup, and the names of what failed.
 * A CheckRun carries `conclusion` and `status`; a StatusContext carries `state`. */
function ciState(rollup: Array<Record<string, unknown>>): [PR['ci'], string[]] {
  const failing = rollup.filter((c) => CI_FAILED.has(c.conclusion as string) || CI_FAILED.has(c.state as string))
    .map((c) => String(c.name || c.context || ''));
  if (failing.length) return ['fail', failing];
  if (rollup.some((c) => ('status' in c && c.status !== 'COMPLETED') || CI_PENDING.has(c.state as string))) {
    return ['running', []];
  }
  return [rollup.length ? 'pass' : 'none', []];
}

/** A field the host must give; a missing one makes the whole table unreadable. */
function need(item: Record<string, unknown>, field: string): unknown {
  if (!(field in item)) throw new Error(`missing ${field}`);
  return item[field];
}

/** The newest PRs come in one list, up to this many; an older one is asked for by its branch. */
export const PR_LIMIT = 200;
const PR_FIELDS = 'headRefName,number,url,state,isDraft,reviewDecision,statusCheckRollup,createdAt,mergedAt,closedAt';

/** Runs `gh pr list` with `args` as a child process, so a server stays free while the host answers (or times out after
 * 30 s). null when the host cannot be asked, or once `signal` stops it. */
function askPrs(args: string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<unknown[] | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('gh', ['pr', 'list', '--state', 'all', '--json', PR_FIELDS, ...args],
        { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, signal });
    } catch {
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > HOST_MAX_BUFFER) child.kill();
      else chunks.push(chunk);
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      if (code !== 0 || size > HOST_MAX_BUFFER) {
        resolve(null);
        return;
      }
      let raw: unknown[] | null = null;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '[]');
        raw = Array.isArray(parsed) ? parsed : null;
      } catch { /* not JSON: the host cannot be read */ }
      resolve(raw);
    });
  });
}

/** What prTableAsync needs to find the PRs too old for the list. */
export interface OldPrs {
  /** the branches whose PR is wanted; called only when the list is full */
  branches: () => string[];
  /** the last table: a PR it has as merged is not asked for again */
  before: Record<string, PR> | null;
}

/** Head branch -> its newest PR (an open one wins). One call to the git host, and in a repo with more than PR_LIMIT
 * PRs one more for each branch of `old` that the list lacks; a branch the host cannot be asked about is left out.
 * null when the host cannot be asked; {} when there is no host (provider none). `signal` stops it, with null. */
export async function prTableAsync(cfg: Config, cwd: string, env: NodeJS.ProcessEnv = process.env, signal?: AbortSignal,
  old?: OldPrs): Promise<Record<string, PR> | null> {
  const provider = get(cfg, 'git.provider');
  if (provider === 'none') return {};
  if (provider !== 'github') return null;
  const raw = await askPrs(['--limit', String(PR_LIMIT)], cwd, env, signal);
  const table = prTableOf(raw);
  if (raw === null || table === null || old === undefined || raw.length < PR_LIMIT) return table;
  for (const branch of new Set(old.branches())) {
    if (Object.hasOwn(table, branch)) continue;
    const known = old.before !== null && Object.hasOwn(old.before, branch) ? old.before[branch] : null;
    const found = known?.state === 'merged' ? { [branch]: known }
      : prTableOf(await askPrs(['--head', branch], cwd, env, signal));
    if (signal?.aborted) return null;
    if (found !== null && Object.hasOwn(found, branch)) table[branch] = found[branch];
  }
  return table;
}

/** The PR table from the host's list; null when there is none or an entry lacks a field. */
function prTableOf(raw: unknown[] | null): Record<string, PR> | null {
  if (raw === null) return null;
  const table = new Map<string, PR>(); // a Map: a branch may be named `constructor`
  try {
    for (const entry of raw) {
      const item = entry as Record<string, unknown>;
      const branch = String(need(item, 'headRefName'));
      const [ci, failing] = ciState((item.statusCheckRollup ?? []) as Array<Record<string, unknown>>);
      const pr: PR = { number: Math.trunc(Number(need(item, 'number'))), url: String(item.url || ''),
        state: String(need(item, 'state')).toLowerCase() as PR['state'], draft: Boolean(item.isDraft),
        review: String(item.reviewDecision || '').toLowerCase() as PR['review'], ci, failing,
        createdAt: String(item.createdAt || ''), mergedAt: String(item.mergedAt || ''),
        closedAt: String(item.closedAt || '') };
      if (beats(pr, table.get(branch))) table.set(branch, pr);
    }
  } catch {
    return null;
  }
  return Object.fromEntries(table);
}

/** Whether `pr` replaces `old` for a branch: an open PR beats a closed one, then the higher number wins. */
function beats(pr: PR, old: PR | undefined): boolean {
  if (!old) return true;
  const a = pr.state === 'open', b = old.state === 'open';
  return a !== b ? a : pr.number > old.number;
}
