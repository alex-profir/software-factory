/** Work files: plan.md, questions.md, report.md, review-<n>.md. */
import path from 'node:path';
import { readHeader, readLines, splitLines } from './specs.ts';
import { literal, splitMax } from './text.ts';

export const STATUSES = ['draft', 'approved', 'building', 'parked', 'review', 'ready', 'done', 'partial'];
export const SIZES = ['small', 'normal'];
export const REVIEW_VERDICTS = ['changes requested', 'no blocking findings']; // a reviewer's may also be 'no verdict'
export const SEVERITIES = ['blocker', 'should-fix', 'nit'];

const H1 = /^#\s+(\S+)(?:\s+(.*?))?\s*$/;
export const TASK = /^- \[( |x|X)\]\s+(\d+)\.\s+(.*?)\s*$/;
export const BLOCKED = /^BLOCKED\s*→\s*(Q\d+):\s*(.*)$/;
export const QUESTION = /^##\s+(Q\d+)\s*·\s*(\w+)\s*·\s*(\w+)\s*$/;
const REVIEW_H1 = /^#\s+(\S+)\s+review round\s+(\d+)\s*$/;
const HASH = /^[0-9a-f]{40}$/;
const FIELD = /^(touches|blocks|from|answer):\s*(.*?)\s*$/;

export type LineError = [number, string];

export interface Task {
  number: number;
  done: boolean;
  blockedOn: string | null;
  text: string;
  line: number;
}

export interface Plan {
  key: string;
  title: string;
  header: Record<string, string>;
  tasks: Task[];
  path: string;
  errors: LineError[];
  status: string;
  size: string;
  /** `medium` when the header has none. */
  risk: string;
  surfaces: string[];
  branch: string;
  approved: string;
  /** The non-blank lines under `## Done means`, without a leading `- ` or `* `. */
  doneMeans: string[];
}

export interface Question {
  id: string;
  kind: string;
  status: string;
  touches: string[];
  blocks: number[];
  /** The `from:` value: the item whose answer raised this one, `''` when absent. */
  from: string;
  title: string;
  /** The `answer:` value, `''` while unsettled. */
  answer: string;
  /** The numbered option lines under the question text, in order. */
  options: Option[];
  path: string;
  line: number;
}

/** One numbered option of a question: `<n>. <label>[ (recommended)] — <explanation>`. */
export interface Option {
  label: string;
  explanation: string;
  recommended: boolean;
}

export interface Report {
  key: string;
  status: string;
  notDone: Array<[string, string | null, number]>;
  path: string;
}

export interface Reviewer {
  name: string;
  model: string;
  effort: string;
  verdict: string;
}

export interface Review {
  key: string;
  round: number;
  header: Record<string, string>;
  reviewers: Reviewer[];
  kept: Array<[string, string, string]>;
  dropped: Array<[string, string, string, string]>;
  path: string;
  errors: LineError[];
  verdict: string;
}

/** [key, title] from the H1 on line 1, or null when it is missing. */
function title(lines: string[]): [string, string] | null {
  const m = lines.length ? H1.exec(lines[0]) : null;
  return m ? [m[1], m[2] ?? ''] : null;
}

export function list(value: string): string[] {
  return value.split(',').map((p) => p.trim()).filter(Boolean);
}

function folderName(file: string): string {
  return path.basename(path.dirname(file));
}

function makePlan(key: string, ttl: string, header: Record<string, string>, tasks: Task[], file: string,
  errors: LineError[], doneMeans: string[] = []): Plan {
  return {
    key, title: ttl, header, tasks, path: file, errors, doneMeans,
    status: header.status ?? '', size: header.size ?? '', risk: header.risk || 'medium',
    surfaces: list(header.surfaces ?? ''), branch: header.branch ?? '', approved: header.approved ?? '',
  };
}

/** `text` stands in for the file's content, e.g. a file read from a branch with git show. */
export function parsePlan(file: string, text?: string): Plan {
  const lines = text === undefined ? readLines(file) : splitLines(text);
  const errors: LineError[] = [];
  if (lines === null) return makePlan(folderName(file), '', {}, [], file, [[0, 'cannot read the file']]);
  const head = title(lines);
  if (head === null) errors.push([1, "first line must be '# <KEY> <title>'"]);
  const [header, bad] = readHeader(lines);
  errors.push(...bad);
  if (!header.status) errors.push([2, 'no status line']);
  else if (!STATUSES.includes(header.status)) errors.push([2, `unknown status '${header.status}'`]);
  if (header.size && !SIZES.includes(header.size)) errors.push([2, `unknown size '${header.size}'`]);
  const tasks: Task[] = [];
  const doneMeans: string[] = [];
  let section = '';
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (raw.startsWith('## ')) {
      section = raw.slice(3).trim();
    } else if (section === 'Done means' && !raw.startsWith('#')) {
      const outcome = raw.trim().replace(/^[-*]\s+/, '');
      if (outcome) doneMeans.push(outcome);
    } else if (section === 'Tasks' && raw.startsWith('- [')) {
      const m = TASK.exec(raw);
      if (!m) {
        errors.push([n, `task must look like '- [ ] N. text': ${raw.trim()}`]);
        return;
      }
      let txt = m[3];
      let blocked: string | null = null;
      const bm = BLOCKED.exec(txt);
      if (bm) {
        blocked = bm[1];
        txt = bm[2];
      }
      tasks.push({ number: parseInt(m[2], 10), done: m[1] !== ' ', blockedOn: blocked, text: txt, line: n });
    }
  });
  if (!tasks.length) errors.push([0, 'no tasks under "## Tasks"']);
  const [key, ttl] = head ?? [folderName(file), ''];
  return makePlan(key, ttl, header, tasks, file, errors, doneMeans);
}

/** [done, open and not blocked, blocked] */
export function progress(plan: Plan): [number, number, number] {
  const done = plan.tasks.filter((t) => t.done).length;
  const blocked = plan.tasks.filter((t) => !t.done && t.blockedOn).length;
  return [done, plan.tasks.length - done - blocked, blocked];
}

export function parseQuestions(file: string, text?: string): Question[] {
  const lines = (text === undefined ? readLines(file) : splitLines(text)) ?? [];
  const out: Question[] = [];
  let current: Question | null = null;
  lines.forEach((raw, i) => {
    if (raw.startsWith('## ')) {
      const m = QUESTION.exec(raw);
      current = m ? {
        id: m[1], kind: m[2], status: m[3], touches: [], blocks: [], from: '', title: '', answer: '', options: [],
        path: file, line: i + 1,
      } : null;
      if (current) out.push(current);
    } else if (current !== null && raw.trim()) {
      const fm = FIELD.exec(raw);
      if (fm && fm[1] === 'touches') current.touches = list(fm[2]);
      else if (fm && fm[1] === 'blocks') current.blocks = list(fm[2]).filter((p) => /^\d+$/.test(p)).map(Number);
      else if (fm && fm[1] === 'from') current.from = fm[2];
      else if (fm && fm[1] === 'answer') current.answer = fm[2];
      else if (!fm && !current.title) current.title = raw.trim();
      else if (!fm) {
        const option = parseOption(raw);
        if (option) current.options.push(option);
      }
    }
  });
  return out;
}

/** The recommended mark on an option line, in any case: Claude Code's own picker writes `(Recommended)`. */
export const RECOMMENDED = /\s*\(recommended\)/i;

/** Reads an option line. Split at the first ` — `: the left part, minus ` (recommended)`, is the label; the right
 * part is the explanation. A line with no ` — ` (the old form) is all label, and recommended is whether the mark
 * appears anywhere in it. The mark is matched in any case. `null` for a line that is not a numbered option. */
export function parseOption(line: string): Option | null {
  const m = /^\d+\.\s+(.*?)\s*$/.exec(line);
  if (m === null) return null;
  const at = m[1].indexOf(' — ');
  const label = at < 0 ? m[1] : m[1].slice(0, at);
  return {
    label: label.replace(RECOMMENDED, '').trim(),
    explanation: at < 0 ? '' : m[1].slice(at + 3),
    recommended: RECOMMENDED.test(label),
  };
}

export function isUnsettled(q: Question): boolean {
  return q.status === 'open';
}

export function parseReport(file: string): Report {
  const lines = readLines(file) ?? [];
  const head = title(lines);
  const stem = path.basename(file, path.extname(file));
  const key = head ? head[0] : (stem !== 'report' ? stem : folderName(file));
  const notDone: Array<[string, string | null, number]> = [];
  let section = '';
  lines.forEach((raw, i) => {
    if (raw.startsWith('## ')) {
      section = raw.slice(3).trim();
    } else if (section === 'Not done' && raw.startsWith('- ')) {
      const body = raw.slice(2);
      const at = body.lastIndexOf('→');
      if (at >= 0) notDone.push([body.slice(0, at).trim(), body.slice(at + 1).trim() || null, i + 1]);
      else notDone.push([body.trim(), null, i + 1]);
    }
  });
  return { key, status: readHeader(lines)[0].status ?? '', notDone, path: file };
}

/** `text` stands in for the file's content, e.g. a file read from a branch with git show. */
export function parseReview(file: string, text?: string): Review {
  const lines = text === undefined ? readLines(file) : splitLines(text);
  const mk = (key: string, round: number, header: Record<string, string>, reviewers: Reviewer[],
    kept: Review['kept'], dropped: Review['dropped'], errors: LineError[]): Review =>
    ({ key, round, header, reviewers, kept, dropped, path: file, errors, verdict: header.verdict ?? '' });
  if (lines === null) return mk(folderName(file), 0, {}, [], [], [], [[0, 'cannot read the file']]);
  const errors: LineError[] = [];
  const m = lines.length ? REVIEW_H1.exec(lines[0]) : null;
  let key: string;
  let round: number;
  if (m) {
    key = m[1];
    round = parseInt(m[2], 10);
  } else {
    errors.push([1, "first line must be '# <KEY> review round <n>'"]);
    const stem = /(\d+)$/.exec(path.basename(file, path.extname(file)));
    key = folderName(file);
    round = stem ? parseInt(stem[1], 10) : 0;
  }
  const [header, bad] = readHeader(lines);
  errors.push(...bad);
  if (!REVIEW_VERDICTS.includes(header.verdict)) {
    errors.push([2, `verdict must be ${REVIEW_VERDICTS.join(' | ')} (got ${literal(header.verdict ?? '')})`]);
  }
  if (!HASH.test(header.commit ?? '')) {
    errors.push([2, `commit must be 40 hex characters (got ${literal(header.commit ?? '')})`]);
  }
  const reviewers: Reviewer[] = [];
  const kept: Review['kept'] = [];
  const dropped: Review['dropped'] = [];
  let section = '';
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (raw.startsWith('## ')) {
      section = raw.slice(3).trim();
      return;
    }
    if (!raw.startsWith('- ') || !['Reviewers', 'Kept', 'Dropped'].includes(section)) return;
    const parts = splitMax(raw.slice(2), ' · ', section === 'Reviewers' ? 3 : 2).map((p) => p.trim());
    if (parts.length !== (section === 'Reviewers' ? 4 : 3)) {
      const shape = section === 'Reviewers' ? 'name · model · effort · verdict'
        : 'severity · path:line · problem';
      errors.push([n, `${section} line must look like '- ${shape}': ${raw.trim()}`]);
      return;
    }
    if (section === 'Reviewers') {
      if (![...REVIEW_VERDICTS, 'no verdict'].includes(parts[3])) {
        errors.push([n, `reviewer verdict must be ${REVIEW_VERDICTS.join(' | ')} | no verdict (got ${literal(parts[3])})`]);
      }
      reviewers.push({ name: parts[0], model: parts[1], effort: parts[2], verdict: parts[3] });
      return;
    }
    if (!SEVERITIES.includes(parts[0])) {
      errors.push([n, `severity must be ${SEVERITIES.join(' | ')} (got ${literal(parts[0])})`]);
    }
    if (section === 'Kept') {
      kept.push([parts[0], parts[1], parts[2]]);
    } else {
      const at = parts[2].indexOf(' — ');
      if (at < 0) errors.push([n, `Dropped line must end '— <why dropped>': ${raw.trim()}`]);
      const problem = at < 0 ? parts[2] : parts[2].slice(0, at);
      const why = at < 0 ? '' : parts[2].slice(at + 3);
      dropped.push([parts[0], parts[1], problem.trim(), why.trim()]);
    }
  });
  return mk(key, round, header, reviewers, kept, dropped, errors);
}
