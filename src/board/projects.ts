/** The board's list of projects: <home>/board.yaml, `projects: [{path}]`. Only `asf board add` and
 * `asf board remove` write it, whole and in one step; a file that is not valid is reported and never replaced. */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { GitError, resolvePath, worktrees } from '../git.ts';
import { type Project, findProject } from '../store.ts';

/** `path` as registered; `name` is unique in the list. */
export interface Entry { path: string; name: string }

/** `board.yaml` cannot be used; the message is `<file>: <why>`. */
export class BoardFileError extends Error {}

export function boardFile(home: string): string {
  return path.join(home, 'board.yaml');
}

/** The registered paths, in order. */
function readPaths(home: string): string[] {
  const file = boardFile(home);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new BoardFileError(`${file}: ${(e as Error).message}`);
  }
  let data: unknown;
  try {
    data = parse(text);
  } catch (e) {
    throw new BoardFileError(`${file}: ${(e as Error).message}`);
  }
  if (data === null || data === undefined) return [];
  if (typeof data !== 'object' || Array.isArray(data)) throw new BoardFileError(`${file}: expected a mapping with projects:`);
  const list = (data as { projects?: unknown }).projects;
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list) || !list.every((x) => typeof (x as { path?: unknown })?.path === 'string'
    && path.isAbsolute((x as { path: string }).path))) {
    throw new BoardFileError(`${file}: projects must be a list of entries with an absolute path`);
  }
  return list.map((x: { path: string }) => x.path);
}

/** What `dir` is on the board as: where it is listed, who it is and whether it is the same project as another. */
interface Identity { path: string; key: string; base: string; project: Project }

function identify(dir: string, env: NodeJS.ProcessEnv): Identity {
  const p = findProject(dir, env);
  let main = p.repo;
  try {
    main = worktrees(p.repo)[0].path;
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
  }
  if (p.workspace !== null) return { path: p.workspace, key: `id:${p.id}`, base: p.id as string, project: p };
  if (p.id !== null) return { path: main, key: `id:${p.id}`, base: p.id, project: p };
  return { path: main, key: `path:${main}`, base: path.basename(main), project: p };
}

function identifyEntry(file: string, env: NodeJS.ProcessEnv): Identity | null {
  try {
    return identify(file, env);
  } catch {
    return null; // gone, or no longer a project: it is listed as it is, named by its folder
  }
}

function homeEnv(home: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, ASF_HOME: home };
}

/** The listed projects; [] when the file is missing; BoardFileError when it cannot be used. */
export function readProjects(home: string, env: NodeJS.ProcessEnv = process.env): Entry[] {
  const taken = new Set<string>();
  return readPaths(home).map((file) => {
    const base = identifyEntry(file, homeEnv(home, env))?.base ?? path.basename(file);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    return { path: file, name };
  });
}

function writePaths(home: string, paths: string[]): void {
  const file = boardFile(home);
  fs.mkdirSync(home, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const body = paths.length ? paths.map((p) => `  - path: ${JSON.stringify(p)}\n`).join('') : '';
  fs.writeFileSync(tmp, paths.length ? `projects:\n${body}` : 'projects: []\n', 'utf8');
  fs.renameSync(tmp, file);
}

/** The listed paths that are the project `id` (same project, or the same path). */
function same(paths: string[], id: Identity, env: NodeJS.ProcessEnv): string[] {
  return paths.filter((file) => file === id.path || identifyEntry(file, env)?.key === id.key);
}

/** List the project around `dir`, once; the entry, which is the earlier one when it was listed already. NotSetUp
 * when `dir` is no project. */
export function addProject(home: string, dir: string, env: NodeJS.ProcessEnv = process.env): Entry {
  const paths = readPaths(home);
  const e = homeEnv(home, env);
  const id = identify(dir, e);
  const found = same(paths, id, e)[0];
  if (found === undefined) writePaths(home, [...paths, id.path]);
  const at = found ?? id.path;
  return readProjects(home, env).find((x) => x.path === at) as Entry;
}

/** Take the project around `dir` (or the entry at `dir`) off the list; false when it was not listed. */
export function removeProject(home: string, dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const paths = readPaths(home);
  const e = homeEnv(home, env);
  const id = identifyEntry(dir, e);
  const gone = id !== null ? same(paths, id, e) : paths.filter((file) => file === resolvePath(dir));
  if (!gone.length) return false;
  writePaths(home, paths.filter((file) => !gone.includes(file)));
  return true;
}
