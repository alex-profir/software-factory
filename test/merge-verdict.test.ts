import { describe, expect, test } from 'vitest';
import { readRating } from '../src/merge/merge.ts';
import { type Facts, against } from '../src/merge/verdict.ts';

const HEAD = 'a'.repeat(40);
const PR = { open: true, draft: false, base: 'main', head: HEAD, conflict: false, checks: [{ name: 'test', state: 'pass' as const }] };
const GOOD: Facts = { status: 'done', planRisk: 'medium', freshRisk: 'low', review: { round: 1, verdict: 'no blocking findings', changedSince: [] },
  gate: '', pr: PR, head: HEAD, base: 'main', upToDate: true, baseChecks: [], queue: false, open: [], owned: [], unread: [] };

describe('the verdict', () => {
  test('nothing speaks against work that meets every condition', () => {
    expect(against(GOOD)).toEqual([]);
  });

  const cases: [string, Partial<Facts>, string][] = [
    ['work not finished', { status: 'partial' }, "the plan's status is partial, not done"],
    ['a high plan', { planRisk: 'high' }, "the plan's risk is high"],
    ['a risk word nobody knows', { planRisk: 'tiny' }, "the plan's risk is tiny"],
    ['a high rating of the diff', { freshRisk: 'high' }, 'the finished diff was rated high'],
    ['no rating', { freshRisk: null }, 'the finished diff was not rated'],
    ['no review', { review: null }, 'it was not reviewed'],
    ['a review that asked for changes', { review: { round: 2, verdict: 'changes requested', changedSince: [] } },
      'review round 2 still asked for changes'],
    ['code changed after the review', { review: { round: 1, verdict: 'no blocking findings', changedSince: ['a.ts'] } },
      'changed after the last review: a.ts'],
    ['a stale gate', { gate: 'the last gate failed' }, 'the final gates have no fresh pass: the last gate failed'],
    ['no PR', { pr: null }, 'it has no pull request'],
    ['a closed PR', { pr: { ...PR, open: false } }, 'its pull request is not open'],
    ['a draft PR', { pr: { ...PR, draft: true } }, 'its pull request is a draft'],
    ['a PR into another branch', { pr: { ...PR, base: 'next' } }, 'its pull request is into next, not main'],
    ['a PR at another commit', { pr: { ...PR, head: 'b'.repeat(40) } }, 'its pull request holds another commit than the one checked'],
    ['a conflict', { pr: { ...PR, conflict: true } }, 'it conflicts with main'],
    ['no checks', { pr: { ...PR, checks: [] } }, 'its pull request has no checks'],
    ['one failed check among passed ones', { pr: { ...PR, checks: [...PR.checks, { name: 'lint', state: 'fail' }] } }, 'checks failed: lint'],
    ['a check still running', { pr: { ...PR, checks: [...PR.checks, { name: 'e2e', state: 'running' }] } }, 'checks still running: e2e'],
    ['a base that moved', { upToDate: false }, 'main has moved on since'],
    ['a merge queue', { queue: true }, 'main has a merge queue, which asf does not use'],
    ['a broken base', { baseChecks: [{ name: 'test', state: 'fail' }] }, 'main itself is failing: test'],
    ['a base still being checked', { baseChecks: [{ name: 'test', state: 'running' }] }, "main's own checks are still running: test"],
    ['an open question', { open: ['Q2'] }, 'still open: Q2'],
    ['a file of the owner', { owned: ['db.sql'] }, 'only the owner merges changes to db.sql'],
    ['a fact that could not be read', { unread: ['cannot read the pull request: no network'] }, 'cannot read the pull request: no network'],
  ];
  test.each(cases)('%s alone leaves it to the owner', (_name, change, reason) => {
    expect(against({ ...GOOD, ...change })).toEqual([reason]);
  });

  test('the rating is the last RISK line of the answer, and none when no line gives one', () => {
    expect(readRating('RISK: low is what the diff asks for.\nIt moves money.\n**RISK: high** — money: refunds')).toBe('high');
    expect(readRating('The risk is low.')).toBe(null);
  });
});
