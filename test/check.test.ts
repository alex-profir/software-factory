import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Problem, findRefs, runCheck } from '../src/check.ts';
import { findProject } from '../src/store.ts';
import { parseQuestions } from '../src/work.ts';
import { asf, commit, git, makeRepo, makeWorkspace, tmpdir, write } from './helpers.ts';

const SPEC = '# Auth\nprefix: AUTH\n\n### AUTH-012 Reset by email link\ntext\n\n'
  + '### AUTH-013 Reset by SMS · planned → PROJ-124\n\n### AUTH-014 (removed)\n';
const PLAN = '# PROJ-123 Password reset\nstatus: building\nsize: normal\nbranch: feat/PROJ-123-reset\n'
  + 'specs: AUTH-012\napproved: Alex, 2026-11-17\n\n## Tasks\n'
  + '- [x] 1. Token model (AUTH-012)\n- [ ] 2. Email endpoint (AUTH-012)\n';
const REPORT = '# PROJ-123 Password reset\nstatus: done\nspecs: AUTH-012\npr: none\n\n'
  + '## Done\n- email link\n\n## Not done\n';
const GATES = (commit: string) => '# PROJ-123 gates\nresult: pass\ncommit: ' + commit
  + '\ndate: 2026-11-19 10:00\nfailures: 0\n\n## Commands\n- pass · exit 0 · true\n';

/** A minimal valid project: config, one spec, one approved plan. */
function project(root: string, ticketsProject = 'PROJ'): void {
  write(root, 'asf.config.yaml', `version: 1\ntickets:\n  project: ${ticketsProject}\n`);
  write(root, 'specs/auth.md', SPEC);
  write(root, 'work/PROJ-123/plan.md', PLAN);
}

const problem = (p: string, line: number, message: string): Problem => ({ path: p, line, message });

describe('check', () => {
  let root: string;
  beforeEach(() => { root = tmpdir(); });
  const check = () => runCheck(findProject(root));
  const messages = () => check().map((p) => p.message);

  it('a valid project is clean', () => {
    project(root);
    expect(check()).toEqual([]);
  });

  it('an unknown risk is listed', () => {
    project(root);
    write(root, 'work/PROJ-123/plan.md', PLAN.replace('size: normal\n', 'size: normal\nrisk: High\n'));
    expect(check()).toContainEqual(problem('work/PROJ-123/plan.md', 2, 'unknown risk "High"; use low, medium or high'));
  });

  it('a long option label and a misplaced (recommended) are warnings, and check still passes', () => {
    project(root);
    write(root, 'work/K-1/questions.md', '## Q1 · question · open\ntouches:\nblocks:\nWhich way?\n'
      + '1. One two three four five six — x\n2. Fine (recommended) — y\n3. Mid (recommended) here — z\n');
    const r = asf(root, ['check']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim().split('\n')).toEqual([
      'work/K-1/questions.md:5: warning: option label over 5 words',
      'work/K-1/questions.md:7: warning: (recommended) belongs right after the label',
      'ok']);
  });

  it('a from: line must name an item in the same file', () => {
    project(root);
    write(root, 'work/K-1/questions.md', '## Q1 · question · open\ntouches:\nblocks:\nFirst?\n\n'
      + '## Q2 · question · open\ntouches:\nblocks:\nfrom: Q1\nSecond?\n\n'
      + '## Q3 · question · open\ntouches:\nblocks:\nfrom: Q7\nThird?\n');
    expect(parseQuestions(path.join(root, 'work/K-1/questions.md')).map((q) => [q.id, q.from]))
      .toEqual([['Q1', ''], ['Q2', 'Q1'], ['Q3', 'Q7']]);
    expect(asf(root, ['check']).stdout.trim()).toBe('work/K-1/questions.md:15: from: Q7 names no item in this file');
  });

  it('a review record with an unknown verdict is listed', () => {
    project(root);
    write(root, 'work/A-1/review-1.md', '# A-1 review round 1\nverdict: looks fine\ncommit: ' + 'a'.repeat(40) + '\n'
      + 'date: 2026-11-19 00:20\nrisk: low\n\n## Reviewers\n'
      + '- fresh-eyes · sonnet · high · no blocking findings\n## Kept\n## Dropped\n');
    expect(check().filter((p) => p.path.startsWith('work/A-1/'))).toEqual([problem('work/A-1/review-1.md', 2,
      "verdict must be changes requested | no blocking findings (got \"looks fine\")")]);
  });

  it('a surface the config does not define is listed', () => {
    project(root);
    write(root, 'work/PROJ-123/plan.md', PLAN.replace('size: normal\n', 'size: normal\nsurfaces: ui, perf, constructor\n'));
    expect(messages()).toEqual(['surface "perf" is not in review.surfaces',
      'surface "constructor" is not in review.surfaces']);
  });

  it('a duplicate id names the first definition', () => {
    project(root);
    write(root, 'specs/billing.md', '# Billing\nprefix: BILL\n\n### AUTH-012 Stray\n');
    expect(check()).toContainEqual(problem('specs/billing.md', 4, 'AUTH-012 is already defined at specs/auth.md:4'));
  });

  it('missing code paths are listed on the code line', () => {
    project(root);
    write(root, 'specs/auth.md', SPEC.replace('prefix: AUTH\n', 'prefix: AUTH\ncode: src/auth/, gone.py, , tests/missing/,\n'));
    write(root, 'src/auth/x.py', '');
    expect(check()).toEqual([problem('specs/auth.md', 3, 'code path gone.py does not exist'),
      problem('specs/auth.md', 3, 'code path tests/missing/ does not exist')]);
  });

  it('code paths outside the project or unreadable are listed, not raised', () => {
    project(root);
    const long = 'a'.repeat(300);
    write(root, 'specs/auth.md', SPEC.replace('prefix: AUTH\n', `prefix: AUTH\ncode: /etc, ../, ${long}\n`));
    expect(check()).toEqual([problem('specs/auth.md', 3, 'code path /etc is outside the project'),
      problem('specs/auth.md', 3, 'code path ../ is outside the project'),
      problem('specs/auth.md', 3, `code path ${long} could not be checked: File name too long`)]);
  });

  it('an unknown requirement is reported and ticket keys are not', () => {
    project(root);
    write(root, 'work/PROJ-123/plan.md', PLAN + '- [ ] 3. Notify PROJ-777 owners (AUTH-099)\n');
    expect(messages()).toEqual(['AUTH-099 is not defined in any spec']);
  });

  it('a ticket project equal to a spec prefix is reported', () => {
    project(root, 'AUTH');
    expect(messages()).toContain(
      'prefix AUTH is the ticket project key; requirement IDs and ticket keys would be indistinguishable');
  });

  it('a blocked task needs an open item', () => {
    project(root);
    write(root, 'work/PROJ-123/plan.md', PLAN + '- [ ] 3. BLOCKED → Q2: SMS sending (AUTH-013)\n');
    write(root, 'work/PROJ-123/questions.md', '## Q2 · question · answered\ntouches: AUTH-013\nblocks: 3\nSMS?\n');
    expect(messages()).toEqual(['task 3 is blocked on Q2, which is not an open item']);
  });

  it('a not-done item needs a home', () => {
    project(root);
    write(root, 'work/PROJ-123/report.md', '# PROJ-123 Password reset\nstatus: partial\nspecs: AUTH-012\npr: none\n\n'
      + '## Done\n- email link\n\n## Not done\n- AUTH-013 reset by SMS\n');
    expect(check().map((p) => [p.path, p.message])).toEqual([['work/PROJ-123/report.md', 'not-done item has no home']]);
  });

  it('a malformed plan is a problem, not a crash', () => {
    project(root);
    write(root, 'work/PROJ-123/plan.md', 'no heading here\nstatus: flying\n');
    expect(messages()).toContain('unknown status "flying"');
    expect(messages()).toContain('plan has no tasks');
  });

  it('ref finds the definition and whole-word citations', () => {
    makeRepo(root);
    project(root);
    write(root, 'work/PROJ-123/notes.md', 'unrelated AUTH-0120 only\n');
    const p = findProject(root);
    const first = findRefs(p, 'AUTH-012');
    expect(first.definition).toEqual(['specs/auth.md', 4]);
    expect(new Set(first.cites.filter((c) => !c.startsWith('commit ')).map((c) => c.split(':')[0])))
      .toEqual(new Set(['work/PROJ-123/plan.md']));
    commit(root, 'Add AUTH-012 reset');
    write(root, 'work/PROJ-123/notes.md', 'unrelated AUTH-0120 only\nmore\n');
    commit(root, 'Touch AUTH-0120');
    const commits = findRefs(p, 'AUTH-012').cites.filter((c) => c.startsWith('commit '));
    expect(commits.map((c) => c.split(' ').slice(2).join(' '))).toEqual(['Add AUTH-012 reset']);
  });
});

describe('finished work (CHK-030): done work on its own branch, with a gate pass at the tested commit', () => {
  let root: string;
  let gated: string;
  beforeEach(() => {
    root = makeRepo(tmpdir());
    project(root);
    commit(root, 'project');
    git(root, 'switch', '-c', 'feat/PROJ-123-reset');
    write(root, 'work/PROJ-123/plan.md', PLAN.replace('status: building', 'status: done'));
    write(root, 'work/PROJ-123/report.md', REPORT);
    gated = git(root, 'rev-parse', 'HEAD');
    write(root, 'work/PROJ-123/gates.md', GATES(gated));
    commit(root, 'finish');
  });
  const messages = (dir = root) => runCheck(findProject(dir)).map((p) => p.message);

  it('a code commit after the gate makes done work stale', () => {
    write(root, 'app.py', 'x = 1\n');
    commit(root, 'change code');
    expect(messages()).toEqual([`status is done but stale: app.py changed since ${gated.slice(0, 7)}; run asf gate PROJ-123`]);
  });

  it('a work folder commit after the gate keeps the pass fresh', () => {
    write(root, 'work/PROJ-123/report.md', REPORT + '\n## Assumed\n- none\n');
    commit(root, 'report');
    expect(messages()).toEqual([]);
  });

  it('a shallow clone without the tested commit reports nothing', () => {
    const clone = path.join(root, 'clone');
    git(root, 'clone', '-q', '--depth', '1', '--branch', 'feat/PROJ-123-reset', 'file://' + root, clone);
    expect(messages(clone)).toEqual([]);
  });

  it('done work on another branch is not gate-checked', () => {
    write(root, 'app.py', 'x = 1\n');
    commit(root, 'change code');
    git(root, 'switch', 'main');
    git(root, 'merge', '--squash', 'feat/PROJ-123-reset');
    commit(root, 'merge');
    expect(messages()).toEqual([]);
  });
});

describe('check with specs off', () => {
  let root: string;
  beforeEach(() => {
    root = tmpdir();
    write(root, 'asf.config.yaml', 'version: 1\nspecs:\n  enabled: false\n');
  });
  const plan = (doneMeans: string, header = '') => '# add-csv Add CSV export\nstatus: building\nsize: small\n'
    + 'branch: feat/add-csv\nticket: none\nspecs: \n' + header + '\n## Done means\n' + doneMeans + '\n## Tasks\n- [ ] 1. Do it\n';
  const check = () => runCheck(findProject(root));

  it('an outcome without a leading dash counts', () => {
    write(root, 'work/add-csv/plan.md', plan('the export downloads as CSV\n'));
    expect(check()).toEqual([]);
  });

  it('a plan with nothing under Done means is listed', () => {
    write(root, 'work/add-csv/plan.md', plan(''));
    expect(check()).toEqual([problem('work/add-csv/plan.md', 0, 'plan has nothing under "## Done means"')]);
  });

  it('a requirement ID on the specs: line is listed', () => {
    write(root, 'work/add-csv/plan.md', plan('the export downloads as CSV\n').replace('specs: \n', 'specs: AUTH-012\n'));
    expect(check()).toEqual([problem('work/add-csv/plan.md', 2, 'specs are off; the specs: line must be empty')]);
  });
});

describe('check of work moved whole', () => {
  let root: string;
  beforeEach(() => {
    root = tmpdir();
    project(root);
    write(root, 'work/PROJ-123/questions.md', '## Q1 · question · answered\ntouches: AUTH-012\nblocks: 2\n'
      + 'Keep reset here?\nanswer: moved all → PROJ-200 — Alex, 2026-11-20\n');
  });

  it('a building plan whose work moved whole is listed', () => {
    expect(runCheck(findProject(root))).toEqual([problem('work/PROJ-123/plan.md', 2,
      'status is building but Q1 moved the whole work to PROJ-200; it must be draft or parked')]);
  });

  it('a parked plan whose work moved whole is clean', () => {
    write(root, 'work/PROJ-123/plan.md', PLAN.replace('status: building', 'status: parked'));
    expect(runCheck(findProject(root))).toEqual([]);
  });
});

describe('check of a workspace project', () => {
  let tmp: string;
  let home: string;
  const env = () => ({ ASF_HOME: home });
  const plan = (key: string, repo = '') => `# ${key} Title\nstatus: draft\nsize: small\nbranch: feat/${key}\n`
    + `ticket: none\nspecs: ${repo ? `\nrepo: ${repo}` : ''}\n\n## Done means\n- done\n\n## Tasks\n- [ ] 1. Do it\n`;

  beforeEach(() => {
    tmp = tmpdir();
    home = path.join(tmp, 'home');
  });

  it('a plan with no repo: line is listed; a plan naming a repo is not', () => {
    const { ws, dir } = makeWorkspace(tmp, home);
    write(dir, 'work/W-1/plan.md', plan('W-1'));
    write(dir, 'work/GH-7/plan.md', plan('GH-7', 'api'));
    const r = asf(ws, ['check'], env());
    expect(r.stdout).toBe(`${dir}/work/W-1/plan.md:2: plan has no repo: line; this project has several repos (web, api)\n`);
    expect(r.code).toBe(1);
  });

  it('a code path must name its repo, and is checked in that repo', () => {
    const { ws, api, dir } = makeWorkspace(tmp, home);
    write(api, 'src/a.ts', '');
    write(dir, 'specs/media.md', '# Media\nprefix: MED\ncode: src/media.ts, api:src/a.ts\n');
    const r = asf(ws, ['check'], env());
    expect(r.stdout).toBe(`${dir}/specs/media.md:3: code path src/media.ts does not name its repo; write <repo>:src/media.ts\n`);
    expect(r.code).toBe(1);
  });

  it('two repos with the same ticket prefix on one provider are listed', () => {
    const { ws, dir } = makeWorkspace(tmp, home, 'tickets:\n  provider: github\n  project: GH\n');
    const r = asf(ws, ['check'], env());
    expect(r.stdout).toBe(`${dir}/config.yaml:0: repos web and api both use ticket prefix GH on github; give each repo its own\n`);
    expect(r.code).toBe(1);
  });

  it('check in a repo reports a problem in another repo\'s entry', () => {
    const { web, dir } = makeWorkspace(tmp, home);
    fs.appendFileSync(path.join(dir, 'config.yaml'), '    specs:\n      enabled: false\n'); // under repos.api
    const r = asf(web, ['check'], env());
    expect(r.stdout).toBe(`${dir}/config.yaml:0: repos.api.specs cannot be set per repo; set it for the project\n`);
    expect(r.code).toBe(1);
  });

  it('a workspace that overlaps another project\'s is listed', () => {
    const { ws, dir } = makeWorkspace(tmp, home);
    write(home, 'projects/other/config.yaml', `version: 1\nworkspace: ${ws}/web\n`);
    const r = asf(ws, ['check'], env());
    expect(r.stdout).toBe(`${dir}/config.yaml:0: workspace ${ws} overlaps the workspace of project other (${ws}/web); `
      + 'a folder belongs to one project\n');
    expect(r.code).toBe(1);
  });
});
