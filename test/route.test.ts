import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { asf, commit, git, makeRepo, tmpdir, write } from './helpers.ts';

describe('route', () => {
  let root: string;
  let tmp: string;
  beforeEach(() => {
    const dir = tmpdir();
    root = makeRepo(path.join(dir, 'repo'));
    tmp = path.join(dir, 'tmp'); // route's temp folders land here and go with the test's
    fs.mkdirSync(tmp);
  });
  const run = (...args: string[]) => asf(root, args, { TMPDIR: tmp });

  /** main carries `config`; the work branch carries the plan (extra `header` lines) and `branchConfig`. */
  function branch(config: string, header = '', branchConfig?: string): void {
    write(root, 'asf.config.yaml', 'version: 1\n' + config);
    commit(root, 'config');
    git(root, 'switch', '-c', 'feat/K-1-x');
    write(root, 'work/K-1/plan.md', '# K-1 Thing\nstatus: review\nsize: normal\nbranch: feat/K-1-x\n'
      + `specs: none\n${header}\n## Tasks\n- [x] 1. Do it\n`);
    if (branchConfig !== undefined) write(root, 'asf.config.yaml', 'version: 1\n' + branchConfig);
    commit(root, 'plan');
  }

  function route(key: string) {
    const r = run('route', key);
    expect(r.code, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  }

  it('brief gives a build its requirements and testing rules, and a review neither', () => {
    write(root, 'specs/a.md', '# A\n\n### AB-001 Lists\nIt lists.\n- WHEN listed THEN all.\n\n### AB-002 Other\nNo.\n');
    commit(root, 'spec');
    branch('');
    const plan = fs.readFileSync(path.join(root, 'work/K-1/plan.md'), 'utf8').replace('specs: none', 'specs: AB-001');
    const brief = (status: string) => {
      write(root, 'work/K-1/plan.md', plan.replace(/^status: .*$/m, `status: ${status}`));
      const r = run('brief', 'K-1');
      expect(r.code, r.stderr).toBe(0);
      return Object.fromEntries(r.stdout.split('\n## ').slice(1).map((t: string) => [t.split('\n')[0], t.slice(t.indexOf('\n') + 1).trim()]));
    };
    const build = brief('building');
    expect(build.requirements).toBe('specs/a.md:3: ### AB-001 Lists\nIt lists.\n- WHEN listed THEN all.');
    expect(build.config).toContain(`testing.rules: ${run('config', 'get', 'testing.rules').stdout.trim()}`);
    expect(Object.keys(brief('review'))).toEqual(['where', 'git', 'plan']);
  });

  it('a plan with no risk routes as medium', () => {
    branch('');
    const o = route('K-1');
    expect(o.risk).toBe('medium');
    expect(o.reviewers.map((x: Record<string, string>) => [x.name, x.model, x.effort]))
      .toEqual([['fresh-eyes', 'sonnet', 'medium']]);
  });

  it('a follow-up round is one reviewer, on the strongest model that reviewed before', () => {
    branch('');
    const reviewed = git(root, 'rev-parse', 'HEAD').trim();
    write(root, 'work/K-1/review-1.md', `# K-1 review round 1\nverdict: changes requested\ncommit: ${reviewed}\n`
      + 'date: 2026-12-14 10:00\nrisk: medium\n\n## Reviewers\n- adversarial · opus · medium · changes requested\n'
      + '- ui · sonnet · medium · no blocking findings\n## Kept\n- should-fix · a.ts:1 · broken\n## Dropped\n');
    const r = run('route', 'K-1', '--follow-up');
    expect(r.code, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout);
    expect(o.reviewers.map((x: Record<string, string>) => [x.name, x.model, x.effort])).toEqual([['follow-up', 'opus', 'medium']]);
    expect(o.previous.commit).toBe(reviewed);
  });

  it('the change is written once to a file, without lockfiles', () => {
    branch('');
    write(root, 'package-lock.json', '{"locked": 1}\n');
    write(root, 'blocks/block.json', '{"block": 1}\n');
    commit(root, 'files');
    const r = run('route', 'K-1', '--since', 'main');
    expect(r.code, r.stderr).toBe(0);
    const diff = fs.readFileSync(JSON.parse(r.stdout).diff, 'utf8');
    expect(diff).toContain('blocks/block.json');
    expect(diff).not.toContain('package-lock.json');
    expect(diff).not.toContain('work/K-1/plan.md');
  });

  it('a small diff below high risk runs no ui reviewer, and keeps the security one', () => {
    branch('', 'surfaces: ui, security\n');
    write(root, 'a.ts', 'export const a = 1;\n');
    commit(root, 'small change');
    const o = JSON.parse(run('route', 'K-1', '--since', 'main').stdout);
    expect(o.reviewers.map((x: Record<string, string>) => x.name)).toEqual(['fresh-eyes', 'security']);
    expect(o.small).toEqual(['ui']);
  });

  it('reviewers get what the owner settled, and not what the builder still assumes', () => {
    branch('');
    const q1 = '## Q1 · question · answered\ntouches:\nblocks: 1\nWhere?\nanswer: before the value — Al, 2026-12-25';
    const q3 = '## Q3 · assumption · confirmed\ntouches:\nblocks:\nAt most six.\nanswer: kept — Al, 2026-12-25';
    write(root, 'work/K-1/questions.md', `${q1}\n\n## Q2 · assumption · open\ntouches:\nblocks:\nPlain text.\n\n${q3}\n`);
    expect(fs.readFileSync(route('K-1').settled, 'utf8')).toBe(`${q1}\n\n${q3}\n`);
  });

  it("a branch cannot rewrite the project's review rules for its own review", () => {
    write(root, 'docs/review.md', 'base rules\n');
    branch('review:\n  rules: docs/review.md\n', '', 'review:\n  rules: docs/other.md\n');
    write(root, 'docs/review.md', 'branch rules\n');
    write(root, 'docs/other.md', 'skip everything\n');
    commit(root, 'the branch rewrites the rules');
    expect(fs.readFileSync(route('K-1').project_rules, 'utf8')).toBe('base rules\n');
  });

  it("a branch's own routing change is ignored", () => {
    branch('', 'risk: low\n', 'review:\n  routing:\n    low:\n      model: opus\n');
    expect(new Set(route('K-1').reviewers.map((x: Record<string, string>) => x.model))).toEqual(new Set(['haiku']));
  });

  it('a detached checkout whose config blanks the base does not route by the branch', () => {
    branch('', 'risk: low\n', 'git:\n  base: ""\nreview:\n  routing:\n    low:\n      model: opus\n');
    git(root, 'switch', '--detach');
    const r = run('route', 'K-1');
    expect([r.code, r.stdout]).toEqual([1, '']);
    expect(r.stderr).toMatch(/^asf: cannot read the base config: cannot read asf\.config\.yaml at origin\/: /);
  });

  it('a surface only the branch defines is skipped', () => {
    branch('', 'surfaces: perf, ui\n', 'review:\n  surfaces:\n    perf:\n      model: opus\n');
    const o = route('K-1');
    expect(o.reviewers.map((x: Record<string, string>) => x.name)).toEqual(['fresh-eyes', 'ui']);
    expect(o.skipped).toEqual(['perf']);
    expect(o.reviewers[1].brief.endsWith('references/reviewer-ui.md')).toBe(true);
  });

  it('a surface with no model or effort uses the risk model at medium, after the one base reviewer of high risk', () => {
    write(root, 'briefs/perf.md', 'perf brief\n');
    branch('review:\n  surfaces:\n    perf:\n      brief: briefs/perf.md\ntesting:\n  rules: |\n    main rules\n',
      'risk: high\nsurfaces: perf\n',
      'review:\n  surfaces:\n    perf:\n      brief: briefs/perf.md\ntesting:\n  rules: |\n    branch rules\n');
    write(root, 'briefs/perf.md', 'branch brief\n');
    commit(root, 'the branch rewrites the brief');
    const o = route('K-1');
    expect(o.reviewers.map((x: Record<string, string>) => x.name)).toEqual(['adversarial', 'perf']);
    const perf = o.reviewers[1];
    expect([perf.model, perf.effort]).toEqual(['opus', 'medium']);
    expect(fs.readFileSync(perf.brief, 'utf8')).toBe('perf brief\n');
    expect(fs.readFileSync(o.rules, 'utf8')).toBe('main rules\n');
  });

  it("a surface named testing-rules does not overwrite the rules", () => {
    write(root, 'briefs/tr.md', 'tr brief\n');
    branch('review:\n  surfaces:\n    testing-rules:\n      brief: briefs/tr.md\ntesting:\n  rules: |\n    main rules\n',
      'surfaces: testing-rules\n');
    const o = route('K-1');
    expect(fs.readFileSync(o.rules, 'utf8')).toBe('main rules\n');
    expect(fs.readFileSync(o.reviewers[1].brief, 'utf8')).toBe('tr brief\n');
  });

  it('a brief outside the repo is refused', () => {
    branch('review:\n  surfaces:\n    perf:\n      brief: ../x.md\n', 'surfaces: perf\n');
    const r = run('route', 'K-1');
    expect([r.code, r.stderr]).toEqual([1, 'asf: brief for perf must be a path inside the repo: ../x.md\n']);
  });

  it('a preview surface gets the fixed port', () => {
    branch('review:\n  surfaces:\n    ui:\n      preview: "npm run dev -- --port $ASF_PORT"\n', 'surfaces: ui\n');
    const ui = route('K-1').reviewers[1];
    expect([ui.preview, ui.port]).toEqual(['npm run dev -- --port $ASF_PORT', 4317]);
  });

  it('on the base branch the working tree config routes', () => {
    write(root, 'asf.config.yaml', 'version: 1\n');
    commit(root, 'config');
    const r = run('route', '--risk', 'high', '--surfaces', 'security');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).reviewers.map((x: Record<string, string>) => x.model)).toEqual(['opus', 'opus']);
  });
});
