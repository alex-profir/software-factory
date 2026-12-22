import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { BoardFileError, readProjects } from '../src/board/projects.ts';
import { asf, commit, git, makeRepo, makeWorkspace, tmpdir, write } from './helpers.ts';

describe('board project list', () => {
  let tmp: string;
  let home: string;
  const env = () => ({ ASF_HOME: home });
  const listed = () => readProjects(home).map((e) => e.path);

  beforeEach(() => {
    tmp = tmpdir();
    home = path.join(tmp, 'home');
  });

  it('asf board add from a worktree or a workspace repo lists the project once', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    write(repo, 'asf.config.yaml', 'version: 1\n');
    commit(repo, 'Add config');
    const wt = path.join(tmp, 'wt');
    git(repo, 'worktree', 'add', wt, '-b', 'feat/x');
    expect(asf(repo, ['board', 'add'], env()).stdout).toBe(`added repo (${repo})\n`);
    const again = asf(wt, ['board', 'add'], env());
    expect(again.stdout).toBe('already listed: repo\n');
    expect(again.code).toBe(0);
    expect(listed()).toEqual([repo]);

    const { ws, web } = makeWorkspace(tmp, home);
    expect(asf(ws, ['board', 'add'], env()).stdout).toBe(`added shop (${ws})\n`);
    const second = asf(web, ['board', 'add'], env());
    expect(second.stdout).toBe('already listed: shop\n');
    expect(second.code).toBe(0);
    expect(listed()).toEqual([repo, ws]);
  });

  it('a missing board.yaml is an empty list and a broken one is never overwritten', () => {
    expect(readProjects(home)).toEqual([]);
    const file = write(home, 'board.yaml', 'projects: [\n');
    let caught: unknown;
    try {
      readProjects(home);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(BoardFileError);
    expect((caught as Error).message.startsWith(`${file}: `)).toBe(true);

    const repo = makeRepo(path.join(tmp, 'repo'));
    write(repo, 'asf.config.yaml', 'version: 1\n');
    commit(repo, 'Add config');
    const r = asf(repo, ['board', 'add'], env());
    expect(r.code).toBe(1);
    expect(r.stderr.startsWith(`asf: ${file}: `)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('projects: [\n');

    for (const text of ['- a\n', 'hello\n', '5\n']) { // parses, but is not a board file
      fs.writeFileSync(file, text);
      expect(() => readProjects(home)).toThrow(BoardFileError);
      expect(asf(repo, ['board', 'add'], env()).code).toBe(1);
      expect(fs.readFileSync(file, 'utf8')).toBe(text);
    }
  });
});
