/** Whether finished work may be merged without the owner: from the facts to the reasons against it. Pure. */
import { RISKS } from '../config.ts';

export type Check = { name: string; state: 'pass' | 'fail' | 'running' };

/** What was found out. A fact that could not be read is not guessed: `unread` says so, and counts against merging. */
export interface Facts {
  /** the plan's status and risk */
  status: string;
  planRisk: string;
  /** the risk a fresh session gave the finished diff; null: not rated */
  freshRisk: string | null;
  /** the last review round; null when there is none */
  review: { round: number; verdict: string; changedSince: string[] } | null;
  /** '' for a fresh pass with at least one command run, else why not */
  gate: string;
  /** null when there is no PR for the branch */
  pr: { open: boolean; draft: boolean; base: string; head: string; conflict: boolean; checks: Check[] } | null;
  /** the commit all of this is about, and the branch work merges into */
  head: string;
  base: string;
  /** the newest base is in the branch */
  upToDate: boolean;
  baseChecks: Check[];
  /** the base is merged into through a merge queue */
  queue: boolean;
  /** ids of open questions and unconfirmed assumptions */
  open: string[];
  /** changed files only the owner may merge */
  owned: string[];
  unread: string[];
}

const some = (names: string[]) => names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
const named = (checks: Check[], state: Check['state']) => [...new Set(checks.filter((c) => c.state === state).map((c) => c.name))];

/** Every reason to leave the work to the owner; [] when it may be merged. */
export function against(f: Facts): string[] {
  const out = [...f.unread];
  if (f.status !== 'done') out.push(`the plan's status is ${f.status || 'missing'}, not done`);
  const risky = (risk: string) => !RISKS.slice(0, RISKS.indexOf('high')).includes(risk); // an unknown word is risky too
  if (risky(f.planRisk)) out.push(`the plan's risk is ${f.planRisk || 'missing'}`);
  if (f.freshRisk === null) out.push('the finished diff was not rated');
  else if (risky(f.freshRisk)) out.push(`the finished diff was rated ${f.freshRisk}`);
  if (f.review === null) out.push('it was not reviewed');
  else {
    if (f.review.verdict !== 'no blocking findings') out.push(`review round ${f.review.round} still asked for changes`);
    if (f.review.changedSince.length) out.push(`changed after the last review: ${some(f.review.changedSince)}`);
  }
  if (f.gate) out.push(`the final gates have no fresh pass: ${f.gate}`);
  if (f.pr === null) out.push('it has no pull request');
  else {
    if (!f.pr.open) out.push('its pull request is not open');
    if (f.pr.draft) out.push('its pull request is a draft');
    if (f.pr.base !== f.base) out.push(`its pull request is into ${f.pr.base}, not ${f.base}`);
    if (f.pr.head !== f.head) out.push('its pull request holds another commit than the one checked');
    if (f.pr.conflict) out.push(`it conflicts with ${f.base}`);
    if (!f.pr.checks.length) out.push('its pull request has no checks');
    const failed = named(f.pr.checks, 'fail');
    const running = named(f.pr.checks, 'running');
    if (failed.length) out.push(`checks failed: ${some(failed)}`);
    if (running.length) out.push(`checks still running: ${some(running)}`);
  }
  if (!f.upToDate) out.push(`${f.base} has moved on since`);
  if (f.queue) out.push(`${f.base} has a merge queue, which asf does not use`);
  const broken = named(f.baseChecks, 'fail');
  const pending = named(f.baseChecks, 'running');
  if (broken.length) out.push(`${f.base} itself is failing: ${some(broken)}`);
  if (pending.length) out.push(`${f.base}'s own checks are still running: ${some(pending)}`);
  if (f.open.length) out.push(`still open: ${some(f.open)}`);
  if (f.owned.length) out.push(`only the owner merges changes to ${some(f.owned)}`);
  return out;
}
