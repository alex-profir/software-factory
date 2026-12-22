/** The board's Specs tab and the drawer's requirements. A committed project's specs are read as committed on the
 * base branch, and a key's from its own branch, through git objects, never from a checkout; a private or
 * workspace project's from the home. Reads only. */
import fs from 'node:fs';
import path from 'node:path';
import { get } from '../config.ts';
import { GateRefused } from '../errors.ts';
import { GitError, Objects, git, why } from '../git.ts';
import { gather } from '../questions.ts';
import { parseSpec, specFiles, splitLines } from '../specs.ts';
import { type Copy, type Project, freshBase, rank } from '../store.ts';
import { type Plan, type Question, list, parsePlan } from '../work.ts';

export interface ReqView { id: string; title: string; area: string; planned: boolean; keys: string[] }

export interface SpecIndex {
  enabled: boolean;
  error: string | null;
  /** the ref read, as `main` or `origin/main`; committed only */
  base: string | null;
  /** the commit `base` named when it was read; committed only. What a cache of the index is keyed on. */
  baseCommit: string | null;
  areas: Array<{ area: string; file: string; requirements: ReqView[] }>;
  /** open spec-level items: the unsettled `specs` items of gather(p, copies), the set the board's headline counts */
  questions: Question[];
}

export type KeyRequirement =
  | { id: string; title: string; text: string; from: 'branch' | 'base' | 'home'; isNew: boolean }
  | { id: string; missing: true };

const NEXT_HEADING = /^#{2,3}\s/;

class Unreadable extends Error {}

/** The spec files in one place: the listing (the `.md` files not starting with `.` or `_`, sorted) and a reader
 * for those names, which leaves out a name it does not have. */
interface Source {
  names: string[];
  texts(names: string[]): Record<string, string>;
  /** where `name` lives, for Spec.path */
  where(name: string): string;
}

const EMPTY: Source = { names: [], texts: () => ({}), where: (n) => n };

function listed(names: string[]): string[] {
  return names.filter((n) => n.endsWith('.md') && !n.startsWith('.') && !n.startsWith('_')).sort();
}

function normalise(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim(); // as Objects.texts gives a blob
}

function homeSource(dir: string): Source {
  const names = listed(specFiles(dir).map((f) => path.basename(f)));
  const allowed = new Set(names);
  return {
    names,
    texts(want) {
      const out: Record<string, string> = {};
      for (const n of want.filter((w) => allowed.has(w))) {
        try {
          out[n] = normalise(fs.readFileSync(path.join(dir, n), 'utf8'));
        } catch { /* gone since the listing */ }
      }
      return out;
    },
    where: (n) => path.join(dir, n),
  };
}

/** The specs folder at `commit`, labelled `label` in paths. GitError when git cannot list it. */
function treeSource(p: Project, specsDir: string, commit: string, label: string, objects: Objects): Source {
  const dir = path.relative(p.repo, specsDir).split(path.sep).join('/');
  const prefix = dir ? `${dir}/` : '';
  const blobs: Record<string, string> = {};
  for (const [name, blob] of Object.entries(objects.listing(p.repo, commit, ...(dir ? [prefix] : [])))) {
    const rest = name.slice(prefix.length);
    if (name.startsWith(prefix) && !rest.includes('/')) blobs[rest] = blob;
  }
  return {
    names: listed(Object.keys(blobs)),
    texts(want) {
      const have = want.filter((n) => n in blobs);
      const texts = objects.texts(p.repo, have.map((n) => blobs[n]));
      const out: Record<string, string> = {};
      for (const n of have) if (blobs[n] in texts) out[n] = texts[blobs[n]];
      return out;
    },
    where: (n) => `${label}:${prefix}${n}`,
  };
}

/** The base branch a committed project's specs are read at: the newer of the local branch and origin's.
 * Unreadable (or GateRefused when they have diverged) when there is none. */
function baseAt(p: Project): { name: string; label: string; commit: string } {
  const name = String(get(p.cfg, 'git.base'));
  try {
    const ref = freshBase(p.repo, name);
    const commit = git(['rev-parse', '--verify', '-q', `${ref}^{commit}`], p.repo, false);
    if (!commit) throw new Unreadable(`there is no branch ${name} here or on origin`);
    return { name, label: ref.replace(/^refs\/(heads|remotes)\//, ''), commit };
  } catch (e) {
    if (e instanceof Unreadable || e instanceof GateRefused || e instanceof GitError) {
      throw new Unreadable(`cannot read the specs at ${name}: ${why(e)}`);
    }
    throw e;
  }
}

/** The base's source and where it came from; Unreadable when git cannot read it. */
function baseSource(p: Project, specsDir: string, objects: Objects): { source: Source; label: string; commit: string } {
  const at = baseAt(p);
  try {
    return { source: treeSource(p, specsDir, at.commit, at.label, objects), label: at.label, commit: at.commit };
  } catch (e) {
    if (e instanceof GitError) throw new Unreadable(`cannot read the specs at ${at.name}: ${why(e)}`);
    throw e;
  }
}

/** One copy per key that has a plan: the best-ranked, the earliest found on a tie. */
function bestPlans(copies: Copy[]): Copy[] {
  const score = (c: Copy) => rank(c).reduce((n, b) => n * 2 + Number(b), 0);
  const out = new Map<string, Copy>();
  for (const c of copies) {
    if (c.plan === null) continue;
    const old = out.get(c.key);
    if (!old || score(c) < score(old)) out.set(c.key, c);
  }
  return [...out.values()];
}

function specIds(plan: Plan): string[] {
  return list(plan.header.specs ?? '');
}

/** Every area of the project's specs, each requirement with the keys that build it, and the open spec-level
 * items. A committed project's base that cannot be read gives `error` and no areas; it never throws.
 * `copies`: readCopies' answer, for the keys and the spec-level items. */
export function specIndex(p: Project, copies: Copy[]): SpecIndex {
  const out: SpecIndex = { enabled: p.specsDir !== null, error: null, base: null, baseCommit: null, areas: [],
    questions: [] };
  if (p.specsDir === null) return out;
  // every copy (worktrees, branches, the home), so the tab lists exactly what the headline counts
  out.questions = gather(p, copies).filter((i) => i.key === 'specs').map((i) => i.question);
  let source: Source;
  if (p.kind === 'private') {
    source = homeSource(p.specsDir);
  } else {
    try {
      const at = baseSource(p, p.specsDir, new Objects());
      source = at.source;
      out.base = at.label;
      out.baseCommit = at.commit;
    } catch (e) {
      if (e instanceof Unreadable) return { ...out, error: e.message };
      throw e;
    }
  }
  const keys = new Map<string, Set<string>>();
  const add = (id: string, key: string) => {
    if (!keys.has(id)) keys.set(id, new Set());
    keys.get(id)?.add(key);
  };
  for (const c of bestPlans(copies)) for (const id of specIds(parsePlan('plan.md', c.plan as string))) add(id, c.key);
  const texts = source.texts(source.names);
  for (const name of source.names) {
    const spec = parseSpec(source.where(name), texts[name] ?? '');
    const requirements = spec.requirements.filter((r) => !r.removed).map((r) => {
      if (r.planned && r.home) add(r.id, r.home);
      return { id: r.id, title: r.title, area: spec.area, planned: r.planned, keys: [...(keys.get(r.id) ?? [])].sort() };
    });
    out.areas.push({ area: spec.area, file: name, requirements });
  }
  return out;
}

/** The text of the spec file `file` (a name in the listing, as SpecIndex's `file`); null for any other name, or
 * when the specs cannot be read. */
export function specText(p: Project, file: string): string | null {
  if (p.specsDir === null) return null;
  let source: Source;
  try {
    source = p.kind === 'private' ? homeSource(p.specsDir) : baseSource(p, p.specsDir, new Objects()).source;
  } catch (e) {
    if (e instanceof Unreadable) return null;
    throw e;
  }
  return source.names.includes(file) ? (source.texts([file])[file] ?? null) : null;
}

/** The requirements `plan`'s `specs:` line names, in its order, each as the key's work sees it: a committed
 * project's from `branch` (the key's local branch) when it exists, else from the base; a private one's from the
 * home. `isNew`: not in `index`. An ID found nowhere, or only as a tombstone, is `missing`. `key` names the
 * work `plan` belongs to. */
export function keyRequirements(p: Project, key: string, plan: Plan, branch: string | null,
  index: SpecIndex): KeyRequirement[] {
  void key; // the plan and the branch already say where the key's requirements are
  const ids = specIds(plan);
  let source = EMPTY;
  let from: 'branch' | 'base' | 'home' = p.kind === 'private' ? 'home' : 'base';
  const objects = new Objects();
  try {
    if (p.specsDir === null || !ids.length) {
      // nothing to read
    } else if (p.kind === 'private') {
      source = homeSource(p.specsDir);
    } else {
      const commit = branch === null ? ''
        : git(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`], p.repo, false);
      if (commit) {
        source = treeSource(p, p.specsDir, commit, branch as string, objects);
        from = 'branch';
      } else {
        source = baseSource(p, p.specsDir, objects).source;
      }
    }
  } catch (e) {
    if (!(e instanceof Unreadable || e instanceof GitError)) throw e; // unreadable: every ID reads as missing
  }
  const found = new Map<string, { title: string; text: string }>();
  const texts = source.texts(source.names);
  for (const name of source.names) {
    const text = texts[name] ?? '';
    const lines = splitLines(text);
    for (const r of parseSpec(source.where(name), text).requirements) {
      if (r.removed || found.has(r.id)) continue;
      let end = r.line;
      while (end < lines.length && !NEXT_HEADING.test(lines[end])) end++;
      found.set(r.id, { title: r.title, text: lines.slice(r.line - 1, end).join('\n').trimEnd() });
    }
  }
  const known = new Set(index.areas.flatMap((a) => a.requirements.map((r) => r.id)));
  return ids.map((id) => {
    const hit = found.get(id);
    return hit ? { id, title: hit.title, text: hit.text, from, isNew: !known.has(id) } : { id, missing: true as const };
  });
}
