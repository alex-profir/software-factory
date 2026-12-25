/** The owner's answers waiting for the runner: one JSON file per item in `<runs>/<key>.inbox/<Qn>.json`.
 * The board and `asf answer` write them, and the board withdraws them; the runner records and removes them, or marks them `refused`. */
import fs from 'node:fs';
import path from 'node:path';
import type { Answer } from './record.ts';

export interface InboxEntry extends Answer {
  kind: 'question' | 'assumption';
  way: 'record' | 'apply';
  /** ISO time the board sent it */
  sent: string;
  /** sent with `asf answer`; absent: from the board */
  source?: 'cli';
  /** why a run could not take it */
  refused?: string;
}

const NAME = /^(Q(\d+))\.json$/;

export function inboxDir(runs: string, key: string): string {
  return path.join(runs, `${key}.inbox`);
}

/** Written whole, under a temporary name then renamed, so a reader never sees half an answer. A second answer to
 * the same item replaces the first. */
export function writeInbox(runs: string, key: string, e: InboxEntry): void {
  const dir = inboxDir(runs, key);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${e.id}.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(e, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, path.join(dir, `${e.id}.json`));
}

/** The verdicts each kind of item takes. */
export const VERDICTS: Record<string, string[]> = { question: ['answered'], assumption: ['confirmed', 'overturned'] };

/** An entry the runner can record: its id is the file's name, and its kind, verdict, way and text are what the board
 * writes. Anything else would fail the key's every run. */
function usable(e: unknown, id: string): e is InboxEntry {
  if (e === null || typeof e !== 'object') return false;
  const { id: given, kind, verdict, way, text } = e as Record<string, unknown>;
  return given === id && typeof kind === 'string' && Object.hasOwn(VERDICTS, kind) && typeof verdict === 'string'
    && VERDICTS[kind].includes(verdict) && (way === 'record' || way === 'apply') && typeof text === 'string';
}

/** The key's entries in item order; a file that cannot be read, or that is not a usable entry of its name, is
 * skipped. */
export function readInbox(runs: string, key: string): InboxEntry[] {
  let names: string[];
  try {
    names = fs.readdirSync(inboxDir(runs, key));
  } catch {
    return [];
  }
  const found: Array<[number, InboxEntry]> = [];
  for (const name of names) {
    const m = NAME.exec(name);
    if (!m) continue;
    try {
      const e: unknown = JSON.parse(fs.readFileSync(path.join(inboxDir(runs, key), name), 'utf8'));
      if (usable(e, m[1])) found.push([parseInt(m[2], 10), e]);
    } catch { /* unreadable: skipped */ }
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, e]) => e);
}

export function removeInbox(runs: string, key: string, id: string): void {
  fs.rmSync(path.join(inboxDir(runs, key), `${id}.json`), { force: true });
}

/** Marks every entry of the key with why a run could not take it; the entries stay. */
export function refuseInbox(runs: string, key: string, why: string): void {
  for (const e of readInbox(runs, key)) writeInbox(runs, key, { ...e, refused: why });
}
