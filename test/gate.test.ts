import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { asf, commit, git, makeRepo, tmpdir, write } from './helpers.ts';

const PLAN = '# K-1 Thing\nstatus: review\nsize: normal\nbranch: feat/K-1-x\nspecs: none\n\n## Tasks\n- [x] 1. Do it\n';

describe('gate', () => {
  let root: string;
  beforeEach(() => { root = makeRepo(tmpdir()); });

  /** main carries `final` as gates.final; the work branch carries the plan. */
  function branch(...final: string[]): void {
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final:\n' + final.map((c) => `    - "${c}"\n`).join(''));
    commit(root, 'config');
    git(root, 'switch', '-c', 'feat/K-1-x');
    write(root, 'work/K-1/plan.md', PLAN);
    commit(root, 'plan');
  }
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  it("the base config's final gates run, not the branch's", () => {
    branch('test -f ok.txt');
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final:\n    - "true"\n');
    commit(root, 'loosen');
    const r = asf(root, ['gate', 'K-1']);
    expect(r.code).toBe(1);
    const md = read('work/K-1/gates.md');
    expect(md).toContain('result: fail\n');
    expect(md).toContain('- fail · exit 1 · test -f ok.txt\n');
    expect(git(root, 'log', '-1', '--format=%s')).toBe('K-1: gate fail');
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it('empty final gates are recorded as none, not as a pass, and still let the work finish', () => {
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final: []\n');
    commit(root, 'config');
    git(root, 'switch', '-c', 'feat/K-1-x');
    write(root, 'work/K-1/plan.md', PLAN);
    commit(root, 'plan');
    const head = git(root, 'rev-parse', '--short=7', 'HEAD');
    const r = asf(root, ['gate', 'K-1']);
    expect([r.code, r.stdout]).toEqual([0,
      `gate: nothing was checked on ${head}, because gates.final is empty in the base config\n`]);
    expect(read('work/K-1/gates.md')).toContain('result: none\n');
    const status = asf(root, ['gate', 'K-1', '--status']);
    expect([status.code, status.stdout]).toEqual([0, `nothing was checked: gates.final is empty (recorded on ${head})\n`]);
  });

  it('a key that would leave the work folder is refused', () => {
    write(root, 'asf.config.yaml', 'version: 1\n');
    const r = asf(root, ['where', '../../etc']);
    expect([r.code, r.stdout, r.stderr.split('\n')[0]]).toEqual([2, '', 'asf: ../../etc is not a work key']);
  });

  it('the ignored local file cannot loosen the final gates', () => {
    branch('test -f ok.txt');
    write(root, '.git/info/exclude', 'asf.config.local.yaml\n');
    write(root, 'asf.config.local.yaml', 'gates:\n  final:\n    - "true"\n');
    expect(asf(root, ['gate', 'K-1']).code).toBe(1);
    expect(read('work/K-1/gates.md')).toContain('- fail · exit 1 · test -f ok.txt\n');
    expect(asf(root, ['check']).stdout).toContain(
      'asf.config.local.yaml:0: warning: gates.final is ignored here; only asf.config.yaml sets it\n');
  });

  it('the ignored local file cannot point the gate at a looser branch', () => {
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final:\n    - "true"\n');
    commit(root, 'loose config');
    git(root, 'branch', 'loose');
    branch('test -f ok.txt');
    write(root, '.git/info/exclude', 'asf.config.local.yaml\n');
    write(root, 'asf.config.local.yaml', 'git:\n  base: loose\n');
    expect(asf(root, ['gate', 'K-1']).code).toBe(1);
    expect(read('work/K-1/gates.md')).toContain(`base: main @ ${git(root, 'rev-parse', '--short', 'main')}\n`);
  });

  it('a gate past its time limit fails, and what it left in the background is stopped', () => {
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  timeout_min: 0.01\n  final:\n    - "sleep 30 & echo $! > .git/pid"\n');
    commit(root, 'config');
    git(root, 'switch', '-c', 'feat/K-1-x');
    write(root, 'work/K-1/plan.md', PLAN);
    commit(root, 'plan');
    expect(asf(root, ['gate', 'K-1']).code).toBe(1); // the shell exits 0 at once; the sleep holds its output open
    expect(read('work/K-1/gates.md')).toContain('- fail · timed out after 0.01 min · sleep 30 & echo $! > .git/pid\n');
    expect(() => process.kill(Number(read('.git/pid')), 0)).toThrow('ESRCH');
  });

  it('a branch that names itself as git.base is refused', () => {
    branch('test -f ok.txt');
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  base: feat/K-1-x\ngates:\n  final:\n    - "true"\n');
    commit(root, 'base on itself');
    const r = asf(root, ['gate', 'K-1']);
    expect(r.code).toBe(2);
    expect(fs.existsSync(path.join(root, 'work/K-1/gates.md'))).toBe(false);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('base on itself');
  });

  it('a scalar gates.final in the base config is refused', () => {
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final: "true"\n');
    commit(root, 'config');
    git(root, 'switch', '-c', 'feat/K-1-x');
    write(root, 'work/K-1/plan.md', PLAN);
    commit(root, 'plan');
    const r = asf(root, ['gate', 'K-1']);
    expect([r.code, r.stderr]).toEqual([2,
      "asf: gate refused: gates.final in the base config must be a list of commands (got \"true\")\n"]);
  });

  it('a local base branch behind origin is read from origin', () => {
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final:\n    - "true"\n');
    commit(root, 'config');
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final:\n    - "false"\n');
    commit(root, 'tighten'); // pushed by a teammate: only origin/main has it
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'reset', '-q', '--hard', 'HEAD~1');
    git(root, 'switch', '-c', 'feat/K-1-x', 'origin/main');
    write(root, 'work/K-1/plan.md', PLAN);
    commit(root, 'plan');
    const r = asf(root, ['gate', 'K-1']);
    expect(r.code).toBe(1);
    const md = read('work/K-1/gates.md');
    expect(md).toContain('- fail · exit 1 · false\n');
    expect(md).toContain(`base: origin/main @ ${git(root, 'rev-parse', '--short', 'origin/main')}\n`);
  });

  it('a gate that leaves an untracked file fails and names it', () => {
    branch('touch ok.txt', 'test -f ok.txt');
    const r = asf(root, ['gate', 'K-1']);
    expect(r.code).toBe(1);
    const md = read('work/K-1/gates.md');
    expect(md).toContain('- pass · exit 0 · test -f ok.txt\n');
    expect(md).toContain('- fail · left files · ok.txt\n');
  });

  it('untracked files alone are refused as untracked, with no advice to stash them', () => {
    branch('true');
    write(root, 'notes.md', 'mine\n');
    write(root, 'work/K-1/handoff.md', 'the work folder does not count\n');
    const r = asf(root, ['gate', 'K-1']);
    expect([r.code, r.stderr]).toEqual([2, 'asf: gate refused: untracked files outside work/K-1: notes.md; commit the ones '
      + 'this work made, and if the rest are not part of it, move the branch to a worktree: the gate tests commits\n']);
  });

  it('a tracked change beside an untracked file is refused as uncommitted changes', () => {
    branch('true');
    write(root, 'notes.md', 'mine\n');
    write(root, 'asf.config.yaml', 'version: 1\n');
    const r = asf(root, ['gate', 'K-1']);
    expect([r.code, r.stderr]).toEqual([2, 'asf: gate refused: uncommitted changes outside work/K-1: asf.config.yaml, notes.md; '
      + 'commit them, or stash them with git stash -u, first: the gate tests commits\n']);
  });

  it('gates.log is committed even when logs are ignored', () => {
    branch('test -f ok.txt');
    write(root, '.gitignore', '*.log\n');
    commit(root, 'ignore logs');
    write(root, 'ok.txt', 'x');
    commit(root, 'ok');
    const r = asf(root, ['gate', 'K-1']);
    expect(r.code).toBe(0);
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').split('\n'))
      .toEqual(['work/K-1/gates.log', 'work/K-1/gates.md']);
  });

  it('a failed commit is refused and leaves no record', () => {
    branch('touch .git/index.lock'); // the commands pass, then git add cannot take the lock
    const r = asf(root, ['gate', 'K-1']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('could not commit the gate record');
    expect(fs.existsSync(path.join(root, 'work/K-1/gates.md'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'work/K-1/gates.log'))).toBe(false);
    const s = asf(root, ['gate', 'K-1', '--status']);
    expect([s.code, s.stdout]).toEqual([1, 'no gate has run\n']);
  });
});
