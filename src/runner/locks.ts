/** Which run holds a key, and whose the uncommitted changes in its worktree are. */
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git.ts';
import { processAlive } from '../status.ts';

/** Where runs record their pids: the git common dir, so every worktree sees them. */
export function pidFile(main: string, key: string): string {
  return path.join(path.resolve(main, git(['rev-parse', '--git-common-dir'], main)), `asf-run-${key}.pid`);
}

/** A marker in the worktree's own git dir: while it is there, the uncommitted changes are a session's. */
export function leftByRunner(wt: string): string {
  return path.join(git(['rev-parse', '--absolute-git-dir'], wt), 'asf-cut');
}

/** A pid file is empty between its creation and the write of the pid: that long, its run counts as alive. */
const WRITING_MS = 5000;

/** The text of a pid file; null when there is none. */
function pidText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

/** The run that wrote `text` in the pid file is alive. */
function alive(file: string, text: string | null): boolean {
  if (text === '') return Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < WRITING_MS;
  return text !== null && /^\d+$/.test(text) && processAlive(parseInt(text, 10));
}

export function pidAlive(file: string): boolean {
  return alive(file, pidText(file));
}

/** Create `file` with this run's pid; false when it exists. */
function create(file: string): boolean {
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return false;
  }
}

/** Take the pid file unless a live run holds it: true when this run now holds it. A file left by a dead run is
 * replaced only by the run that holds `<file>.takeover`, so two runs that both found it dead cannot both win. */
export function lockPid(file: string): boolean {
  if (create(file)) return true;
  if (pidAlive(file)) return false;
  const takeover = `${file}.takeover`;
  if (!create(takeover)) {
    if (pidAlive(takeover)) return false; // that run takes the file
    fs.rmSync(takeover, { force: true }); // its run died in the middle
    if (!create(takeover)) return false;
  }
  try {
    const text = pidText(file); // read again: another run may have replaced it since
    if (text === null) return create(file);
    if (alive(file, text)) return false;
    const mine = `${file}.${process.pid}`;
    fs.writeFileSync(mine, String(process.pid));
    fs.renameSync(mine, file); // replaced in one step: it is never missing or empty
    return true;
  } finally {
    fs.rmSync(takeover, { force: true });
  }
}
