/** The replay's fake git host: its pull requests live in one JSON file (the path in ASF_REPLAY_HOST), which
 * `gh.mjs` answers from and the scripted sessions write to through the functions here. */
import fs from 'node:fs';

export interface HostPR {
  number: number;
  headRefName: string;
  title: string;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: false;
  reviewDecision: '';
  checks: 'none' | 'running' | 'pass' | 'fail';
  headRefOid: string;
  createdAt: string;
  mergedAt: string;
  closedAt: string;
}

/** Every PR in the file; [] when the file does not exist yet. */
export function readHost(file: string): HostPR[] {
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { prs: HostPR[] }).prs;
}

/** Whole file or nothing: a `gh` call racing a write never reads half of it. */
function writeHost(file: string, prs: HostPR[]): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ prs }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** How long a change waits for another process's lock before it gives up, and how often it looks again. */
const LOCK_WAIT_MS = 5000;
const LOCK_RETRY_MS = 10;

/** Runs `fn` holding `<file>.lock`, so a read-modify-write in one process (a session opening a PR, the director
 * moving one along) never loses another's. The lock is created exclusively and removed when `fn` returns or throws. */
function locked<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  const end = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (Date.now() > end) throw new Error(`fake host: ${lock} is still held after ${LOCK_WAIT_MS / 1000} s`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_MS);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Replaces everything in the host with `prs`. */
export function seedHost(file: string, prs: HostPR[]): void {
  locked(file, () => writeHost(file, prs));
}

/** Opens a PR for `branch` (numbers continue from the highest); an open PR the branch already has is returned as it is. */
export function openPr(file: string, branch: string, title: string, head: string): HostPR {
  return locked(file, () => {
    const prs = readHost(file);
    const existing = prs.find((p) => p.headRefName === branch && p.state === 'OPEN');
    if (existing) return existing;
    const number = Math.max(0, ...prs.map((p) => p.number)) + 1;
    const pr: HostPR = { number, headRefName: branch, title, url: `https://example.test/unit-converter/pull/${number}`,
      state: 'OPEN', isDraft: false, reviewDecision: '', checks: 'none', headRefOid: head,
      createdAt: new Date().toISOString(), mergedAt: '', closedAt: '' };
    writeHost(file, [...prs, pr]);
    return pr;
  });
}

function change(file: string, number: number, apply: (pr: HostPR) => void): void {
  locked(file, () => {
    const prs = readHost(file);
    const pr = prs.find((p) => p.number === number);
    if (!pr) throw new Error(`no PR #${number} in ${file}`);
    apply(pr);
    writeHost(file, prs);
  });
}

/** Sets what the PR's checks say. */
export function setChecks(file: string, number: number, checks: HostPR['checks']): void {
  change(file, number, (pr) => { pr.checks = checks; });
}

/** Merges the PR; `head` is the commit the branch ended on. */
export function mergePr(file: string, number: number, head: string): void {
  change(file, number, (pr) => {
    pr.state = 'MERGED';
    pr.headRefOid = head;
    pr.mergedAt = new Date().toISOString();
  });
}
