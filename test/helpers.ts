/** Shared by every test file: temp folders, git repos, files, and running the CLI. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, vi } from 'vitest';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO, 'src', 'cli.ts');

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp folder, resolved (macOS /var → /private/var), removed after the test. */
export function tmpdir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asf-test-')));
  made.push(dir);
  return dir;
}

export function git(root: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** A git repo on `main` with a user set and one commit. */
export function makeRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  write(dir, 'README.md', 'test repo\n');
  commit(dir, 'Initial commit');
  return dir;
}

export function write(root: string, rel: string, text: string): string {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  return file;
}

export function commit(root: string, message: string): void {
  git(root, 'add', '-A');
  git(root, 'commit', '-m', message);
}

export interface Run { code: number; stdout: string; stderr: string }

/** Run the CLI from source with cwd=root. `env` adds to the inherited environment. */
export function asf(root: string, args: string[], env?: Record<string, string>): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: root, encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env,
  });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** <tmp>/ws holding repos web and api, linked by hand to project shop in <home> (a git repo). config.yaml is
 * `version: 1\n${config}workspace: <ws>\nrepos:\n  web:\n    path: web\n  api:\n    path: api\n`: api's entry
 * ends the file, so a test may append lines indented under it. */
export function makeWorkspace(tmp: string, home: string, config = ''): { ws: string; web: string; api: string; dir: string } {
  const ws = path.join(tmp, 'ws');
  const web = makeRepo(path.join(ws, 'web'));
  const api = makeRepo(path.join(ws, 'api'));
  const dir = path.join(home, 'projects', 'shop');
  write(dir, 'config.yaml', `version: 1\n${config}workspace: ${ws}\nrepos:\n  web:\n    path: web\n  api:\n    path: api\n`);
  fs.mkdirSync(path.join(dir, 'work'));
  fs.mkdirSync(path.join(dir, 'specs'));
  git(home, 'init', '-b', 'main');
  git(home, 'config', 'user.name', 'Test');
  git(home, 'config', 'user.email', 'test@example.com');
  git(home, 'config', 'commit.gpgsign', 'false');
  commit(home, 'Add project shop');
  for (const [repo, name] of [[web, 'web'], [api, 'api']]) {
    git(repo, 'config', '--local', 'asf.project', 'shop');
    git(repo, 'config', '--local', 'asf.repo', name);
  }
  return { ws, web, api, dir };
}

/** Link the fake gh into `<tmp>/bin` and put it first on PATH. */
export function fakeGh(tmp: string): void {
  fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
  fs.symlinkSync(path.join(REPO, 'test', 'fake-gh.mjs'), path.join(tmp, 'bin', 'gh'));
  vi.stubEnv('PATH', `${path.join(tmp, 'bin')}${path.delimiter}${process.env.PATH}`);
}

export const CONFIG = 'version: 1\ncontext:\n  budget_pct: 50\n  hard_pct: 60\n  window_tokens: 10000\n'
  + 'loop:\n  max_sessions: 12\n  worktrees: ../wt\ngates:\n  final:\n    - "test -f fixed.txt"\n';

/** A branch feat/<key>-x holding a plan with `tasks` open tasks; the repo is left on main. */
export function approvedWork(root: string, key: string, tasks = 3, status = 'approved'): void {
  if (!fs.existsSync(path.join(root, 'asf.config.yaml'))) {
    write(root, 'asf.config.yaml', CONFIG);
    commit(root, 'Add config');
  }
  const branch = `feat/${key}-x`;
  git(root, 'switch', '-c', branch);
  let header = `# ${key} Work\nstatus: ${status}\nsize: normal\nbranch: ${branch}\nticket: none\n`;
  header += status !== 'draft' ? 'approved: Owner, 2026-11-17\n' : '';
  const lines = Array.from({ length: tasks }, (_, i) => `- [ ] ${i + 1}. Task ${i + 1}\n`).join('');
  write(root, `work/${key}/plan.md`, header + '\n## Tasks\n' + lines);
  commit(root, 'Plan ' + key);
  git(root, 'switch', 'main');
}
