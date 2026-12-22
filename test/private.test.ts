import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { asf, commit, fakeGh, git, makeRepo, makeWorkspace, tmpdir, write } from './helpers.ts';

describe('private store', () => {
  let tmp: string;
  let home: string;
  const env = () => ({ ASF_HOME: home });

  beforeEach(() => {
    tmp = tmpdir();
    home = path.join(tmp, 'home');
  });

  it('from a worktree of a private project, where resolves to the same home folder as from the main checkout', () => {
    const main = makeRepo(path.join(tmp, 'main'));
    expect(asf(main, ['link', '--new'], env()).stdout).toBe('linked main\n');
    const wt = path.join(tmp, 'wt');
    git(main, 'worktree', 'add', wt, '-b', 'feat/x');
    const where = (dir: string) => JSON.parse(asf(dir, ['where', '--json'], env()).stdout).work;
    expect(where(main)).toBe(path.join(home, 'projects', 'main', 'work'));
    expect(where(wt)).toBe(path.join(home, 'projects', 'main', 'work'));
    expect(git(main, 'status', '--porcelain')).toBe('');
    expect(git(wt, 'status', '--porcelain')).toBe('');
  });

  it('a repo with both asf.project and a committed config is reported by check', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    write(repo, 'asf.config.yaml', 'version: 1\n');
    commit(repo, 'Add config');
    git(repo, 'config', '--local', 'asf.project', 'x');
    write(home, 'projects/x/config.yaml', 'version: 1\n');
    const r = asf(repo, ['check'], env());
    expect(r.stdout).toContain('asf.config.yaml:0: asf.project is x in git config, and asf.config.yaml is a '
      + 'committed config; keep one (git config --unset asf.project, or remove the file)');
    expect(r.code).toBe(1);
  });

  it('a relative ASF_HOME is refused', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    git(repo, 'config', '--local', 'asf.project', 'x');
    const r = asf(repo, ['where'], { ASF_HOME: 'rel/home' });
    expect(r.stderr).toBe('asf: ASF_HOME must be an absolute path (got rel/home)\n');
    expect(r.code).toBe(1);
  });

  it('asf.project naming a folder missing from the home says so', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    git(repo, 'config', '--local', 'asf.project', 'gone');
    const r = asf(repo, ['where'], env());
    expect(r.stderr).toBe(`asf: asf.project is gone but ${home}/projects/gone does not exist; `
      + 'set ASF_HOME, or run asf link gone --new\n');
    expect(r.code).toBe(1);
  });

  it('save commits only this project', () => {
    const a = makeRepo(path.join(tmp, 'A'));
    const b = makeRepo(path.join(tmp, 'B'));
    expect(asf(a, ['link', 'a', '--new'], env()).code).toBe(0);
    expect(asf(b, ['link', 'b', '--new'], env()).code).toBe(0);
    write(home, 'projects/a/work/K-1/notes.md', 'a\n');
    write(home, 'projects/b/work/K-2/notes.md', 'b\n');
    const r = asf(a, ['save', '-m', 'Note'], env());
    expect(r.stdout).toMatch(/^saved [0-9a-f]{7,}\n$/);
    expect(git(home, 'show', '--name-only', '--format=', 'HEAD')).toBe('projects/a/work/K-1/notes.md');
    expect(git(home, 'log', '-1', '--format=%s')).toBe('Note');
    expect(git(home, 'status', '--porcelain')).toBe('?? projects/b/work/');
  });

  it('a private gate pass goes stale when code changes after the recorded commit, and stays fresh when only home files change', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    expect(asf(repo, ['link', 'p', '--new', '--no-specs'], env()).code).toBe(0);
    write(home, 'projects/p/config.yaml', 'version: 1\nspecs:\n  enabled: false\ngates:\n  final: ["true"]\n');
    git(repo, 'switch', '-c', 'feat/K-1-x');
    write(home, 'projects/p/work/K-1/plan.md', '# K-1 Thing\nstatus: review\nsize: normal\nbranch: feat/K-1-x\n'
      + 'specs: \n\n## Done means\n- it works\n\n## Tasks\n- [x] 1. Do it\n');
    write(home, 'projects/p/work/K-2/plan.md', '# K-2 Other\n'); // another worktree's unsaved work
    const head = git(repo, 'rev-parse', '--short=7', 'HEAD');
    expect(asf(repo, ['gate', 'K-1'], env()).code).toBe(0);
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('Initial commit');
    expect(git(home, 'log', '-1', '--format=%s')).toBe('K-1: gate pass');
    expect(git(home, 'show', '--name-only', '--format=', 'HEAD')).toBe('projects/p/work/K-1/gates.log\nprojects/p/work/K-1/gates.md');
    write(home, 'projects/p/work/K-1/plan.md', '# K-1 Thing\nstatus: done\n');
    write(home, 'projects/p/work/K-1/handoff.md', 'next\n');
    expect(asf(repo, ['gate', 'K-1', '--status'], env()).stdout).toBe(`fresh pass on ${head}\n`);
    write(repo, 'app.py', 'print(1)\n');
    commit(repo, 'Add app');
    const r = asf(repo, ['gate', 'K-1', '--status'], env());
    expect(r.stdout).toBe(`stale: app.py changed since ${head}\n`);
    expect(r.code).toBe(1);
  });

  /** A repo linked to project p (specs on, GitHub), with work A-1 on feat/A-1-x saved in the home. */
  function abandonable(): string {
    fakeGh(tmp);
    const repo = makeRepo(path.join(tmp, 'repo'));
    expect(asf(repo, ['link', 'p', '--new'], env()).code).toBe(0);
    write(home, 'projects/p/config.yaml', 'version: 1\ngit:\n  provider: github\n');
    write(home, 'projects/p/specs/auth.md', '# Auth\nprefix: AUTH\n\n### AUTH-013 Reset by SMS · planned → A-1\n'
      + 'Users reset their password by SMS.\n');
    write(home, 'projects/p/work/A-1/plan.md', '# A-1 Reset by SMS\nstatus: building\nsize: normal\n'
      + 'branch: feat/A-1-x\nticket: none\nspecs: AUTH-013\napproved: Alex, 2026-11-20\n\n## Tasks\n- [ ] 1. Build AUTH-013\n');
    expect(asf(repo, ['save', '-m', 'Draft A-1'], env()).code).toBe(0);
    return repo;
  }

  it('tidy --apply <key> on abandoned private work removes its folder and demotes its planned marks; plain tidy removes nothing', () => {
    const repo = abandonable();
    const states = { ...env(), FAKE_GH_STATES: JSON.stringify({ 'feat/A-1-x': 'CLOSED' }) };
    const folder = path.join(home, 'projects/p/work/A-1');
    expect(asf(repo, ['tidy'], states).stdout).toContain('abandoned? A-1 — PR closed without a merge\n');
    expect(fs.existsSync(folder)).toBe(true);
    const r = asf(repo, ['tidy', '--apply', 'A-1'], states);
    expect(r.stdout).toContain('done abandon A-1\n');
    expect(r.stdout).toContain('note AUTH-013 — demoted to planned; if A-1 reworded it, its old text is in the '
      + "home's git history\n");
    expect(fs.existsSync(folder)).toBe(false);
    expect(fs.readFileSync(path.join(home, 'projects/p/specs/auth.md'), 'utf8'))
      .toContain('\n### AUTH-013 Reset by SMS · planned\n');
    expect(git(home, 'log', '-1', '--format=%s')).toBe('Tidy: abandon A-1');
    expect(git(home, 'status', '--porcelain')).toBe('');
    expect(asf(repo, ['tidy'], states).stdout).not.toContain('AUTH-013'); // bare planned is how new ones look
  });

  it('abandoning keeps the line endings and BOM of the spec it demotes a mark in', () => {
    const repo = abandonable();
    const crlf = '\uFEFF# Auth\r\nprefix: AUTH\r\n\r\n### AUTH-013 Reset by SMS · planned → A-1\r\nUsers reset by SMS.\r\n';
    write(home, 'projects/p/specs/auth.md', crlf);
    expect(asf(repo, ['save', '-m', 'CRLF'], env()).code).toBe(0);
    const states = { ...env(), FAKE_GH_STATES: JSON.stringify({ 'feat/A-1-x': 'CLOSED' }) };
    expect(asf(repo, ['tidy', '--apply', 'A-1'], states).stdout).toContain('done abandon A-1\n');
    expect(fs.readFileSync(path.join(home, 'projects/p/specs/auth.md'), 'utf8'))
      .toBe('\uFEFF# Auth\r\nprefix: AUTH\r\n\r\n### AUTH-013 Reset by SMS · planned\r\nUsers reset by SMS.\r\n');
  });

  it('abandoning keeps the work and its marks when the home cannot save', () => {
    const repo = abandonable();
    const states = { ...env(), FAKE_GH_STATES: JSON.stringify({ 'feat/A-1-x': 'CLOSED' }) };
    fs.writeFileSync(path.join(home, '.git', 'index.lock'), ''); // every git write in the home now fails
    const r = asf(repo, ['tidy', '--apply', 'A-1'], states);
    expect(r.stdout).toMatch(/^refused abandon A-1 — could not save: /);
    expect(fs.readFileSync(path.join(home, 'projects/p/work/A-1/plan.md'), 'utf8')).toContain('branch: feat/A-1-x\n');
    expect(fs.readFileSync(path.join(home, 'projects/p/specs/auth.md'), 'utf8'))
      .toContain('\n### AUTH-013 Reset by SMS · planned → A-1\n');
  });

  it('work with no PR is not abandoned when origin cannot be reached', () => {
    const repo = abandonable();
    git(repo, 'remote', 'add', 'origin', path.join(tmp, 'no-such-remote'));
    const r = asf(repo, ['tidy'], { ...env(), FAKE_GH_STATES: '{}' });
    expect(r.stdout).toBe('keep . — the git host could not be reached; nothing was cleaned\n');
  });

  it('a project brief resolves when ASF_HOME is reached through a symlink', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    expect(asf(repo, ['link', 'p', '--new'], env()).code).toBe(0);
    write(home, 'projects/p/config.yaml', 'version: 1\nreview:\n  surfaces:\n    mine:\n      brief: briefs/mine.md\n');
    write(home, 'projects/p/briefs/mine.md', 'Check the mine surface.\n');
    fs.symlinkSync(home, path.join(tmp, 'linked-home'));
    const r = asf(repo, ['route', '--risk', 'low', '--surfaces', 'mine'], { ASF_HOME: path.join(tmp, 'linked-home') });
    expect([r.code, r.stderr]).toEqual([0, '']);
    const brief = JSON.parse(r.stdout).reviewers.find((x: { name: string }) => x.name === 'mine').brief;
    expect(fs.readFileSync(brief, 'utf8')).toBe('Check the mine surface.\n');
  });

  it('link --new without an id takes the folder name, with a suffix when it is taken', () => {
    fs.mkdirSync(path.join(home, 'projects', 'app'), { recursive: true });
    const repo = makeRepo(path.join(tmp, 'app'));
    expect(asf(repo, ['link', '--new'], env()).stdout).toBe('linked app-2\n');
    expect(git(repo, 'config', '--local', 'asf.project')).toBe('app-2');
  });

  it('link --new that cannot save leaves no folder behind, so a retry takes the same name', () => {
    expect(asf(makeRepo(path.join(tmp, 'other')), ['link', '--new'], env()).code).toBe(0); // the home exists
    const lock = path.join(home, '.git', 'index.lock');
    fs.writeFileSync(lock, ''); // every git write in the home now fails
    const repo = makeRepo(path.join(tmp, 'app'));
    expect(asf(repo, ['link', '--new'], env()).code).toBe(1);
    expect(fs.existsSync(path.join(home, 'projects', 'app'))).toBe(false);
    fs.rmSync(lock);
    expect(asf(repo, ['link', '--new'], env()).stdout).toBe('linked app\n');
  });

  it('link --new in a submodule takes the submodule folder name', () => {
    const sub = makeRepo(path.join(tmp, 'sub-src'));
    const sup = makeRepo(path.join(tmp, 'sup'));
    git(sup, '-c', 'protocol.file.allow=always', 'submodule', 'add', sub, 'mysub');
    expect(asf(path.join(sup, 'mysub'), ['link', '--new'], env()).stdout).toBe('linked mysub\n');
  });

  it('a committed config above the repo belongs to another repo, so it does not stop link or fail check', () => {
    write(tmp, 'team/asf.config.yaml', 'version: 1\n');
    const repo = makeRepo(path.join(tmp, 'team', 'vendor', 'client'));
    expect(asf(repo, ['link', '--new'], env()).stdout).toBe('linked client\n');
    const r = asf(repo, ['check'], env());
    expect([r.code, r.stdout]).toEqual([0, 'ok\n']);
  });

  it('asf.project that is not a project id is refused before any path is built from it', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    git(repo, 'config', '--local', 'asf.project', '../x');
    const r = asf(repo, ['where'], env());
    expect(r.stderr).toBe('asf: asf.project is ../x, which is not a project id; run asf link <id> to fix it\n');
    expect(r.code).toBe(1);
  });
});

describe('workspace project', () => {
  let tmp: string;
  let home: string;
  const env = () => ({ ASF_HOME: home });

  beforeEach(() => {
    tmp = tmpdir();
    home = path.join(tmp, 'home');
  });

  it('a folder inside the workspace but outside its repos resolves to the project', () => {
    const { ws } = makeWorkspace(tmp, home);
    fs.mkdirSync(path.join(ws, 'docs'));
    const info = JSON.parse(asf(path.join(ws, 'docs'), ['where', '--json'], env()).stdout);
    expect([info.id, info.workspace, info.repo_name]).toEqual(['shop', ws, null]);
    expect(info.repos).toEqual({ web: path.join(ws, 'web'), api: path.join(ws, 'api') });
  });

  it('in a repo, config get gives that repo’s effective value', () => {
    const { api } = makeWorkspace(tmp, home, 'gates:\n  final: ["false"]\n');
    fs.appendFileSync(path.join(home, 'projects/shop/config.yaml'), '    gates:\n      final: ["npm test"]\n'); // under repos.api
    expect(asf(api, ['config', 'get', 'gates.final'], env()).stdout).toBe('npm test\n');
  });

  it('a repo folder that moved is named with the command that fixes it', () => {
    const { ws, api } = makeWorkspace(tmp, home);
    fs.renameSync(api, path.join(ws, 'api-moved'));
    const r = asf(ws, ['config', 'get', 'gates.final', '--repo', 'api'], env());
    expect(r.stderr).toBe(`asf: repo api of project shop is at ${api}, which does not exist; `
      + 'run asf link shop --repo api in its new place\n');
    expect(r.code).toBe(1);
  });

  it('a repo linked without asf.repo is refused, not taken as a single-repo project', () => {
    const { web } = makeWorkspace(tmp, home);
    git(web, 'config', '--local', '--unset', 'asf.repo');
    const r = asf(web, ['where'], env());
    expect(r.stderr).toBe('asf: this repo is linked to project shop, which has several repos, but not as one of '
      + 'them; run asf link shop --repo <name>\n');
    expect(r.code).toBe(1);
  });

  it('link --new --workspace makes one project of the repos below, leaving no trace in them', () => {
    const ws = path.join(tmp, 'Shopfront');
    makeRepo(path.join(ws, 'Shopfront'));
    makeRepo(path.join(ws, 'Shopfront-API'));
    fs.mkdirSync(path.join(ws, 'Shopfront-worktrees'));
    const r = asf(ws, ['link', '--new', '--workspace'], env());
    expect(r.stdout).toBe('linked Shopfront: shopfront (Shopfront), shopfront-api (Shopfront-API)\n');
    const info = JSON.parse(asf(path.join(ws, 'Shopfront-API'), ['where', '--json'], env()).stdout);
    expect([info.id, info.repo_name]).toEqual(['Shopfront', 'shopfront-api']);
    expect(fs.readdirSync(ws).sort()).toEqual(['Shopfront', 'Shopfront-API', 'Shopfront-worktrees']);
    for (const repo of ['Shopfront', 'Shopfront-API']) expect(git(path.join(ws, repo), 'status', '--porcelain')).toBe('');
    expect(fs.readFileSync(path.join(home, 'projects/Shopfront/config.yaml'), 'utf8'))
      .toContain("# Alex's Software Factory configuration"); // the template's comments are kept
  });

  it('link --new --workspace refuses a repo that already has a project, before writing anything', () => {
    const ws = path.join(tmp, 'ws');
    makeRepo(path.join(ws, 'a'));
    const b = makeRepo(path.join(ws, 'b'));
    git(b, 'config', '--local', 'asf.project', 'other');
    const r = asf(ws, ['link', '--new', '--workspace'], env());
    expect(r.stderr).toBe('asf: b already belongs to a project (asf.project is other); a repo lives in one project\n');
    expect(r.code).toBe(1);
    expect(fs.existsSync(path.join(home, 'projects'))).toBe(false);
    expect(git(path.join(ws, 'a'), 'config', '--local', '--list')).not.toContain('asf.');
  });

  it('link <id> --repo relinks a moved repo of a workspace, with a relative path inside the workspace', () => {
    const { ws, api } = makeWorkspace(tmp, home);
    const moved = path.join(tmp, 'elsewhere', 'api');
    fs.mkdirSync(path.dirname(moved));
    fs.renameSync(api, moved);
    expect(asf(moved, ['link', 'shop', '--repo', 'api'], env()).stdout).toBe('linked shop: api (api)\n');
    const cfg = () => fs.readFileSync(path.join(home, 'projects/shop/config.yaml'), 'utf8');
    expect(cfg()).toContain(`  api:\n    path: ${fs.realpathSync(moved)}\n`);
    fs.renameSync(moved, api);
    expect(asf(api, ['link', 'shop', '--repo', 'api'], env()).stdout).toBe('linked shop: api (api)\n');
    expect(cfg()).toContain('  api:\n    path: api\n');
    expect(git(home, 'log', '--format=%s', '-2')).toBe('Link repo api\nLink repo api');
    expect(JSON.parse(asf(api, ['where', '--json'], env()).stdout).repo_name).toBe('api');
  });

  it('from the workspace folder, asf work lists the keys of every repo with their repo', () => {
    const { ws, dir } = makeWorkspace(tmp, home);
    write(dir, 'work/WEB-5/plan.md', '# WEB-5 Theme\nstatus: draft\nsize: normal\nrepo: web\nbranch: feat/WEB-5-theme\n'
      + 'ticket: none\n\n## Tasks\n- [ ] 1. Do it\n');
    write(dir, 'work/GH-7/plan.md', '# GH-7 Media\nstatus: done\nsize: normal\nrepo: api\nbranch: feat/GH-7-media\n'
      + 'ticket: none\n\n## Tasks\n- [x] 1. Do it\n');
    const rows = JSON.parse(asf(ws, ['work', '--json'], env()).stdout);
    expect(rows.map((r: { key: string; repo: string }) => [r.key, r.repo])).toEqual([['GH-7', 'api'], ['WEB-5', 'web']]);
    expect(asf(ws, ['work'], env()).stdout.split('\n')[1]).toMatch(/^WEB-5 \(web\) draft normal /);
  });

  it('from the workspace folder, ref finds citations and commits in every repo', () => {
    const { ws, web, api } = makeWorkspace(tmp, home);
    write(home, 'projects/shop/specs/auth.md', '# Auth\nprefix: AUTH\n\n### AUTH-001 Sign in\nUsers sign in.\n');
    write(web, 'login.ts', '// AUTH-001\n');
    commit(web, 'Sign in (AUTH-001)');
    write(api, 'auth.ts', 'x\n// implements AUTH-001\n');
    commit(api, 'Add auth');
    const r = asf(ws, ['ref', 'AUTH-001'], env());
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines.slice(0, 3)).toEqual([`${home}/projects/shop/specs/auth.md:4: ### AUTH-001 Sign in`,
      'web:login.ts:1: // AUTH-001', 'api:auth.ts:2: // implements AUTH-001']);
    expect(lines.at(-1)).toMatch(/^commit web [0-9a-f]{7,} Sign in \(AUTH-001\)$/);
  });

  it('gate from the workspace folder or another repo refuses and names the checkout to run it in', () => {
    const { ws, web, api, dir } = makeWorkspace(tmp, home);
    write(dir, 'work/GH-7/plan.md', '# GH-7 Media\nstatus: review\nsize: normal\nrepo: api\nbranch: feat/GH-7-media\n');
    const refused = [2, 'asf: gate refused: run asf gate GH-7 in a checkout of its branch, '
      + `in repo api (${api})\n`];
    for (const cwd of [ws, web]) {
      const r = asf(cwd, ['gate', 'GH-7'], env());
      expect([r.code, r.stderr]).toEqual(refused);
    }
  });

  it('tidy from the workspace folder lists each repo’s work under its name and applies <repo>:<target>', () => {
    const { ws, web, api, dir } = makeWorkspace(tmp, home);
    const done = (key: string, repo: string) => {
      write(dir, `work/${key}/plan.md`, `# ${key} Work\nstatus: done\nsize: small\nrepo: ${repo}\nbranch: feat/${key}\n`
        + 'ticket: none\napproved: Alex, 2026-11-20\n\n## Tasks\n- [x] 1. Do it\n');
      write(dir, `work/${key}/report.md`, `# ${key} Work\nstatus: done\nspecs: \npr: none\n\n## Done\n- it works\n`);
    };
    done('WEB-5', 'web');
    done('API-7', 'api');
    git(home, 'add', '-A');
    git(home, 'commit', '-m', 'Work');
    git(web, 'branch', 'feat/WEB-5'); // at main's tip: merged, as git.provider none sees it
    git(api, 'switch', '-c', 'feat/API-7');
    write(api, 'media.ts', 'x\n');
    commit(api, 'Add media'); // api's main checkout is now off its base
    const r = asf(ws, ['tidy'], env());
    expect(r.stdout.split('\n').filter((l) => /^(web|api): /.test(l))).toEqual([
      'web: collapse work/WEB-5 — PR merged',
      'web: delete_branch feat/WEB-5 — PR merged',
      'api: keep . — run this from the main checkout with main (or a branch at its tip) checked out',
    ]);
    const a = asf(ws, ['tidy', '--apply', 'web:work/WEB-5', 'api:work/API-7'], env());
    expect([a.code, a.stdout, a.stderr]).toEqual([1, 'web: done collapse work/WEB-5\n', 'asf: tidy refused: api: '
      + 'run this from the main checkout with main (or a branch at its tip) checked out\n']);
    expect(fs.existsSync(path.join(dir, 'work/done/WEB-5.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'work/API-7/plan.md'))).toBe(true);
  });

  it('link --workspace without --new, and --repo with --new, exit 2 with the usage line', () => {
    const repo = makeRepo(path.join(tmp, 'repo'));
    const usage = 'usage: asf link [<id>] [--new [--no-specs] [--workspace]] [--repo <name>]\n';
    const a = asf(repo, ['link', '--workspace'], env());
    expect([a.code, a.stderr]).toEqual([2, 'asf: --workspace goes with --new\n' + usage]);
    const b = asf(repo, ['link', 'x', '--new', '--repo', 'y'], env());
    expect([b.code, b.stderr]).toEqual([2, 'asf: --repo does not go with --new\n' + usage]);
  });
});
