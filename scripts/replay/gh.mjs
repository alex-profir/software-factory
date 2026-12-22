#!/usr/bin/env node
// Stands in for `gh` in the replay and the evals (put first on PATH as `gh`). Answers from, and writes to, the JSON
// file in ASF_REPLAY_HOST (`{ "prs": [...] }`, kept by host.ts). It knows what asf calls: the `pr list` calls of
// src/git.ts, and the commands of skills/guide/references/providers/git-github.md that a session runs to open a PR:
//   auth status
//   pr list [--head B] [--state open|closed|merged|all] [--limit N] --json F,...
//   pr view [<branch>|<number>|<url>] [--json F,...]
//   pr create [--base B] [--head H] --title T (--body B | --body-file F) [--draft]
// Anything else exits 2. Never merges: in the replay the director does, through host.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { openPr, readHost } from './host.ts';

const args = process.argv.slice(2);

function refuse() {
  process.stderr.write(`fake gh: not supported: ${args.join(' ')}\n`);
  process.exit(2);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const ROLLUPS = {
  none: [],
  running: [{ name: 'test', status: 'IN_PROGRESS' }],
  pass: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  fail: [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }],
};

/** The flags after `skip` leading words: `--name value`, `--name=value` or a short alias, each once. `bools` take no
 * value. At most one positional. Refuses anything else. */
function parse(skip, valued, bools = [], aliases = {}) {
  const flags = new Map();
  const positionals = [];
  for (let i = skip; i < args.length; i++) {
    let a = args[i];
    let value;
    if (aliases[a]) a = aliases[a];
    if (a.startsWith('--') && a.includes('=')) [a, value] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)];
    if (!a.startsWith('-')) {
      positionals.push(a);
      continue;
    }
    if (flags.has(a)) refuse();
    if (bools.includes(a) && value === undefined) flags.set(a, true);
    else if (valued.includes(a)) {
      if (value === undefined) {
        if (i + 1 >= args.length) refuse();
        value = args[++i];
      }
      flags.set(a, value);
    } else refuse();
  }
  if (positionals.length > 1) refuse();
  return { flags, positional: positionals[0] };
}

function git(...a) {
  const r = spawnSync('git', a, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function host() {
  const file = process.env.ASF_REPLAY_HOST;
  if (!file) fail('fake gh: ASF_REPLAY_HOST is not set');
  return file;
}

// the host keeps no base or body: every PR is into main
const full = (pr) => ({ baseRefName: 'main', body: '', ...pr, statusCheckRollup: ROLLUPS[pr.checks] ?? [] });

function print(prs, json) {
  const fields = json.split(',');
  const picked = (pr) => Object.fromEntries(fields.map((f) => [f, full(pr)[f]]));
  process.stdout.write(JSON.stringify(Array.isArray(prs) ? prs.map(picked) : picked(prs)) + '\n');
}

const [group, verb] = args;
if (group === 'auth' && verb === 'status' && args.length === 2) {
  process.stdout.write('example.test\n  ✓ Logged in to example.test account asf (fake gh)\n');
} else if (group === 'pr' && verb === 'list') {
  const { flags, positional } = parse(2, ['--head', '--state', '--limit', '--json'], [], { '-H': '--head', '-s': '--state', '-L': '--limit' });
  const state = flags.get('--state') ?? 'open';
  const json = flags.get('--json');
  if (positional !== undefined || !json || !['open', 'closed', 'merged', 'all'].includes(state)) refuse();
  const head = flags.get('--head');
  const limit = Number(flags.get('--limit') ?? 30);
  const matching = readHost(host())
    .filter((pr) => (head === undefined || pr.headRefName === head) && (state === 'all' || pr.state === state.toUpperCase()))
    .sort((a, b) => b.number - a.number)
    .slice(0, limit);
  print(matching, json);
} else if (group === 'pr' && verb === 'view') {
  const { flags, positional } = parse(2, ['--json']);
  const selector = positional ?? git('rev-parse', '--abbrev-ref', 'HEAD');
  const number = /^\d+$/.test(selector ?? '') ? Number(selector) : Number(/\/pull\/(\d+)/.exec(selector ?? '')?.[1] ?? NaN);
  const prs = readHost(host());
  const pr = Number.isNaN(number)
    // a branch: its open PR first, else its latest
    ? prs.filter((p) => p.headRefName === selector).sort((a, b) => (a.state === 'OPEN') - (b.state === 'OPEN') || a.number - b.number).pop()
    : prs.find((p) => p.number === number);
  if (!pr) fail(Number.isNaN(number) ? `no pull requests found for branch "${selector}"` : `GraphQL: Could not resolve to a PullRequest with the number of ${number}.`);
  if (flags.has('--json')) print(pr, flags.get('--json'));
  else process.stdout.write(`${pr.title} #${pr.number}\n${pr.state}\n${pr.url}\n`);
} else if (group === 'pr' && verb === 'create') {
  const { flags, positional } = parse(2, ['--base', '--head', '--title', '--body', '--body-file'], ['--draft'],
    { '-B': '--base', '-H': '--head', '-t': '--title', '-b': '--body', '-F': '--body-file', '-d': '--draft' });
  if (positional !== undefined || !flags.get('--title') || flags.has('--body') === flags.has('--body-file')) refuse();
  const file = flags.get('--body-file');
  if (file !== undefined && file !== '-' && !fs.existsSync(file)) fail(`open ${file}: no such file or directory`);
  const branch = flags.get('--head') ?? git('rev-parse', '--abbrev-ref', 'HEAD');
  const base = flags.get('--base') ?? 'main';
  const pushed = git('ls-remote', '--heads', 'origin', `refs/heads/${branch}`)?.split(/\s/)[0];
  if (!pushed) fail('aborted: you must first push the current branch to a remote, or use the --head flag');
  const open = readHost(host()).find((p) => p.headRefName === branch && p.state === 'OPEN');
  if (open) fail(`a pull request for branch "${branch}" into branch "${base}" already exists:\n${open.url}`);
  process.stdout.write(`${openPr(host(), branch, flags.get('--title'), pushed).url}\n`);
} else {
  refuse();
}
