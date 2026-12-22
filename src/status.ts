/** The runner's status log, for the board: one JSON line per event in `<runs>/<key>.jsonl` and one
 * `run-<pid>.json` per `asf run`. Local, never committed, written only by the runner. */
import fs from 'node:fs';
import path from 'node:path';
import { get } from './config.ts';
import { resolvePath } from './git.ts';
import type { Project } from './store.ts';

/** `loop.worktrees` with `{repo}` filled, resolved against the main checkout. */
export function treesDir(p: Project, main: string): string {
  return resolvePath(path.resolve(main, String(get(p.cfg, 'loop.worktrees')).replaceAll('{repo}', path.basename(main))));
}

/** Where status lives: committed, beside the worktrees; private, in the project's folder in the home. */
export function runsDir(p: Project, main: string): string {
  return p.kind === 'private' ? path.join(p.dataRoot, 'runs') : path.join(treesDir(p, main), '.status');
}

export function logsDir(p: Project, main: string): string {
  return p.kind === 'private' ? path.join(p.dataRoot, 'runs', 'logs') : path.join(treesDir(p, main), '.logs');
}

/** Create the runs folder of a private project with a .gitignore of `*`, so the home's git never sees a
 * status file and `asf save` never commits one. Committed projects need nothing: it is outside the repo. */
export function prepareRuns(p: Project, main: string): void {
  if (p.kind !== 'private') return;
  const dir = runsDir(p, main);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n', 'utf8');
}

export function appendEvent(dir: string, key: string, event: Record<string, unknown>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${key}.jsonl`), JSON.stringify(event) + '\n', 'utf8');
}

/** The key's activity file: what its current session is doing, one `HH:MM <line>` per line. */
export function activityFile(dir: string, key: string): string {
  return path.join(dir, `${key}.activity`);
}

/** Creates the key's activity file, or empties it: it holds the current session only. */
export function startActivity(dir: string, key: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(activityFile(dir, key), '', 'utf8');
}

export function appendActivity(dir: string, key: string, at: Date, line: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(activityFile(dir, key), `${pad(at.getHours())}:${pad(at.getMinutes())} ${line}\n`, 'utf8');
}

/** The last `n` lines of the key's activity file; [] when there is none. */
export function readActivity(dir: string, key: string, n = 30): string[] {
  try {
    return fs.readFileSync(activityFile(dir, key), 'utf8').split('\n').filter((l) => l !== '').slice(-n);
  } catch {
    return [];
  }
}

/** In one step (a new file moved over the old), so a reader never sees half a run file. */
function writeAtomic(file: string, data: Record<string, unknown>): void {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(data), 'utf8');
  fs.renameSync(temp, file);
}

export function startRun(dir: string, keys: string[], maxUsd: number, stopAt: string, pid: number, at: Date): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `run-${pid}.json`);
  writeAtomic(file, { started: isoLocal(at), keys, max_usd_per_run: maxUsd, stop_at: stopAt, pid, spent: 0,
    ended: null });
  return file;
}

export function updateRun(file: string, fields: Record<string, unknown>): void {
  writeAtomic(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...fields });
}

/** Whether `pid` is a process of this user's: a runner the user started runs as the user, so a pid that now
 * belongs to someone else (EPERM) is not that runner. */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false; // 0 and below name process groups
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export type RunEvent = Record<string, unknown>;

/** The key's events; a line that is not JSON (cut mid-write) is skipped. */
export function readKey(dir: string, key: string): RunEvent[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, `${key}.jsonl`), 'utf8');
  } catch {
    return [];
  }
  const events: RunEvent[] = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    try {
      const event: unknown = JSON.parse(line);
      if (event !== null && typeof event === 'object' && !Array.isArray(event)) events.push(event as RunEvent);
    } catch {
      continue;
    }
  }
  return events;
}

export interface LiveRun { file: string; alive: boolean; data: Record<string, unknown> }

/** Each run file not marked ended, with `alive`: whether its pid is still a process. `memo`, kept between
 * calls, holds each file's `mtimeMs:size` and its data (null when ended or unreadable), so a file that has not
 * changed is not read again: ended runs pile up, one per `asf run`. */
export function liveRuns(dir: string, memo?: Map<string, [string, Record<string, unknown> | null]>): LiveRun[] {
  const runs: LiveRun[] = [];
  const seen = new Set<string>();
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => /^run-.*\.json$/.test(n)).sort();
  } catch {
    names = [];
  }
  for (const name of names) {
    const file = path.join(dir, name);
    seen.add(file);
    let stamp: string;
    try {
      const st = fs.statSync(file);
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      continue;
    }
    const hit = memo?.get(file);
    let data: Record<string, unknown> | null;
    if (hit && hit[0] === stamp) {
      data = hit[1];
    } else {
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
        data = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed as Record<string, unknown> : null;
      } catch {
        data = null;
      }
      if (data?.ended) data = null;
      memo?.set(file, [stamp, data]);
    }
    if (data === null) continue;
    const pid = typeof data.pid === 'number' || typeof data.pid === 'string' ? Number(data.pid) : NaN;
    runs.push({ file, alive: processAlive(pid), data });
  }
  if (memo) for (const file of [...memo.keys()]) if (!seen.has(file)) memo.delete(file);
  return runs;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DDTHH:MM:SS±HH:MM` in local time. */
export function isoLocal(d: Date): string {
  const off = -d.getTimezoneOffset();
  const zone = `${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
    + `:${pad(d.getSeconds())}${zone}`;
}
