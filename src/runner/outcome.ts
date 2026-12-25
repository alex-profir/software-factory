/** How a key's work ended, for the run's summary and its exit code. */
import path from 'node:path';
import { readHeader, readLines } from '../specs.ts';
import { parsePlan, progress } from '../work.ts';

/** Why work ends: [result, why]. */
export type Halt = [string, string];

export interface Outcome {
  key: string;
  /** done | partial | recorded | applied | parked | stalled | capped | stopped | failed | refused */
  result: string;
  detail: string;
  pr: string | null;
  /** what the merge check did with work that ended done; absent: the project leaves merging to the owner */
  merge?: string;
  questions: number;
  assumptions: number;
  sessions: number;
  costUsd: number;
}

export function outcome(key: string, result: string, detail: string, sessions = 0, costUsd = 0, pr: string | null = null)
  : Outcome {
  return { key, result, detail, pr, questions: 0, assumptions: 0, sessions, costUsd };
}

/** The outcome of work the runner took: the detail adds the plan's progress and the spend. */
export function finish(key: string, folder: string, result: string, why: string, sessions: number, cost: number,
  unknown: number): Outcome {
  const plan = parsePlan(path.join(folder, 'plan.md'));
  const [done, , blocked] = progress(plan);
  const pr = readHeader(readLines(path.join(folder, 'report.md')) ?? [])[0].pr ?? 'none';
  const detail = `${why ? why + '; ' : ''}${done} of ${plan.tasks.length} tasks ticked, ${blocked} blocked; `
    + `sessions ${sessions}, $${cost.toFixed(2)}${unknown ? ` (${unknown} of unknown cost)` : ''}`;
  return outcome(key, result, detail, sessions, cost, pr === '' || pr === 'none' ? null : pr);
}

const FINISHED = ['done', 'partial', 'recorded', 'applied'];

/** 0 when every piece of work finished, 3 when the rest only parked, else 1. */
export function exitCode(outcomes: Outcome[]): number {
  const results = new Set(outcomes.map((o) => o.result));
  const within = (allowed: string[]) => [...results].every((r) => allowed.includes(r));
  if (within(FINISHED)) return 0;
  return within([...FINISHED, 'parked']) ? 3 : 1;
}
