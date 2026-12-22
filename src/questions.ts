/** Work listing and question gathering, wherever the work lives. */
import path from 'node:path';
import { type Copy, type Project, rank, readCopies } from './store.ts';
import { type Question, isUnsettled, parsePlan, parseQuestions, progress } from './work.ts';

export interface Item {
  key: string;
  question: Question;
  location: string;
  checkedOut: boolean;
  /** the `repo:` line of the key's plan; null when there is none */
  repo: string | null;
}

export interface WorkRow {
  key: string;
  status: string;
  size: string;
  branch: string;
  /** the plan's `repo:` line; null when there is none */
  repo: string | null;
  location: string;
  done: number;
  open: number;
  blocked: number;
  questions: number;
  assumptions: number;
}

/** Orders two lists by their first difference, false before true; negative, 0 or positive. */
function compare(a: Array<boolean | number | string>, b: Array<boolean | number | string>): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = typeof a[i] === 'boolean' ? Number(a[i]) : a[i];
    const y = typeof b[i] === 'boolean' ? Number(b[i]) : b[i];
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return a.length - b.length;
}

/** One copy per key: the best-ranked, the earliest found on a tie. */
function best(copies: Copy[]): Copy[] {
  const out = new Map<string, Copy>();
  for (const c of copies) {
    const old = out.get(c.key);
    if (!old || compare(rank(c), rank(old)) < 0) out.set(c.key, c);
  }
  return [...out.values()];
}

/** Where `name` of a copy lives, for Question.path and Plan.path: an absolute path in a checkout or the home,
 * or `branch:<name>:<repo path>` (git's `<rev>:<path>`) on a branch. */
function source(p: Project, c: Copy, name: string): string {
  const file = c.key === 'specs' && p.specsDir !== null ? path.join(p.specsDir, '_questions.md')
    : path.join(p.workDir, c.key, name);
  const rel = path.relative(p.dataRoot, file); // a copy's location stands where dataRoot does
  return c.checkedOut ? path.join(c.location, rel) : `${c.location}:${rel.split(path.sep).join('/')}`;
}

/** The `repo:` line of a copy's plan; null when it has none. */
function repoOf(c: Copy): string | null {
  return c.plan === null ? null : parsePlan('plan.md', c.plan).header.repo?.trim() || null;
}

/** Every open question and unconfirmed assumption, one copy per (key, id); for `specs` per (id, title), since
 * two upkeep branches can each number an item Q3. `copies`: readCopies' answer, already read. */
export function gather(p: Project, copies?: Copy[]): Item[] {
  const found = new Map<string, [Array<boolean>, Item]>();
  for (const c of copies ?? readCopies(p)) {
    for (const q of parseQuestions(source(p, c, 'questions.md'), c.questions ?? '')) {
      const r = [isUnsettled(q), ...rank(c)]; // an item only moves open -> settled, so a settled copy wins
      const k = JSON.stringify([c.key, q.id, c.key === 'specs' ? q.title : '']);
      const old = found.get(k);
      if (!old || compare(r, old[0]) < 0) {
        found.set(k, [r, { key: c.key, question: q, location: c.location, checkedOut: c.checkedOut, repo: repoOf(c) }]);
      }
    }
  }
  const items = [...found.values()].map(([, i]) => i).filter((i) => isUnsettled(i.question));
  const qnum = (q: Question) => parseInt(q.id.slice(1), 10);
  items.sort((a, b) => compare([a.question.kind !== 'question', -a.question.blocks.length, a.key, qnum(a.question)],
    [b.question.kind !== 'question', -b.question.blocks.length, b.key, qnum(b.question)]));
  return items;
}

/** One row per key, from its best copy. `copies`: readCopies' answer, already read. */
export function workList(p: Project, copies?: Copy[]): WorkRow[] {
  const all = copies ?? readCopies(p);
  const items = gather(p, all);
  return best(all.filter((c) => c.plan !== null)).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((c) => {
    const plan = parsePlan(source(p, c, 'plan.md'), c.plan as string);
    const [done, open, blocked] = progress(plan);
    const mine = items.filter((i) => i.key === c.key).map((i) => i.question.kind);
    return { key: c.key, status: plan.status, size: plan.size, branch: plan.branch, repo: repoOf(c), location: c.location,
      done, open, blocked, questions: mine.filter((k) => k === 'question').length,
      assumptions: mine.filter((k) => k === 'assumption').length };
  });
}
