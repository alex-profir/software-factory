/** What the merge check asks GitHub, through `gh`, and the one thing it tells it: merge this commit. */
import { spawnSync } from 'node:child_process';
import type { Check } from './verdict.ts';

const TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

export interface Pull {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  baseRefName: string;
  headRefOid: string;
  /** MERGEABLE | CONFLICTING | UNKNOWN (GitHub is still working it out) */
  mergeable: string;
  checks: Check[];
}

/** GitHub could not be asked, or gave what cannot be read; the message says what was asked. */
export class HostError extends Error {}

function gh(args: string[], cwd: string, env: Record<string, string | undefined>): string {
  const r = spawnSync('gh', args, { cwd, env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER });
  if (r.error || r.status !== 0) {
    const why = (r.stderr ?? '').trim().split('\n')[0] || r.error?.message || `exit ${r.status}`;
    throw new HostError(`gh ${args.slice(0, 2).join(' ')} failed: ${why}`);
  }
  return r.stdout;
}

function json(args: string[], cwd: string, env: Record<string, string | undefined>): unknown {
  const text = gh(args, cwd, env);
  try {
    return JSON.parse(text);
  } catch {
    throw new HostError(`gh ${args.slice(0, 2).join(' ')} printed no JSON`);
  }
}

/** Entries of `statusCheckRollup`, or check runs or commit statuses of the API. Only a success passes; one that was
 * skipped or neutral checked nothing, so it is left out: a PR with only those has no checks. */
function checks(raw: unknown[]): Check[] {
  return raw.map(check).filter((c) => c !== null);
}

function check(raw: unknown): Check | null {
  const c = (raw ?? {}) as Record<string, unknown>;
  const name = String(c.name ?? c.context ?? 'a check');
  const end = String(c.conclusion || c.state || '').toUpperCase();
  const status = String(c.status ?? '').toUpperCase();
  if ((status && status !== 'COMPLETED') || ['PENDING', 'EXPECTED'].includes(end)) return { name, state: 'running' };
  if (end === 'SKIPPED' || end === 'NEUTRAL') return null;
  return { name, state: end === 'SUCCESS' ? 'pass' : 'fail' };
}

/** The PR of `branch`, or of a URL; null when it has none. */
export function pull(branch: string, cwd: string, env: Record<string, string | undefined>): Pull | null {
  let p: Record<string, unknown>;
  try {
    p = json(['pr', 'view', branch, '--json',
      'number,url,state,isDraft,baseRefName,headRefOid,mergeable,statusCheckRollup'], cwd, env) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof HostError && /no pull requests found/i.test(e.message)) return null;
    throw e;
  }
  if (typeof p?.number !== 'number' || typeof p.headRefOid !== 'string' || !Array.isArray(p.statusCheckRollup)) {
    throw new HostError('gh pr view gave no usable pull request');
  }
  return { number: p.number, url: String(p.url), state: String(p.state), isDraft: p.isDraft !== false,
    baseRefName: String(p.baseRefName), headRefOid: p.headRefOid, mergeable: String(p.mergeable),
    checks: checks(p.statusCheckRollup) };
}

/** The workflow runs of `commit` that have not ended. A job that waits for another shows no check until it starts, so
 * the checks alone can look finished too early. */
export function underWay(commit: string, cwd: string, env: Record<string, string | undefined>): Check[] {
  const all = json(['api', `repos/{owner}/{repo}/actions/runs?head_sha=${commit}&per_page=100`], cwd, env) as { workflow_runs?: unknown };
  if (!Array.isArray(all?.workflow_runs)) throw new HostError('gh api gave no list of workflow runs');
  return (all.workflow_runs as Record<string, unknown>[]).filter((r) => r?.status !== 'completed')
    .map((r) => ({ name: String(r?.name ?? 'a workflow'), state: 'running' }));
}

/** The checks, commit statuses and unfinished workflow runs of one commit of the repo. */
export function commitChecks(commit: string, cwd: string, env: Record<string, string | undefined>): Check[] {
  const runs = json(['api', `repos/{owner}/{repo}/commits/${commit}/check-runs?per_page=100`], cwd, env) as { total_count?: unknown; check_runs?: unknown };
  const all = json(['api', `repos/{owner}/{repo}/commits/${commit}/status?per_page=100`], cwd, env) as { total_count?: unknown; statuses?: unknown };
  if (!Array.isArray(runs?.check_runs) || !Array.isArray(all?.statuses)) throw new HostError('gh api gave no list of checks');
  if (Number(runs.total_count) > runs.check_runs.length || Number(all.total_count) > all.statuses.length) {
    throw new HostError('it has more checks than one page holds'); // one past the page could have failed
  }
  return [...checks([...runs.check_runs, ...all.statuses]), ...underWay(commit, cwd, env)];
}

/** `branch` is merged into through a merge queue: `gh pr merge` would only queue the PR, and GitHub merge it later. */
export function hasQueue(branch: string, cwd: string, env: Record<string, string | undefined>): boolean {
  const query = 'query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){mergeQueue(branch:$branch){id}}}';
  const r = json(['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `branch=${branch}`, '-f', `query=${query}`], cwd, env) as
    { data?: { repository?: { mergeQueue?: unknown } } };
  const queue = r?.data?.repository?.mergeQueue;
  if (queue === undefined) throw new HostError('gh api did not say whether there is a merge queue');
  return queue !== null;
}

/** Merges the PR at `commit` and nothing newer, by the first way the repo allows, squash first. Never bypasses a rule. */
export function mergePull(number: number, commit: string, cwd: string, env: Record<string, string | undefined>): void {
  const repo = json(['api', 'repos/{owner}/{repo}'], cwd, env) as Record<string, unknown>;
  const way = [['allow_squash_merge', '--squash'], ['allow_merge_commit', '--merge'], ['allow_rebase_merge', '--rebase']]
    .find(([allowed]) => repo?.[allowed] === true)?.[1];
  if (way === undefined) throw new HostError('the repo says it allows no way to merge');
  gh(['pr', 'merge', String(number), way, '--match-head-commit', commit], cwd, env);
}
