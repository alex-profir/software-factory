/** The owner's answer to an open item, on its way to a run: what makes it acceptable, and sending it from the command
 * line to the run that is building the key. The board sends through the same checks. */
import { git, worktrees } from './git.ts';
import { type InboxEntry, VERDICTS, readInbox, removeInbox, writeInbox } from './inbox.ts';
import { gather, workList } from './questions.ts';
import { pidAlive, pidFile } from './runner/locks.ts';
import { isoLocal, prepareRuns, runsDir } from './status.ts';
import { NotSetUp, type Project, projectForKey } from './store.ts';
import type { Question } from './work.ts';

export interface Given { id: string; verdict: string; text: string }

/** Why `a` cannot settle `item`; '' when it can. `size` and `total` are the plan's (its tasks, blocked ones too);
 * `others`: the overturns of the key already waiting, each of which adds a task. */
export function answerProblem(item: Question, a: Given, plan: { size: string; total: number }, others: number): string {
  if (!Object.hasOwn(VERDICTS, item.kind) || !VERDICTS[item.kind].includes(a.verdict)) {
    return `${a.id} is a ${item.kind}; it cannot be ${a.verdict}`;
  }
  if (!a.text.trim() && a.verdict !== 'confirmed') return `${a.verdict} needs the answer in words`;
  if (a.verdict === 'overturned' && plan.size === 'small' && plan.total + others >= 3) { // the new task would grow it past 3
    return 'changing it grows a small plan past 3 tasks, which needs your approval: answer it in Claude Code '
      + 'with asf:answer';
  }
  return '';
}

/** Writes an answer the checks passed to the key's inbox, replacing an earlier one to the same item. */
export function sendAnswer(repo: string, runs: string, key: string, item: Question, a: Given, way: InboxEntry['way'],
  now: Date, source?: 'cli'): void {
  const name = git(['config', 'user.name'], repo, false).replace(/\s+/g, ' ').trim() || 'owner';
  writeInbox(runs, key, { id: a.id, verdict: a.verdict as InboxEntry['verdict'], text: a.text.trim(), name,
    date: isoLocal(now).slice(0, 10), kind: item.kind as InboxEntry['kind'], way, sent: isoLocal(now), ...(source ? { source } : {}) });
}

/** Whether a run is building the key now. No when the key's repo cannot be told (a workspace key with no plan). */
export function isRunning(p: Project, key: string): boolean {
  try {
    return pidAlive(pidFile(worktrees(projectForKey(p, key).repo)[0].path, key));
  } catch (e) {
    if (e instanceof NotSetUp) return false;
    throw e;
  }
}

/** Sends the answer to the run building the key, which records it before its next session. No `text` keeps an
 * assumption. `no-run`: no run holds the key (or it ended without taking the answer), and nothing is left waiting. */
export function answerRun(p: Project, key: string, id: string, text: string, now: Date): 'sent' | 'no-run' | { why: string } {
  const item = gather(p).find((i) => i.key === key && i.question.id === id)?.question;
  if (item === undefined) return { why: `${id} is not open in ${key}` };
  const row = workList(p).find((w) => w.key === key);
  if (row === undefined) return { why: `${key} has no plan` };
  if (!isRunning(p, key)) return 'no-run';
  const kp = projectForKey(p, key);
  const main = worktrees(kp.repo)[0].path;
  const runs = runsDir(kp, main);
  const a = { id, text, verdict: item.kind === 'question' ? 'answered' : text.trim() ? 'overturned' : 'confirmed' };
  const others = readInbox(runs, key).filter((e) => e.verdict === 'overturned' && e.id !== id).length;
  const why = answerProblem(item, a, { size: row.size, total: row.done + row.open + row.blocked }, others);
  if (why) return { why };
  prepareRuns(kp, main);
  sendAnswer(kp.repo, runs, key, item, a, 'record', now, 'cli');
  if (isRunning(p, key) || !readInbox(runs, key).some((e) => e.id === id)) return 'sent';
  removeInbox(runs, key, id); // the run ended before it could take it
  return 'no-run';
}
