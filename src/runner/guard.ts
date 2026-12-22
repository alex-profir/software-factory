/** Notices when a session changed how its own work is judged. */
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_FILE } from '../config.ts';
import { readLines } from '../specs.ts';
import { type Project, localFiles } from '../store.ts';

export interface Guarded {
  config: string;
  /** the local overrides files, by path; '' for one that is not there */
  local: Record<string, string>;
  approved: Record<string, string>;
}

/** What no session may change: the bytes of the config and its local overrides, and the approved: lines of the plans. A committed project's
 * plans are the worktree's own, so every one is watched. A private project's are in the home, which the owner
 * edits while a run goes (approving other work), so only `key`'s is watched. */
export function guarded(wp: Project, key: string): Guarded {
  const bytes = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file).toString('base64') : '');
  const config = bytes(wp.configPath);
  const local = Object.fromEntries((wp.kind === 'committed' ? localFiles(wp.repo) : []).map((f) => [f, bytes(f)]));
  const approved: Record<string, string> = {};
  let names: string[] = [];
  try {
    names = wp.kind === 'private' ? [key] : fs.readdirSync(wp.workDir).sort();
  } catch { /* no work folder */ }
  for (const name of names) {
    const lines = (readLines(path.join(wp.workDir, name, 'plan.md')) ?? []).filter((x) => x.startsWith('approved:'));
    if (lines.length) approved[name] = lines.join('\n');
  }
  return { config, local, approved };
}

/** What changed between two guards, for the message; '' when nothing did. */
export function tripped(wp: Project, was: Guarded, now: Guarded): string {
  if (was.config !== now.config) return path.basename(wp.configPath);
  if (Object.keys(now.local).some((f) => was.local[f] !== now.local[f])) return LOCAL_FILE;
  const keys = [...new Set([...Object.keys(was.approved), ...Object.keys(now.approved)])].sort();
  const key = keys.find((k) => was.approved[k] !== now.approved[k]);
  return key === undefined ? '' : `approved: line of ${key}`;
}
