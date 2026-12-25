import { expect, test } from 'vitest';
import { mergePr } from '../scripts/replay/host.ts';
import { mergeLine, mergeSummary } from '../src/merge/merge.ts';
import { claudeArgs } from '../src/session.ts';
import { findProject } from '../src/store.ts';
import { commit, git, write } from './helpers.ts';
import { BRANCH, config, decide, finished, gate, mainFiles, pr, t } from './merge-project.ts';

test('auto squashes the checked commit into the base and records it', async () => {
  await finished();
  const head = git(t.root, 'rev-parse', 'HEAD');
  const r = await decide();
  expect(mergeLine(r)).toBe(`merged ${head.slice(0, 7)}`);
  expect([r.risk, r.costUsd, pr().state, pr().headRefOid]).toEqual(['medium', 0.25, 'MERGED', head]);
  expect(mainFiles()).toContain('new.ts');
  expect(git(t.origin, 'rev-list', '--count', 'main')).toBe('3'); // one commit for the whole branch
  expect(mergeSummary(findProject(t.root), t.opts.env)).toEqual([`A-1: merged ${head.slice(0, 7)} | merged by asf`]);
});

test('the rating session can only read, and is not shown the plan', async () => {
  await finished();
  await decide();
  expect(claudeArgs(t.specs[0], null).join(' ')).toContain('--model opus --effort medium');
  // `user`: neither the settings nor the CLAUDE.md of the branch it rates
  expect(claudeArgs(t.specs[0], null).slice(-5)).toEqual(['--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--setting-sources', 'user']);
  expect(t.specs[0].prompt).toContain('work/A-1/ is not to be read');
});

test('report says what it would do, and merges nothing', async () => {
  await finished(config('report'));
  const r = await decide();
  expect(mergeLine(r)).toBe(`would merge ${git(t.root, 'rev-parse', '--short=7', 'HEAD')}`);
  expect(pr().state).toBe('OPEN');
  mergePr(t.host, 1, r.commit);
  expect(mergeSummary(findProject(t.root), t.opts.env)[0]).toMatch(/ \| you merged it as it was$/);
});

test('a branch that turns auto on for itself changes nothing', async () => {
  await finished(config('person'), { 'asf.config.yaml': config('auto') });
  expect(mergeLine(await decide())).toBe('gates.merge is person: the owner merges');
  expect([pr().state, t.specs.length]).toEqual(['OPEN', 0]);
});

test("work that touches CI, a migration or the project's own owner_paths is left without being rated", async () => {
  await finished(config('auto', '  owner_paths: ["src/billing/**"]\n'),
    { '.github/workflows/ci.yml': 'on: push\n', 'db/migrate/1_add.rb': 'x\n', 'src/billing/vat.ts': 'export {};\n', 'src/other.ts': 'export {};\n' });
  expect((await decide()).reasons).toEqual(['only the owner merges changes to .github/workflows/ci.yml, db/migrate/1_add.rb, src/billing/vat.ts']);
  expect(t.specs.length).toBe(0);
});

test('code committed after the review is named, though the gates passed on it', async () => {
  await finished();
  write(t.root, 'late.ts', 'export {};\n');
  commit(t.root, 'One more thing');
  await gate();
  git(t.root, 'push', '-q', 'origin', BRANCH);
  expect((await decide()).reasons).toEqual(['changed after the last review: late.ts']);
});

test('a rating session that gives no rating leaves it to the owner', async () => {
  await finished();
  t.rating = 'I could not read the diff.';
  expect((await decide()).reasons).toEqual(['the finished diff was not rated']);
  expect(pr().state).toBe('OPEN');
});
