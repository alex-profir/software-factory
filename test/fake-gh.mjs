#!/usr/bin/env node
// Stands in for `gh` in the tidy and board tests (they link it as `gh` on PATH).
//
// Answers `gh pr list --head <branch> ...` from FAKE_GH_STATES, a JSON map of branch to a state
// ("MERGED") or a list of states for a branch with several PRs. "ERROR" exits 1. An unmapped branch has no PRs.
// Without `--head`, `gh pr list --state all --json ...` (the PR table) prints FAKE_GH_PRS verbatim ("ERROR" exits 1).
// With `--head` and the PR table's fields, each of those states is a whole PR, numbered from 1.
// With `--json headRefOid` it answers from FAKE_GH_HEADS, a map of branch to the head commit of its merged PR.
const args = process.argv.slice(2);
if (args[0] !== 'pr' || args[1] !== 'list') process.exit(2);
if (!args.includes('--head')) {
  const prs = process.env.FAKE_GH_PRS ?? '[]';
  if (prs === 'ERROR') {
    process.stderr.write('fake gh: could not reach the host\n');
    process.exit(1);
  }
  process.stdout.write(prs + '\n');
  process.exit(0);
}
const branch = args[args.indexOf('--head') + 1];
if (args.includes('headRefOid')) {
  const head = JSON.parse(process.env.FAKE_GH_HEADS ?? '{}')[branch];
  process.stdout.write(JSON.stringify(head ? [{ headRefOid: head }] : []) + '\n');
  process.exit(0);
}
const state = JSON.parse(process.env.FAKE_GH_STATES ?? '{}')[branch];
if (state === 'ERROR') {
  process.stderr.write('fake gh: could not reach the host\n');
  process.exit(1);
}
const states = state === undefined ? [] : typeof state === 'string' ? [state] : state;
const whole = args.some((a) => a.startsWith('headRefName,'));
process.stdout.write(JSON.stringify(states.map((s, i) => ({ state: s, url: 'https://example.test/pull/1',
  ...(whole ? { headRefName: branch, number: i + 1 } : {}) }))) + '\n');
