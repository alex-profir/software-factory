/** Record an owner's answer into a work's questions.md, plan.md and report.md: the text side of *Writing an answer*. */
import { BLOCKED, QUESTION, TASK } from './work.ts';

export interface Answer { id: string; verdict: 'answered' | 'confirmed' | 'overturned'; text: string; name: string; date: string }
/** `freed`: the tasks it unblocked; `newTask`: an overturn on a plan that is not a draft, which calls for a new task
 * and so counts as freeing one; `reopened`: that overturn set finished work back to building. */
export interface Recorded {
  questions: string;
  plan: string;
  report: string | null;
  freed: number[];
  newTask: boolean;
  reopened: boolean;
}

interface Line { text: string; eol: string }

const REOPENED = ['review', 'ready', 'done', 'partial'];
const BLOCKED_PREFIX = /^(- \[[ xX]\]\s+\d+\.\s+)BLOCKED\s*→\s*Q\d+:\s*/;

function toLines(text: string): Line[] {
  const parts = text.split(/(\r\n|\n|\r)/);
  const lines: Line[] = [];
  for (let i = 0; i < parts.length; i += 2) lines.push({ text: parts[i], eol: parts[i + 1] ?? '' });
  return lines;
}

function fromLines(lines: Line[]): string {
  return lines.map((l) => l.text + l.eol).join('');
}

/** The line ending the file uses, for a line added after one that has none. */
function eolOf(lines: Line[]): string {
  return lines.find((l) => l.eol)?.eol ?? '\n';
}

function setStatus(lines: Line[], status: string): void {
  for (let n = 1; n < lines.length && lines[n].text.trim(); n++) {
    if (/^status:/.test(lines[n].text)) lines[n].text = `status: ${status}`;
  }
}

/** null when the item is missing or no longer open. */
export function recordAnswer(questions: string, plan: string, report: string | null, a: Answer): Recorded | null {
  const q = toLines(questions);
  const at = q.findIndex((l) => {
    const m = QUESTION.exec(l.text);
    return m !== null && m[1] === a.id && m[3] === 'open';
  });
  if (at < 0) return null;
  let last = at;
  for (let i = at + 1; i < q.length && !q[i].text.startsWith('## Q'); i++) if (q[i].text.trim()) last = i;
  q[at].text = q[at].text.replace(/open(\s*)$/, `${a.verdict}$1`);
  const said = a.text.replace(/\s+/g, ' ').trim() || (a.verdict === 'confirmed' ? 'kept' : '');
  const added = { text: `answer: ${said} — ${a.name}, ${a.date}`, eol: q[last].eol };
  if (!q[last].eol) q[last].eol = eolOf(q);
  q.splice(last + 1, 0, added);

  const p = toLines(plan);
  const freed: number[] = [];
  let section = '';
  let blocked = 0;
  for (const line of p) {
    if (line.text.startsWith('## ')) section = line.text.slice(3).trim();
    const m = section === 'Tasks' ? TASK.exec(line.text) : null;
    const bm = m ? BLOCKED.exec(m[3]) : null;
    if (!m || !bm) continue;
    if (bm[1] === a.id) {
      line.text = line.text.replace(BLOCKED_PREFIX, '$1');
      freed.push(parseInt(m[2], 10));
    } else {
      blocked++;
    }
  }
  const status = p.slice(1).find((l) => /^status:/.test(l.text))?.text.replace(/^status:\s*/, '').trim();
  const newTask = a.verdict === 'overturned' && status !== 'draft';
  const reopened = newTask && REOPENED.includes(status ?? '');
  if (reopened || (status === 'parked' && blocked === 0)) setStatus(p, 'building');

  let out = report;
  if (report !== null && a.verdict === 'confirmed') {
    const suffix = new RegExp(` · unconfirmed \\(${a.id}\\)(?=[ \\t]*$)`);
    const r = toLines(report);
    for (const line of r) line.text = line.text.replace(suffix, '');
    out = fromLines(r);
  }
  return { questions: fromLines(q), plan: fromLines(p), report: out, freed, newTask, reopened };
}
