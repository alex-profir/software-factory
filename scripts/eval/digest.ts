/** What happened in a session, read from its recorded messages. Dev only: nothing under src/ imports this. */
import { type ModelTokens, type SessionUsage, activityLine, sessionUsage } from '../../src/session.ts';
import { END_STATUS, type Stage } from './trial.ts';

/** One line of `messages/<n>.jsonl`: a message of the session and when it arrived. */
export interface Stamped { at: string; msg: Record<string, unknown> }

export interface ToolCall {
  id: string;
  name: string;
  /** what `activityLine` shows after the name */
  detail: string;
  /** 'main', or the tool_use id of the sub-agent that made the call */
  agent: string;
  at: string;
  /** from the assistant message to the user message carrying the tool's result; null when no result came */
  ms: number | null;
}

export interface AgentTokens { input: number; cacheRead: number; cacheWrite: number }

export interface SubAgent { id: string; description: string; type: string; model: string | null; tokens: AgentTokens }

export interface SessionDigest {
  sessionId: string | null;
  plugins: { name: string; path: string }[];
  model: string | null;
  tools: ToolCall[];
  skills: string[];
  references: string[];
  agents: SubAgent[];
  mainTokens: AgentTokens;
  usage: SessionUsage | null;
  startedAt: string;
  endedAt: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number => Number(v) || 0;

/** Tools, skills, references, sub-agents and tokens of a session. Output tokens are left out per agent (a message's
 * count is not reliable); the result's `modelUsage` has them in `usage`. */
export function digestSession(lines: Stamped[]): SessionDigest {
  const d: SessionDigest = { sessionId: null, plugins: [], model: null, tools: [], skills: [], references: [],
    agents: [], mainTokens: { input: 0, cacheRead: 0, cacheWrite: 0 }, usage: null,
    startedAt: lines[0]?.at ?? '', endedAt: lines[lines.length - 1]?.at ?? '' };
  const tokens = new Map<string, AgentTokens>(); // by agent: 'main' or a tool_use id
  const seen = new Set<string>(); // assistant message ids whose usage is counted
  const calls = new Map<string, ToolCall>();
  let cwd = '/';

  for (const { at, msg } of lines) {
    if (msg.type === 'system' && msg.subtype === 'init') {
      d.sessionId = str(msg.session_id);
      d.model = str(msg.model);
      cwd = str(msg.cwd) ?? cwd;
      const plugins = Array.isArray(msg.plugins) ? msg.plugins : [];
      d.plugins = plugins.filter(isObj).map((p) => ({ name: str(p.name) ?? '', path: str(p.path) ?? '' }));
    } else if (msg.type === 'assistant' && isObj(msg.message)) {
      const agent = str(msg.parent_tool_use_id) ?? 'main';
      const { id, usage, content } = msg.message;
      if (isObj(usage) && (typeof id !== 'string' || !seen.has(id))) {
        if (typeof id === 'string') seen.add(id);
        const t = tokens.get(agent) ?? { input: 0, cacheRead: 0, cacheWrite: 0 };
        t.input += num(usage.input_tokens);
        t.cacheRead += num(usage.cache_read_input_tokens);
        t.cacheWrite += num(usage.cache_creation_input_tokens);
        tokens.set(agent, t);
      }
      for (const b of Array.isArray(content) ? content : []) {
        if (!isObj(b) || b.type !== 'tool_use' || typeof b.id !== 'string' || typeof b.name !== 'string') continue;
        const input = isObj(b.input) ? b.input : {};
        const line = activityLine({ type: 'tool_use', name: b.name, input }, cwd) ?? b.name;
        const call: ToolCall = { id: b.id, name: b.name, detail: line.slice(b.name.length).trim(), agent, at, ms: null };
        d.tools.push(call);
        calls.set(b.id, call);
        if (b.name === 'Skill' && str(input.skill)) d.skills.push(String(input.skill));
        const file = str(input.file_path);
        if (b.name === 'Read' && file?.includes('/references/')) d.references.push(file);
        if (b.name === 'Agent' || b.name === 'Task') {
          d.agents.push({ id: b.id, description: str(input.description) ?? '', type: str(input.subagent_type) ?? '',
            model: str(input.model), tokens: { input: 0, cacheRead: 0, cacheWrite: 0 } });
        }
      }
    } else if (msg.type === 'user' && isObj(msg.message) && Array.isArray(msg.message.content)) {
      for (const b of msg.message.content) {
        const call = isObj(b) && b.type === 'tool_result' ? calls.get(String(b.tool_use_id)) : undefined;
        if (call && call.ms === null) call.ms = Date.parse(at) - Date.parse(call.at);
      }
    } else if (msg.type === 'result') {
      d.usage = sessionUsage(msg);
    }
  }
  d.mainTokens = tokens.get('main') ?? d.mainTokens;
  for (const a of d.agents) a.tokens = tokens.get(a.id) ?? a.tokens;
  return d;
}

/** The plan as one commit on the branch left it. */
export interface PlanMark { at: string; commit: string; status: string; ticked: number; total: number }

/** Where a trial's time and tokens went while the plan was in one state. */
export interface Phase {
  /** `<status> <ticked>/<total>`, or `after stage end` from the commit that set the stage's end status */
  plan: string;
  ms: number;
  tokens: AgentTokens;
  tools: number;
}

/** One `session_end` event of the runner. */
export interface RunnerSession { n: number; end: string; minutes: number; costUsd: number | null }

/** A finding kept in a review round (`## Kept` of work/<key>/review-<n>.md). */
export interface Finding { round: number; severity: string; file: string; from: number | null; to: number | null; line: string }

/** A reviewer a review round started (`## Reviewers` of work/<key>/review-<n>.md). */
export interface ReviewerRun { round: number; name: string; model: string; effort: string }

/** The kept findings and the reviewers of review rounds, from each round's number and its review-<n>.md text, by the
 * grammar in skills/guide/references/formats.md (`- <severity> · <path:line> · <problem>`, `- <name> · <model> ·
 * <effort> · <verdict>`). A place may be `path`, `path:line` or `path:from-to`. */
export function readReviews(rounds: { round: number; text: string }[]): { kept: Finding[]; reviewers: ReviewerRun[] } {
  const kept: Finding[] = [];
  const reviewers: ReviewerRun[] = [];
  for (const { round, text } of [...rounds].sort((a, b) => a.round - b.round)) {
    let section = '';
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trimEnd();
      if (line.startsWith('## ')) {
        section = line.slice(3).trim();
        continue;
      }
      if (!line.startsWith('- ')) continue;
      const parts = line.slice(2).split(' · ').map((x) => x.trim());
      if (section === 'Reviewers' && parts.length >= 3) {
        reviewers.push({ round, name: parts[0]!, model: parts[1]!, effort: parts[2]! });
      } else if (section === 'Kept' && parts.length >= 3) {
        const m = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/.exec(parts[1]!)!;
        const from = m[2] === undefined ? null : Number(m[2]);
        kept.push({ round, severity: parts[0]!, file: m[1]!, from, to: m[3] === undefined ? from : Number(m[3]), line });
      }
    }
  }
  return { kept, reviewers };
}

/** How many lines a finding may sit from a planted problem's lines and still be that problem. */
export const FALSE_ALARM_SLACK = 5;

/** The kept findings that match no planted problem: not in any problem's file, or more than `slack` lines from all of
 * that file's problems' lines (`"7-9"` or `"9"`). A finding with no line matches when its file holds a problem. A
 * coarse matcher, reported apart from the exact score and never used by the keep-or-revert rule. */
export function falseAlarms(kept: Finding[], problems: { file: string; lines: string }[], slack = FALSE_ALARM_SLACK): Finding[] {
  return kept.filter((f) => !problems.some((p) => {
    if (p.file !== f.file) return false;
    if (f.from === null) return true;
    const [a, b = a] = p.lines.split('-').map(Number) as [number, number?];
    return f.from <= b + slack && (f.to ?? f.from) >= a - slack;
  }));
}

export interface TrialRecord {
  stage: Stage;
  key: string;
  n: number;
  /** the runner's result, or 'stage-end', 'timeout', 'usage-limit', 'interrupted' */
  outcome: string;
  partial: boolean;
  /** why the trial is void; null when it is not */
  void: string | null;
  timeMs: number;
  costUsd: number;
  models: Record<string, ModelTokens>;
  /** build and e2e: each hidden acceptance test's name → passed */
  acceptance: Record<string, boolean>;
  /** review: the planted problems whose hidden test passes after the stage, and those whose test does not */
  caught: string[];
  missed: string[];
  /** review: the kept findings that match no planted problem by file and line (`falseAlarms`), each as
   * `round <n>: <its line>`; judged, not exact, so never part of the keep-or-revert rule. Absent in older records. */
  falseAlarms?: { count: number; findings: string[] } | null;
  /** the reviewers each review round started, from its review-<n>.md. Absent in older records. */
  reviewers?: ReviewerRun[];
  sessions: SessionDigest[];
  /** what else a reader should know, such as a hidden test file that timed out or a session that sent no result */
  notes: string[];
  /** the plan at each commit on the branch that changed it, oldest first */
  plan: PlanMark[];
  phases: Phase[];
  runner: RunnerSession[];
}

export const AFTER_END = 'after stage end';

const planLabel = (m: PlanMark) => `${m.status} ${m.ticked}/${m.total}`;

/** The plan's state at `ms`: the last mark at or before it (the first mark for a time before all of them). */
function markAt(marks: PlanMark[], ms: number): PlanMark | null {
  let found: PlanMark | null = marks[0] ?? null;
  for (const m of marks) if (Date.parse(m.at) <= ms) found = m;
  return found;
}

/** Each session's wall time (the gap after each message counts for the plan state at that message), tokens and
 * tool calls, by the plan's state at the time. From the commit that set `endStatus` on, everything counts as
 * `after stage end`: what a session did past the stage before it was stopped. In order of first appearance. */
export function phaseBreakdown(sessions: Stamped[][], marks: PlanMark[], endStatus: string | null): Phase[] {
  const endMark = endStatus === null ? undefined : marks.find((m) => m.status === endStatus);
  const endMs = endMark ? Date.parse(endMark.at) : Infinity;
  const phases = new Map<string, Phase>();
  const phase = (ms: number): Phase => {
    const mark = markAt(marks, ms);
    const plan = ms >= endMs ? AFTER_END : mark ? planLabel(mark) : 'no plan';
    let p = phases.get(plan);
    if (!p) phases.set(plan, p = { plan, ms: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0 }, tools: 0 });
    return p;
  };
  for (const lines of sessions) {
    const seen = new Set<string>();
    lines.forEach(({ at, msg }, i) => {
      const ms = Date.parse(at);
      const p = phase(ms);
      const next = lines[i + 1];
      if (next) p.ms += Math.max(0, Date.parse(next.at) - ms);
      if (msg.type !== 'assistant' || !isObj(msg.message)) return;
      const { id, usage, content } = msg.message;
      if (isObj(usage) && (typeof id !== 'string' || !seen.has(id))) {
        if (typeof id === 'string') seen.add(id);
        p.tokens.input += num(usage.input_tokens);
        p.tokens.cacheRead += num(usage.cache_read_input_tokens);
        p.tokens.cacheWrite += num(usage.cache_creation_input_tokens);
      }
      for (const b of Array.isArray(content) ? content : []) if (isObj(b) && b.type === 'tool_use') p.tools += 1;
    });
  }
  return [...phases.values()];
}

const n0 = (x: number) => Math.round(x).toLocaleString('en-US');
const mins = (ms: number) => `${(ms / 60000).toFixed(1)}`;
const usd = (x: number) => `$${x.toFixed(2)}`;
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function table(head: string[], rows: string[][]): string {
  if (!rows.length) return '(none)\n';
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') + '\n';
}

/** The trial's score in a few words: acceptance tests passed, or planted problems caught. */
export function scoreLine(t: TrialRecord): string {
  if (t.void !== null) return 'void';
  if (t.stage === 'review') {
    const all = t.caught.length + t.missed.length;
    return all ? `caught ${t.caught.length}/${all}` : 'not scored';
  }
  const results = Object.values(t.acceptance);
  if (!results.length) return 'not scored';
  return `acceptance ${results.filter(Boolean).length}/${results.length}`;
}

/** A trial's record as a page a person can read: totals, sessions, phases, skills, sub-agents, the score. */
export function summaryMarkdown(t: TrialRecord): string {
  const out: string[] = [];
  const first = t.sessions[0] ? Date.parse(t.sessions[0].startedAt) : 0;
  const rel = (at: string) => `+${mins(Date.parse(at) - first)}`;
  const end = END_STATUS[t.stage];
  const endMark = end === null ? undefined : t.plan.find((m) => m.status === end);
  const endMs = endMark ? Date.parse(endMark.at) : Infinity;
  const late = (at: string) => Date.parse(at) >= endMs;
  out.push(`# ${t.stage} · ${t.key} · trial ${t.n}\n`);
  out.push(`- Outcome: **${t.outcome}**${t.partial ? ' (partial)' : ''}`);
  if (t.void !== null) out.push(`- **Void:** ${t.void}`);
  out.push(`- Time: ${mins(t.timeMs)} min · Cost: ${usd(t.costUsd)} · Sessions: ${t.sessions.length}`);
  out.push(`- Score: ${scoreLine(t)}`);
  for (const note of t.notes) out.push(`- Note: ${note}`);
  out.push('');

  out.push('## Score\n');
  if (t.stage === 'review') {
    out.push(`Caught: ${t.caught.join(', ') || 'none'}  \nMissed: ${t.missed.join(', ') || 'none'}\n`);
    if (t.falseAlarms) {
      out.push(`False alarms: ${t.falseAlarms.count} (kept findings not within ${FALSE_ALARM_SLACK} lines of a planted problem in `
        + 'the same file; matched by place, not by meaning, and apart from the exact score)\n');
      for (const f of t.falseAlarms.findings) out.push(`- ${f}`);
      if (t.falseAlarms.findings.length) out.push('');
    }
  } else {
    out.push(table(['acceptance test', 'passed'], Object.entries(t.acceptance).map(([k, v]) => [k, v ? 'yes' : '**no**'])));
  }

  if (t.reviewers?.length) {
    out.push('## Reviewers\n');
    out.push(table(['round', 'reviewer', 'model', 'effort'], t.reviewers.map((r) => [String(r.round), r.name, r.model, r.effort])));
  }

  out.push('## Tokens by model\n');
  const models = Object.entries(t.models);
  const sum = (f: (m: (typeof models)[number][1]) => number) => models.reduce((a, [, m]) => a + f(m), 0);
  out.push(table(['model', 'input', 'output', 'cache read', 'cache write', 'cost'], [
    ...models.map(([name, m]) => [name, n0(m.input), n0(m.output), n0(m.cacheRead), n0(m.cacheWrite), usd(m.costUsd)]),
    ...(models.length > 1 ? [['all', n0(sum((m) => m.input)), n0(sum((m) => m.output)), n0(sum((m) => m.cacheRead)),
      n0(sum((m) => m.cacheWrite)), usd(sum((m) => m.costUsd))]] : []),
  ]));

  out.push('## Sessions\n');
  const planAt = (at: string) => {
    const m = markAt(t.plan, Date.parse(at));
    return m ? planLabel(m) : '';
  };
  out.push(table(['#', 'start', 'minutes', 'end', 'plan at start', 'plan at end', 'model', 'turns', 'cost'],
    t.sessions.map((s, i) => {
      const cost = s.usage ? Object.values(s.usage.models).reduce((a, m) => a + m.costUsd, 0) : null;
      return [String(i + 1), rel(s.startedAt), mins(Date.parse(s.endedAt) - Date.parse(s.startedAt)),
        t.runner[i]?.end ?? '', planAt(s.startedAt), planAt(s.endedAt), s.model ?? '', s.usage ? String(s.usage.turns) : '',
        cost === null ? 'no result' : usd(cost)];
    })));

  out.push('## By plan state\n\nTime, input tokens and tool calls while the plan was in each state (all sessions, sub-agents included).\n');
  out.push(table(['plan at the time', 'minutes', 'input', 'cache read', 'cache write', 'tool calls'],
    t.phases.map((p) => [p.plan, mins(p.ms), n0(p.tokens.input), n0(p.tokens.cacheRead), n0(p.tokens.cacheWrite),
      String(p.tools)])));

  out.push('## By skill\n');
  const skills = new Map<string, { calls: number; sessions: Set<number>; late: number }>();
  t.sessions.forEach((s, i) => {
    const calls = s.tools.filter((c) => c.name === 'Skill');
    s.skills.forEach((name, j) => {
      const e = skills.get(name) ?? { calls: 0, sessions: new Set<number>(), late: 0 };
      e.calls += 1;
      e.sessions.add(i + 1);
      if (calls[j] && late(calls[j].at)) e.late += 1;
      skills.set(name, e);
    });
  });
  out.push(table(['skill', 'calls', 'sessions', AFTER_END], [...skills].map(([name, e]) =>
    [name, String(e.calls), [...e.sessions].join(', '), e.late ? String(e.late) : ''])));

  out.push('## Sub-agents\n');
  out.push(table(['session', 'started', 'description', 'type', 'model', 'input', 'cache read', 'cache write', 'minutes', AFTER_END],
    t.sessions.flatMap((s, i) => s.agents.map((a) => {
      const call = s.tools.find((c) => c.id === a.id);
      return [String(i + 1), call ? rel(call.at) : '', a.description, a.type, a.model ?? '(inherits)', n0(a.tokens.input),
        n0(a.tokens.cacheRead), n0(a.tokens.cacheWrite), call?.ms == null ? '' : mins(call.ms),
        call && late(call.at) ? 'yes' : ''];
    }))));

  out.push('## Tools\n');
  const tools = new Map<string, { calls: number; ms: number; late: number }>();
  for (const s of t.sessions) {
    for (const c of s.tools) {
      const e = tools.get(c.name) ?? { calls: 0, ms: 0, late: 0 };
      e.calls += 1;
      e.ms += c.ms ?? 0;
      if (late(c.at)) e.late += 1;
      tools.set(c.name, e);
    }
  }
  out.push(table(['tool', 'calls', 'seconds', AFTER_END], [...tools].sort((a, b) => b[1].ms - a[1].ms)
    .map(([name, e]) => [name, String(e.calls), (e.ms / 1000).toFixed(0), e.late ? String(e.late) : ''])));

  out.push('## Slowest tool calls\n');
  const slow = t.sessions.flatMap((s, i) => s.tools.map((c) => ({ c, i })))
    .filter(({ c }) => c.ms !== null && c.name !== 'Agent' && c.name !== 'Task')
    .sort((a, b) => (b.c.ms ?? 0) - (a.c.ms ?? 0)).slice(0, 10);
  out.push(table(['session', 'at', 'agent', 'tool', 'detail', 'seconds'], slow.map(({ c, i }) =>
    [String(i + 1), rel(c.at), c.agent === 'main' ? 'main' : 'sub-agent', c.name, c.detail.slice(0, 80),
      ((c.ms ?? 0) / 1000).toFixed(0)])));

  out.push('## References read\n');
  const refs = new Map<string, number>();
  for (const s of t.sessions) for (const r of s.references) refs.set(r, (refs.get(r) ?? 0) + 1);
  out.push(table(['file', 'reads'], [...refs].map(([f, k]) => [f.replace(/^.*\/skills\//, 'skills/'), String(k)])));
  return out.join('\n');
}

/** The trials of one stage and key side by side. */
export function trialsMarkdown(trials: TrialRecord[]): string {
  if (!trials.length) return '';
  const { stage, key } = trials[0];
  const models = [...new Set(trials.flatMap((t) => Object.keys(t.models)))].sort();
  const tokens = (m: ModelTokens | undefined) => m
    ? `in ${n0(m.input)} · out ${n0(m.output)} · read ${n0(m.cacheRead)} · write ${n0(m.cacheWrite)}` : '';
  const rows: string[][] = [
    ['outcome', ...trials.map((t) => t.outcome + (t.partial ? ' (partial)' : ''))],
    ['void', ...trials.map((t) => t.void ?? '')],
    ['score', ...trials.map(scoreLine)],
    ...(stage === 'review' ? [['false alarms', ...trials.map((t) => (t.falseAlarms ? String(t.falseAlarms.count) : ''))]] : []),
    ['minutes', ...trials.map((t) => mins(t.timeMs))],
    ['cost', ...trials.map((t) => usd(t.costUsd))],
    ['sessions', ...trials.map((t) => String(t.sessions.length))],
    ['sub-agents', ...trials.map((t) => String(t.sessions.reduce((a, s) => a + s.agents.length, 0)))],
    ...models.map((m) => [m, ...trials.map((t) => tokens(t.models[m]))]),
  ];
  return `# ${stage} · ${key} · ${trials.length} trial${trials.length === 1 ? '' : 's'}\n\n`
    + table(['', ...trials.map((t) => `trial ${t.n}`)], rows);
}
