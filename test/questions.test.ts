import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { readInbox } from '../src/inbox.ts';
import { gather } from '../src/questions.ts';
import { runsDir } from '../src/status.ts';
import { findProject } from '../src/store.ts';
import { asf, commit, git, makeRepo, tmpdir, write } from './helpers.ts';

const plan = (key: string, branch: string) =>
  `# ${key} Work\nstatus: building\nsize: normal\nbranch: ${branch}\n\n## Tasks\n- [ ] 1. One\n`;
const item = (qid: string, kind: string, status: string, blocks = '') =>
  `## ${qid} · ${kind} · ${status}\ntouches:\nblocks: ${blocks}\nWhat now?\n\n`;

describe('questions', () => {
  let tmp: string;
  let root: string;
  beforeEach(() => {
    tmp = tmpdir();
    root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\n');
    commit(root, 'Add config');
  });
  const found = () => gather(findProject(root));

  it('the most blocking question comes first and assumptions last', () => {
    write(root, 'work/A-1/questions.md', item('Q1', 'assumption', 'open') + item('Q2', 'question', 'open', '2'));
    write(root, 'work/B-2/questions.md', item('Q1', 'question', 'open', '3, 4') + item('Q2', 'question', 'answered'));
    expect(found().map((i) => [i.key, i.question.id])).toEqual([['B-2', 'Q1'], ['A-1', 'Q2'], ['A-1', 'Q1']]);
  });

  it('items on another worktree and on an unchecked branch are found', () => {
    for (const key of ['A-1', 'B-2']) {
      git(root, 'checkout', '-b', 'feat/' + key);
      write(root, `work/${key}/plan.md`, plan(key, 'feat/' + key));
      write(root, `work/${key}/questions.md`, item('Q1', 'question', 'open'));
      commit(root, 'Work ' + key);
      git(root, 'checkout', 'main');
    }
    git(root, 'worktree', 'add', path.join(tmp, 'a-1'), 'feat/A-1');
    expect(new Set(found().map((i) => JSON.stringify([i.key, i.checkedOut, i.location, i.question.path])))).toEqual(new Set([
      JSON.stringify(['A-1', true, path.join(tmp, 'a-1'), path.join(tmp, 'a-1', 'work/A-1/questions.md')]),
      JSON.stringify(['B-2', false, 'branch:feat/B-2', 'branch:feat/B-2:work/B-2/questions.md'])]));
  });

  it('a tag named like a branch does not hide the branch', () => {
    git(root, 'checkout', '-b', 'feat/A-1');
    write(root, 'work/A-1/plan.md', plan('A-1', 'feat/A-1'));
    write(root, 'work/A-1/questions.md', item('Q1', 'question', 'open'));
    commit(root, 'Work A-1');
    git(root, 'checkout', 'main');
    git(root, 'tag', 'feat/A-1'); // on main, which has no work
    expect(found().map((i) => [i.key, i.question.id, i.location])).toEqual([['A-1', 'Q1', 'branch:feat/A-1']]);
  });

  it('an item answered on main is not listed while the old branch copy is open', () => {
    git(root, 'checkout', '-b', 'feat/A-1');
    write(root, 'work/A-1/plan.md', plan('A-1', 'feat/A-1'));
    write(root, 'work/A-1/questions.md', item('Q1', 'question', 'open') + item('Q2', 'question', 'open'));
    commit(root, 'Work A-1');
    git(root, 'checkout', 'main');
    write(root, 'work/A-1/plan.md', plan('A-1', 'feat/A-1'));
    write(root, 'work/A-1/questions.md', item('Q1', 'question', 'answered') + item('Q2', 'question', 'open'));
    commit(root, 'Answer Q1 on main');
    expect(found().map((i) => [i.key, i.question.id, i.location])).toEqual([['A-1', 'Q2', 'branch:feat/A-1']]);
  });

  it('a spec item committed only on a chore branch is listed', () => {
    git(root, 'checkout', '-b', 'chore/asf-spec-2026-11-17');
    write(root, 'specs/_questions.md', item('Q1', 'question', 'open'));
    commit(root, 'Queue a spec question');
    git(root, 'checkout', 'main');
    expect(found().map((i) => [i.key, i.question.id, i.location]))
      .toEqual([['specs', 'Q1', 'branch:chore/asf-spec-2026-11-17']]);
  });

  it('work whose worktree folder was deleted by hand is read from its branch', () => {
    git(root, 'checkout', '-b', 'feat/A-1');
    write(root, 'work/A-1/plan.md', plan('A-1', 'feat/A-1'));
    write(root, 'work/A-1/questions.md', item('Q1', 'question', 'open'));
    commit(root, 'Work A-1');
    git(root, 'checkout', 'main');
    git(root, 'worktree', 'add', path.join(tmp, 'a-1'), 'feat/A-1');
    fs.rmSync(path.join(tmp, 'a-1'), { recursive: true });
    expect(found().map((i) => [i.key, i.question.id, i.location])).toEqual([['A-1', 'Q1', 'branch:feat/A-1']]);
  });

  /** A-1 on its branch with the open assumption Q1, held by a run when `running` (this process stands in for it). */
  function assumed(running: boolean): () => Array<[string, string, string]> {
    git(root, 'checkout', '-b', 'feat/A-1');
    write(root, 'work/A-1/plan.md', plan('A-1', 'feat/A-1'));
    write(root, 'work/A-1/questions.md', item('Q1', 'assumption', 'open'));
    commit(root, 'Work A-1');
    git(root, 'checkout', 'main');
    if (running) fs.writeFileSync(path.join(root, '.git', 'asf-run-A-1.pid'), String(process.pid));
    return () => readInbox(runsDir(findProject(root), root), 'A-1').map((e) => [e.id, e.verdict, e.text]);
  }

  it('an answer to work a run is building goes to that run and leaves the work files alone', () => {
    const waiting = assumed(true);
    const before = git(root, 'rev-parse', 'feat/A-1');
    expect(asf(root, ['answer', 'A-1', 'Q1', 'use Markdown']).code).toBe(0);
    expect(waiting()).toEqual([['Q1', 'overturned', 'use Markdown']]);
    expect(git(root, 'rev-parse', 'feat/A-1')).toBe(before);
  });

  it('an answer to work no run is building exits 3 and leaves nothing waiting', () => {
    const waiting = assumed(false);
    expect(asf(root, ['answer', 'A-1', 'Q1']).code).toBe(3);
    expect(waiting()).toEqual([]);
  });
});
