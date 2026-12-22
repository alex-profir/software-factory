import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { MissingKey, get, loadLayers, repoConfig, validate } from '../src/config.ts';
import { findProject } from '../src/store.ts';
import { asf, commit, git, makeRepo, tmpdir, write } from './helpers.ts';

describe('config', () => {
  let root: string;
  beforeEach(() => { root = tmpdir(); });
  const load = (dir: string) => findProject(dir).cfg;

  it('the local file overrides one key and keeps its siblings', () => {
    write(root, 'asf.config.yaml', 'version: 1\ncontext:\n  budget_pct: 50\n  hard_pct: 60\n');
    write(root, 'asf.config.local.yaml', 'context:\n  budget_pct: 40\n');
    expect(load(root).context).toEqual({ budget_pct: 40, hard_pct: 60, window_tokens: 1000000 });
  });

  it("a linked worktree uses the main checkout's local file", () => {
    const main = makeRepo(path.join(root, 'main'));
    write(main, 'asf.config.yaml', 'version: 1\n');
    commit(main, 'Add config');
    write(main, 'asf.config.local.yaml', 'context:\n  budget_pct: 40\n  hard_pct: 45\n');
    git(main, 'worktree', 'add', '-b', 'feat/x', path.join(root, 'wt'));
    expect(load(path.join(root, 'wt')).context).toEqual({ budget_pct: 40, hard_pct: 45, window_tokens: 1000000 });
  });

  it('the ceiling must be above the budget', () => {
    write(root, 'asf.config.yaml', 'version: 1\ncontext:\n  hard_pct: 50\n');
    expect(validate(load(root))).toEqual(['context.hard_pct (50) must be greater than context.budget_pct (50)']);
  });

  it('a scalar gates.final is refused', () => {
    write(root, 'asf.config.yaml', 'version: 1\ngates:\n  final: pnpm test\n');
    expect(validate(load(root))).toEqual(["gates.final must be a list of commands (got \"pnpm test\")"]);
  });

  it('a repo entry overrides the project per key', () => {
    const cfg = loadLayers('version: 1\nworkspace: /ws\ngates:\n  final: ["false"]\n  attempts: 5\n'
      + 'repos:\n  web:\n    path: web\n    gates:\n      final: ["yarn test"]\n', 'config.yaml', null);
    const web = repoConfig(cfg, 'web');
    expect(get(web, 'gates.final')).toEqual(['yarn test']);
    expect(get(web, 'gates.attempts')).toBe(5);
    expect(get(web, 'gates.every')).toEqual([]);
    expect('repos' in web || 'workspace' in web).toBe(false);
  });

  it('validate reports a repo entry that sets a project-wide section, and repos without workspace', () => {
    const cfg = loadLayers('version: 1\nrepos:\n  web:\n    path: web\n    specs:\n      enabled: false\n',
      'config.yaml', null);
    expect(validate(cfg)).toEqual([
      'repos and workspace go together: set both or neither',
      'repos.web.specs cannot be set per repo; set it for the project',
    ]);
  });

  it('a project-level problem is reported once, not again for every repo', () => {
    const cfg = loadLayers('version: 1\nworkspace: /ws\ngates:\n  approval: never\n'
      + 'repos:\n  web:\n    path: web\n  api:\n    path: api\n    git:\n      upkeep: merge\n', 'config.yaml', null);
    expect(validate(cfg)).toEqual([
      "gates.approval must be one of normal | always (got \"never\")",
      "repos.api: git.upkeep must be one of pr | direct (got \"merge\")",
    ]);
  });

  it('an unknown model or effort is refused', () => {
    write(root, 'asf.config.yaml', 'version: 1\nreview:\n  routing:\n    low:\n      model: gpt\n'
      + '  surfaces:\n    ui:\n      effort: huge\n');
    const problems = validate(load(root), root);
    expect(problems).toContain("review.routing.low.model must be one of haiku | sonnet | opus | fable (got \"gpt\")");
    expect(problems).toContain("review.surfaces.ui.effort must be one of low | medium | high | xhigh | max (got \"huge\")");
  });

  it('a bad routing level or surface shape is refused', () => {
    write(root, 'asf.config.yaml', 'version: 1\nreview:\n  routing:\n    hihg:\n      model: opus\n'
      + '  surfaces:\n    ui: true\n');
    const problems = validate(load(root), root);
    expect(problems).toContain('review.routing.hihg is not a risk level; use low | medium | high');
    expect(problems).toContain('review.surfaces.ui must be a map (got true)');
  });

  it('a project surface with no brief is refused', () => {
    write(root, 'asf.config.yaml', 'version: 1\nreview:\n  surfaces:\n    perf:\n      model: opus\n');
    expect(validate(load(root), root)).toEqual(['review.surfaces.perf needs a brief: there is no built-in reviewer-perf.md']);
  });

  it('a config below the git root is refused', () => {
    makeRepo(root);
    write(root, 'pkg/asf.config.yaml', 'version: 1\n');
    commit(root, 'Add config');
    expect(() => findProject(path.join(root, 'pkg'))).toThrow(`${root}/pkg/asf.config.yaml is not at the root of `
      + `this git repo (${root}); asf reads its config from the repo root, so move it there`);
  });

  it('a name only the object prototype has is not a config key', () => {
    write(root, 'asf.config.yaml', 'version: 1\n');
    expect(() => get(load(root), 'git.constructor')).toThrow(MissingKey);
  });

  it('where --json answers in a committed project that is not a git repo', () => {
    const dir = path.join(root, 'plain');
    write(dir, 'asf.config.yaml', 'version: 1\n');
    const r = asf(dir, ['where', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).runs).toBe(path.join(root, 'worktrees', 'plain', '.status'));
  });
});
