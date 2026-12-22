import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { link } from '../src/home.ts';
import { saveSettings } from '../src/settings.ts';
import { findProject } from '../src/store.ts';
import { commit, git, makeRepo, tmpdir, write } from './helpers.ts';

const TEAM = 'version: 1\ncontext:\n  budget_pct: 50\n  hard_pct: 60\n';
const LOCAL = 'asf.config.local.yaml';

describe('saving settings', () => {
  let tmp: string;
  let root: string;
  beforeEach(() => {
    tmp = tmpdir();
    root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', TEAM);
    commit(root, 'Add config');
  });
  const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
  const save = (changes: Record<string, string | number | null>) => saveSettings(findProject(root), changes);

  it('writes only the named key to the local file, keeping its comments, and leaves the checkout clean', () => {
    write(root, LOCAL, '# mine\nloop:\n  max_sessions: 3 # short nights\n');
    expect(save({ 'review.routing.high.model': 'fable' })).toEqual([]);
    expect(read(LOCAL)).toBe('# mine\nloop:\n  max_sessions: 3 # short nights\nreview:\n  routing:\n    high:\n      model: fable\n');
    expect(read('asf.config.yaml')).toBe(TEAM);
    expect(git(root, 'status', '--porcelain')).toBe(''); // not in .gitignore: excluded instead
  });

  it('refuses a key that is not a setting', () => {
    expect(save({ 'gates.final': 'rm -rf /' })).toEqual(['gates.final is not a setting']);
    expect(fs.existsSync(path.join(root, LOCAL))).toBe(false);
  });

  it('writes nothing when the numbers do not fit together', () => {
    expect(save({ 'context.budget_pct': 70 }))
      .toEqual(['context.hard_pct (60) must be greater than context.budget_pct (70)']);
    expect(fs.existsSync(path.join(root, LOCAL))).toBe(false);
  });

  it('writes into an empty section, and drops the override once the team value is chosen again', () => {
    write(root, LOCAL, 'loop:\n');
    expect(save({ 'loop.max_sessions': 5 })).toEqual([]);
    expect(read(LOCAL)).toContain('max_sessions: 5');
    expect(save({ 'loop.max_sessions': 12 })).toEqual([]);
    expect(read(LOCAL)).not.toMatch(/max_sessions|\{\}/);
  });

  it('a problem the config already had does not block another setting', () => {
    write(root, 'asf.config.yaml', TEAM + 'gates:\n  approval: sometimes\n');
    expect(save({ 'loop.max_sessions': 5 })).toEqual([]);
  });

  it('writes nothing over a local file that does not parse', () => {
    const p = findProject(root); // loaded before the file was broken: findProject refuses it after
    write(root, LOCAL, 'loop: [\n');
    expect(saveSettings(p, { 'loop.max_sessions': 5 })[0]).toContain(LOCAL);
    expect(read(LOCAL)).toBe('loop: [\n');
  });

  it("commits a home project's save in the home", () => {
    const home = path.join(tmp, 'home');
    const env = { ...process.env, ASF_HOME: home };
    const other = makeRepo(path.join(tmp, 'other'));
    link(other, null, { create: true, specs: true }, env);
    expect(saveSettings(findProject(other, env), { 'loop.model': 'sonnet' })).toEqual([]);
    expect(git(home, 'log', '-1', '--format=%s')).toBe('Settings: loop.model');
    expect(git(home, 'diff', '--numstat', 'HEAD~1')).toBe('1\t1\tprojects/other/config.yaml'); // the rest keeps its layout
    expect(git(home, 'status', '--porcelain')).toBe('');
  });
});
