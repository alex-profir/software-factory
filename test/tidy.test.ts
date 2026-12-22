import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localBranches } from '../src/git.ts';
import { findProject } from '../src/store.ts';
import { type Action, applyTidy, planTidy } from '../src/tidy.ts';
import { asf, commit, fakeGh, git, makeRepo, tmpdir, write } from './helpers.ts';

const PLAN = '# A-1 Work\nstatus: done\nsize: small\nbranch: feat/A-1-x\nticket: none\nspecs: \n\n'
  + '## Done means\n- it works\n\n## Tasks\n- [x] 1. Do it\n';
const REPORT = '# A-1 Work\nstatus: done\nspecs: \npr: none\n\n## Done\n- it works\n';
const NOT_REACHED: Action[] = [{ kind: 'keep', target: '.', reason: 'the git host could not be reached; nothing was cleaned' }];
const action = (kind: Action['kind'], target: string, reason: string): Action => ({ kind, target, reason });

describe('tidy', () => {
  let tmp: string;
  let root: string;
  const gh = (states: Record<string, unknown>, heads: Record<string, string> = {}) => {
    vi.stubEnv('FAKE_GH_STATES', JSON.stringify(states));
    vi.stubEnv('FAKE_GH_HEADS', JSON.stringify(heads));
  };
  const project = () => findProject(root);
  const quiet = () => undefined;

  beforeEach(() => {
    tmp = tmpdir();
    fakeGh(tmp);
    root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  provider: github\n');
    write(root, 'work/A-1/plan.md', PLAN);
    write(root, 'work/A-1/report.md', REPORT);
    commit(root, 'Work A-1 merged');
    gh({ 'feat/A-1-x': 'MERGED' });
  });

  const worktree = () => {
    const wt = path.join(tmp, 'wt', 'A-1');
    git(root, 'worktree', 'add', '-b', 'feat/A-1-x', wt);
    return wt;
  };

  it('merged and settled work is collapsed to its report', () => {
    const actions = planTidy(project());
    applyTidy(project(), actions, undefined, quiet);
    expect(actions).toContainEqual(action('collapse', 'work/A-1', 'PR merged'));
    expect(fs.readFileSync(path.join(root, 'work/done/A-1.md'), 'utf8')).toBe(REPORT);
    expect(fs.existsSync(path.join(root, 'work/A-1'))).toBe(false);
  });

  it('work with an unconfirmed assumption is kept', () => {
    write(root, 'work/A-1/questions.md', '## Q1 · assumption · open\ntouches: \nblocks: \nUse UTC?\n');
    commit(root, 'Assume');
    expect(planTidy(project()).filter((a) => a.target === 'work/A-1')).toEqual([action('keep', 'work/A-1', '1 unsettled items')]);
  });

  it('a worktree with uncommitted changes is kept', () => {
    const wt = worktree();
    write(wt, 'scratch.txt', 'half done\n');
    expect(planTidy(project())).toContainEqual(action('keep', wt, 'uncommitted changes'));
    expect(fs.existsSync(wt)).toBe(true);
  });

  it('a branch with a newer open PR is kept though an older one merged', () => {
    gh({ 'feat/A-1-x': ['MERGED', 'OPEN'] });
    const wt = worktree();
    const actions = planTidy(project());
    expect(actions).toContainEqual(action('keep', wt, 'PR not merged'));
    expect(actions.map((a) => a.kind)).not.toContain('delete_branch');
  });

  it('a squash-merged branch is deleted only when its tip is the merged PR head', () => {
    git(root, 'switch', '-c', 'feat/A-1-x');
    write(root, 'feature.txt', 'work\n');
    commit(root, 'Feature');
    const tip = git(root, 'rev-parse', 'HEAD');
    git(root, 'switch', 'main'); // the squash commit on main is a different commit: the tip is not merged in git
    for (const [heads, gone] of [[{ 'feat/A-1-x': '0'.repeat(40) }, false], [{ 'feat/A-1-x': tip }, true]] as const) {
      gh({ 'feat/A-1-x': 'MERGED' }, heads);
      const actions = planTidy(project());
      expect(actions).toContainEqual(action('delete_branch', 'feat/A-1-x', 'PR merged'));
      applyTidy(project(), actions, undefined, quiet);
      expect(!localBranches(root).includes('feat/A-1-x')).toBe(gone);
    }
  });

  it('apply acts only on the targets the owner approved', () => {
    git(root, 'branch', 'feat/B-1-y');
    gh({ 'feat/A-1-x': 'MERGED', 'feat/B-1-y': 'MERGED' });
    const actions = planTidy(project());
    expect(actions).toContainEqual(action('delete_branch', 'feat/B-1-y', 'PR merged'));
    applyTidy(project(), actions, ['work/A-1'], quiet);
    expect(fs.existsSync(path.join(root, 'work/A-1'))).toBe(false);
    expect(localBranches(root)).toContain('feat/B-1-y');
  });

  it('nothing is cleaned when the host cannot be reached', () => {
    worktree();
    gh({ 'feat/A-1-x': 'ERROR' });
    expect(planTidy(project())).toEqual(NOT_REACHED);
  });

  it('apply says why it cleaned nothing when the host cannot be reached', () => {
    gh({ 'feat/A-1-x': 'ERROR' });
    const r = asf(root, ['tidy', '--apply', 'work/A-1']);
    expect([r.code, r.stdout, r.stderr]).toEqual([1, '',
      'asf: tidy refused: the git host could not be reached; nothing was cleaned\n']);
    expect(fs.existsSync(path.join(root, 'work/A-1'))).toBe(true);
  });
});
