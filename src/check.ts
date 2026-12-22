/** The project check (`asf check`) and the reference lookup (`asf ref`). */
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_FILE, RISKS, TEAM_FILE, dropTeamOnly, parseConfigText, repoConfig, setting, validate } from './config.ts';
import { SHALLOW, status } from './gates.ts';
import { git, resolvePath } from './git.ts';
import { workspaceClaims } from './home.ts';
import { ID_RE, loadSpecs, readLines, specFiles } from './specs.ts';
import { type Project, forRepo, localFile } from './store.ts';
import { RECOMMENDED, STATUSES, isUnsettled, parseOption, parsePlan, parseQuestions, parseReport, parseReview } from './work.ts';

export interface Problem {
  path: string;
  line: number;
  message: string;
  /** Set for a warning: it is listed, and does not fail the check. */
  warning?: boolean;
}

type Add = (file: string, line: number, message: string, warning?: boolean) => void;

/** An `answer:` that moved the whole work elsewhere: `moved all → <home>`, then `; <note>` or ` — <name>, <date>`. */
const MOVED_ALL = /^moved all\s*→\s*(.+?)\s*(?:;| — )/;

/** What the errors a path check meets mean. */
const STRERROR: Record<string, string> = {
  ENAMETOOLONG: 'File name too long',
  EACCES: 'Permission denied',
  ELOOP: 'Too many levels of symbolic links',
  ENOTDIR: 'Not a directory',
};

/** Relative to `root` when inside it, else absolute; with forward slashes. */
export function rel(root: string, file: string): string {
  const r = path.relative(root, file);
  return r.startsWith('..') || path.isAbsolute(r) ? file : r.split(path.sep).join('/');
}

function list(dir: string, pattern: RegExp): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => pattern.test(n)).sort().map((n) => path.join(dir, n));
}

/** `<dir>/*\/<name>` files, sorted by path. */
function inFolders(dir: string, name: RegExp): string[] {
  return list(dir, /^/).flatMap((d) => list(d, name)).filter((f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile())
    .sort();
}

/** Every `*.md` under `dir`, at any depth, sorted by path. */
function walkMd(dir: string): string[] {
  return walkFiles(dir).filter((f) => f.endsWith('.md'));
}

/** Every file under `dir`, sorted; [] when it cannot be read. */
function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) visit(full);
      else out.push(full);
    }
  };
  visit(dir);
  return out.sort();
}

function checkPlan(p: Project, file: string, current: string, add: Add): void {
  const plan = parsePlan(file);
  const names = p.repos.map((r) => r.name);
  const repo = plan.header.repo?.trim() ?? '';
  let cfg = p.cfg; // a plan that names one of the repos is read with that repo's settings
  if (names.length) {
    if (!repo) add(file, 2, `plan has no repo: line; this project has several repos (${names.join(', ')})`);
    else if (!names.includes(repo)) add(file, 2, `repo ${repo} is not one of this project's repos (${names.join(', ')})`);
    else cfg = repoConfig(p.projectCfg, repo);
  }
  for (let [n, msg] of plan.errors) { // the parser's wording for these three is replaced by the contract's
    if (msg.startsWith('unknown status')) msg = `unknown status "${plan.status}"`;
    else if (msg.startsWith('unknown size')) msg = `unknown size "${plan.size}"`;
    else if (msg.startsWith('no tasks')) msg = 'plan has no tasks';
    add(file, n, msg);
  }
  if (p.specsDir === null && !plan.doneMeans.length) add(file, 0, 'plan has nothing under "## Done means"');
  if (p.specsDir === null && plan.header.specs?.trim()) add(file, 2, 'specs are off; the specs: line must be empty');
  if (plan.size === 'small' && plan.tasks.length > 3) add(file, 2, `small work has ${plan.tasks.length} tasks; the limit is 3`);
  const risk = plan.header.risk;
  if (risk && !RISKS.includes(risk)) {
    add(file, 2, `unknown risk "${risk}"; use ${RISKS.slice(0, -1).join(', ')} or ${RISKS[RISKS.length - 1]}`);
  }
  const review = cfg.review as Record<string, unknown> | undefined;
  const surfaces = review && typeof review.surfaces === 'object' && review.surfaces !== null
    && !Array.isArray(review.surfaces) ? review.surfaces as Record<string, unknown> : {};
  for (const name of plan.surfaces) if (!Object.hasOwn(surfaces, name)) add(file, 2, `surface "${name}" is not in review.surfaces`);
  const needsApproval = plan.size !== 'small' || setting(cfg, 'gates.approval', 'normal') === 'always';
  if (STATUSES.includes(plan.status) && plan.status !== 'draft' && needsApproval && !plan.approved) {
    add(file, 2, `status is ${plan.status} but the plan has no approved line`);
  }
  const done = plan.status === 'done' || plan.status === 'partial';
  if (done && !fs.existsSync(path.join(path.dirname(file), 'report.md'))) {
    add(file, 2, `status is ${plan.status} but there is no report.md`);
  }
  if (done && current && plan.branch === current && (!names.length || repo === p.repoName)) {
    const key = path.basename(path.dirname(file)); // the folder, which the gate records in; the H1 may differ
    const why = status(p, key);
    if (why && why !== SHALLOW) add(file, 2, `status is ${plan.status} but ${why}; run asf gate ${key}`); // a shallow clone cannot tell
  }
  const questions = new Map(parseQuestions(path.join(path.dirname(file), 'questions.md')).map((q) => [q.id, q]));
  for (const q of questions.values()) {
    const home = MOVED_ALL.exec(q.answer)?.[1];
    if (home && plan.status !== 'draft' && plan.status !== 'parked') {
      add(file, 2, `status is ${plan.status} but ${q.id} moved the whole work to ${home}; it must be draft or parked`);
    }
  }
  for (const t of plan.tasks) {
    const q = t.blockedOn ? questions.get(t.blockedOn) : undefined;
    if (t.blockedOn && !(q && isUnsettled(q))) {
      add(file, t.line, `task ${t.number} is blocked on ${t.blockedOn}, which is not an open item`);
    } else if (t.text.includes('BLOCKED') && !t.blockedOn) {
      add(file, t.line, 'looks like a blocked marker but does not match the format');
    }
  }
}

function checkReport(file: string, add: Add): void {
  const report = parseReport(file);
  for (const [, home, n] of report.notDone) if (!home) add(file, n, 'not-done item has no home');
  if ((report.status === 'done' || report.status === 'partial')
    && (report.status === 'partial') !== (report.notDone.length > 0)) {
    add(file, 1, `report status ${report.status} does not match its not-done list`);
  }
}

function checkQuestions(file: string, add: Add): void {
  const questions = parseQuestions(file);
  const parsed = new Set(questions.map((q) => q.line));
  const ids = new Set(questions.map((q) => q.id));
  let inside = false;
  (readLines(file) ?? []).forEach((raw, i) => {
    if (raw.startsWith('## ')) inside = parsed.has(i + 1);
    if (raw.startsWith('## Q') && !parsed.has(i + 1)) add(file, i + 1, 'looks like a question heading but does not match the format');
    const from = inside ? /^from:\s*(\S.*?)\s*$/.exec(raw) : null;
    if (from !== null && !ids.has(from[1])) add(file, i + 1, `from: ${from[1]} names no item in this file`);
    const option = inside ? parseOption(raw) : null;
    if (option === null) return;
    if (raw.includes(' — ') && option.label.split(/\s+/).length > 5) add(file, i + 1, 'option label over 5 words', true);
    const body = raw.trimEnd();
    const mark = RECOMMENDED.exec(body);
    const after = mark === null ? '' : body.slice(mark.index + mark[0].length);
    if (mark !== null && !(after.startsWith(' — ') || (after === '' && !body.includes(' — ')))) {
      add(file, i + 1, '(recommended) belongs right after the label', true);
    }
  });
}

/** Every problem in the project's config, specs and work files; never throws on file content. */
export function runCheck(p: Project): Problem[] {
  const root = p.repo;
  const out: Problem[] = [];
  const add: Add = (file, line, message, warning) => out.push({ path: rel(root, file), line, message,
    ...(warning ? { warning: true } : {}) });
  const guard = (file: string, fn: () => void) => {
    try {
      fn();
    } catch (e) { // one unreadable file must not hide the problems in the rest
      add(file, 0, `could not be checked: ${(e as Error).message}`);
    }
  };
  /** A spec's `code:` path must be inside the project and exist; never throws. In a workspace project it is
   * `<repo>:<path>`, checked in that repo's main checkout. */
  const addCodeProblem = (file: string, line: number, entry: string) => {
    let base = root;
    let codePath = entry;
    try {
      if (p.repos.length) {
        const m = /^([^/:]+):(.*)$/.exec(entry);
        if (m === null) return add(file, line, `code path ${entry} does not name its repo; write <repo>:${entry}`);
        if (!p.repos.some((r) => r.name === m[1])) {
          return add(file, line, `code path ${entry} names repo ${m[1]}, which is not one of this project's repos`);
        }
        base = forRepo(p, m[1]).repo;
        codePath = m[2];
      }
      const target = resolvePath(path.join(base, codePath));
      const inside = target === base || target.startsWith(base + path.sep);
      if (path.isAbsolute(codePath) || !inside) add(file, line, `code path ${codePath} is outside the project`);
      else if (!fs.statSync(target, { throwIfNoEntry: false })) add(file, line, `code path ${codePath} does not exist`);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      add(file, line, `code path ${codePath} could not be checked: ${STRERROR[code] ?? (e as Error).message}`);
    }
  };

  const configName = rel(root, p.configPath);
  for (const m of validate(p.projectCfg, p.dataRoot)) out.push({ path: configName, line: 0, message: m });
  for (const c of p.conflicts) add(c.file, 0, c.message);
  const local = p.kind === 'committed' ? localFile(p.repo) : null;
  if (local !== null) {
    for (const key of dropTeamOnly(parseConfigText(LOCAL_FILE, fs.readFileSync(local, 'utf8')))) {
      out.push({ path: LOCAL_FILE, line: 0, message: `${key} is ignored here; only ${TEAM_FILE} sets it`, warning: true });
    }
  }

  const owner = new Map<string, string>(); // prefix -> the spec file that declares it
  const defined = new Map<string, [string, number]>(); // ID -> its first definition
  const skip = new Set<string>(); // `path:line` of lines that are headings, or meant to be: not citations
  const specs = p.specsDir === null ? [] : loadSpecs(p.specsDir);
  for (const s of specs) {
    if (!s.prefix) add(s.path, 1, 'spec has no prefix line');
    else if (owner.has(s.prefix)) add(s.path, 1, `prefix ${s.prefix} is also used by ${rel(root, owner.get(s.prefix) as string)}`);
    else owner.set(s.prefix, s.path);
    const lines = readLines(s.path) ?? [];
    for (let n = 2; n <= lines.length; n++) { // header lines: line 2 up to the first blank line
      if (!lines[n - 1].trim()) break;
      const at = lines[n - 1].indexOf(':');
      if (at >= 0 && lines[n - 1].slice(0, at) === 'code') {
        for (const cp of lines[n - 1].slice(at + 1).split(',').map((v) => v.trim())) if (cp) addCodeProblem(s.path, n, cp);
      }
    }
    const headingLines = new Set(s.requirements.map((r) => r.line));
    lines.forEach((raw, i) => {
      if (raw.startsWith('### ') && new RegExp('^' + ID_RE.source).test(raw.slice(4).trimStart()) && !headingLines.has(i + 1)) {
        add(s.path, i + 1, 'looks like a requirement heading but does not match the format');
        skip.add(`${s.path}:${i + 1}`);
      }
    });
    for (const r of s.requirements) {
      if (s.prefix && r.prefix !== s.prefix) add(r.path, r.line, `${r.id} does not use this spec's prefix ${s.prefix}`);
      const first = defined.get(r.id);
      if (first) add(r.path, r.line, `${r.id} is already defined at ${rel(root, first[0])}:${first[1]}`);
      else defined.set(r.id, [r.path, r.line]);
    }
  }
  const repoCfgs = p.repos.map((r) => ({ name: r.name, cfg: repoConfig(p.projectCfg, r.name) }));
  const ticketProjects = new Set((p.repos.length ? repoCfgs.map((r) => r.cfg) : [p.cfg])
    .map((c) => String(setting(c, 'tickets.project', ''))));
  for (const ticketProject of ticketProjects) {
    if (owner.has(ticketProject)) {
      out.push({ path: configName, line: 0, message: `prefix ${ticketProject} is the ticket project key; `
        + 'requirement IDs and ticket keys would be indistinguishable' });
    }
  }
  repoCfgs.forEach((a, i) => {
    for (const b of repoCfgs.slice(i + 1)) {
      const prefix = String(setting(a.cfg, 'tickets.project', ''));
      const provider = String(setting(a.cfg, 'tickets.provider', 'none'));
      if (prefix && prefix === String(setting(b.cfg, 'tickets.project', ''))
        && provider === String(setting(b.cfg, 'tickets.provider', 'none'))) {
        out.push({ path: configName, line: 0, message: `repos ${a.name} and ${b.name} both use ticket prefix ${prefix} `
          + `on ${provider}; give each repo its own` });
      }
    }
  });
  if (p.workspace !== null && p.kind === 'private') {
    for (const other of workspaceClaims(path.dirname(path.dirname(p.dataRoot)))) {
      const inner = path.relative(p.workspace, other.workspace);
      const outer = path.relative(other.workspace, p.workspace);
      const within = (r: string) => r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r);
      if (other.id !== p.id && (within(inner) || within(outer))) {
        out.push({ path: configName, line: 0, message: `workspace ${p.workspace} overlaps the workspace of project `
          + `${other.id} (${other.workspace}); a folder belongs to one project` });
      }
    }
  }
  if (p.kind === 'committed' && Object.hasOwn(p.cfg, 'repos')) {
    out.push({ path: configName, line: 0, message: 'repos needs a project in the home; '
      + 'run asf link --new --workspace in the folder that holds the repos' });
  }

  for (const [f, n] of defined.values()) skip.add(`${f}:${n}`);
  const scanned = [...(p.specsDir === null ? [] : specFiles(p.specsDir)), ...walkMd(p.workDir)];
  for (const file of scanned) {
    (readLines(file) ?? []).forEach((raw, i) => {
      if (skip.has(`${file}:${i + 1}`)) return;
      const seen = new Set<string>();
      for (const m of raw.matchAll(new RegExp(ID_RE.source, 'g'))) {
        const id = `${m[1]}-${m[2]}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (owner.has(m[1]) && !defined.has(id)) add(file, i + 1, `${id} is not defined in any spec`);
      }
    });
  }

  const current = git(['branch', '--show-current'], root, false);
  for (const f of inFolders(p.workDir, /^plan\.md$/)) guard(f, () => checkPlan(p, f, current, add));
  const reports = [...inFolders(p.workDir, /^report\.md$/), ...list(path.join(p.workDir, 'done'), /\.md$/)];
  for (const f of reports) guard(f, () => checkReport(f, add));
  for (const f of inFolders(p.workDir, /^review-.*\.md$/)) {
    guard(f, () => { for (const [n, msg] of parseReview(f).errors) add(f, n, msg); });
  }
  const questionFiles = [...inFolders(p.workDir, /^questions\.md$/)];
  if (p.specsDir !== null) questionFiles.push(path.join(p.specsDir, '_questions.md'));
  for (const f of questionFiles) guard(f, () => checkQuestions(f, add));
  return out;
}

/** Where `id` is defined, then `path:line: text` for each whole-word citation and `commit <hash> <subject>`
 * for up to 20 commits that mention it. In a project with repos, each repo's main checkout is searched: its
 * citations read `<repo>:<path>:<line>: text`, and its commits (up to 20 each) `commit <repo> <hash> <subject>`. */
export function findRefs(p: Project, id: string): { definition: [string, number] | null; cites: string[] } {
  const root = p.repo;
  let definition: [string, number] | null = null;
  for (const s of p.specsDir === null ? [] : loadSpecs(p.specsDir)) {
    for (const r of s.requirements) if (r.id === id && definition === null) definition = [rel(root, r.path), r.line];
  }
  const word = new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  const searched = p.repos.length ? p.repos.map((r) => ({ dir: forRepo(p, r.name).repo, tag: r.name }))
    : [{ dir: root, tag: '' }];
  const found: string[] = [];
  const commits: string[] = [];
  for (const { dir, tag } of searched) {
    const grep = git(['grep', '-n', '-w', '-F', '-I', '--untracked', '-e', id], dir, false);
    for (const raw of grep ? grep.split('\n') : []) {
      const a = raw.indexOf(':');
      const b = raw.indexOf(':', a + 1);
      const file = raw.slice(0, a);
      const n = raw.slice(a + 1, b);
      if (!(definition && !tag && file === definition[0] && Number(n) === definition[1])) {
        found.push(`${tag ? tag + ':' : ''}${file}:${n}: ${raw.slice(b + 1).trim()}`);
      }
    }
    const log = git(['log', '--all', '-F', `--grep=${id}`, '--format=%x1e%h %s%x1f%b'], dir, false);
    commits.push(...log.split('\x1e').filter((rec) => word.test(rec))
      .map((rec) => `commit ${tag ? tag + ' ' : ''}${rec.split('\x1f')[0].trim()}`).slice(0, 20));
  }
  if (p.kind === 'private') { // the specs and the work are in the home: scan them, absolute paths
    const dirs = [...(p.specsDir === null ? [] : [p.specsDir]), p.workDir];
    for (const file of dirs.flatMap((d) => walkFiles(d))) {
      (readLines(file) ?? []).forEach((line, i) => {
        if (word.test(line) && !(definition && file === definition[0] && i + 1 === definition[1])) {
          found.push(`${file}:${i + 1}: ${line.trim()}`);
        }
      });
    }
  }
  return { definition, cites: [...found, ...commits] };
}

