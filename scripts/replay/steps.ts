/** The scripted-session engine: one step per session, each with optional side effects in the session's folder and
 * the messages the engine reads. The runner tests (test/fake-session.ts)
 * and the replay share it. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { SessionMessage, SessionSpec } from '../../src/session.ts';

export interface Step {
  /** task numbers to tick in the plan */
  tick?: number[];
  status?: string;
  /** {path: text} written and committed with the plan */
  commit?: Record<string, string>;
  /** that commit's message; `fake session <n>` when absent */
  message?: string;
  /** a file left uncommitted */
  touch?: string;
  editApproved?: boolean;
  /** an assistant message whose usage holds this many context tokens */
  tokens?: number;
  /** wait for the engine's abort after that message, then deliver the result */
  hang?: boolean;
  /** the `error` of an assistant message */
  error?: string;
  /** stderr, and the result's text */
  text?: string;
  /** seconds since the epoch, on a rejected rate_limit_event before the error */
  resetsAt?: number;
  /** query() throws this before any message */
  throws?: string;
  /** a `modelUsage` object for the result, with num_turns 3, duration_ms 1000 and duration_api_ms 800 */
  usage?: Record<string, unknown>;
  /** the init message's session_id */
  sessionId?: string;
  servers?: Array<{ name: string; status: string }>;
  plugins?: string[];
  run?: (cwd: string) => void;
  /** tool calls and texts of the main agent, one assistant message before the step's side effects */
  tools?: Block[];
  /** the same, from a sub-agent (parent_tool_use_id set) */
  subTools?: Block[];
  /** tool calls and texts of the main agent and a sub-agent, interleaved, in this order; after `tools` and
   * `subTools` */
  blocks?: Array<{ main: Block } | { sub: Block }>;
}

export type Block = { name: string; input: Record<string, unknown> } | { text: string };

/** The parent_tool_use_id of a sub-agent's messages. */
const SUB = 'toolu_sub';

/** The step's tool and text blocks in order, as runs of one agent each ([blocks, parent_tool_use_id]): `tools`,
 * `subTools`, then `blocks`, split where the agent changes. */
function agentRuns(step: Step): Array<[Block[], string | null]> {
  const runs: Array<[Block[], string | null]> = [];
  if (step.tools) runs.push([step.tools, null]);
  if (step.subTools) runs.push([step.subTools, SUB]);
  let last: [Block[], string | null] | undefined;
  for (const b of step.blocks ?? []) {
    const [block, parent] = 'sub' in b ? [b.sub, SUB] : [b.main, null];
    if (last === undefined || last[1] !== parent) runs.push(last = [[], parent]);
    last[0].push(block);
  }
  return runs;
}

function contentBlock(b: Block, i: number): unknown {
  return 'text' in b ? { type: 'text', text: b.text } : { type: 'tool_use', id: `toolu_${i}`, name: b.name, input: b.input };
}

/** Git in `cwd`; its output. `loud`: a failure throws with git's message. Else a failure is ignored, as the runner
 * tests' steps commit the plan whether or not it changed. */
function gitStep(cwd: string, args: string[], loud: boolean): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (loud && r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout ?? '';
}

/** The step's side effects in `cwd`, in fake_claude.py's order; applied after the init message, unless the engine
 * aborted the session on it. `loud` (the replay): a commit that fails throws, and a commit with nothing to commit
 * is skipped rather than tried. */
export function applyStep(step: Step, n: number, cwd: string, plan: string, loud = false): void {
  if (fs.existsSync(plan)) {
    let text = fs.readFileSync(plan, 'utf8');
    for (const t of step.tick ?? []) text = text.replace(`- [ ] ${t}. `, `- [x] ${t}. `);
    if (step.status !== undefined) text = text.replace(/^status: .*$/m, `status: ${step.status}`);
    if (step.editApproved) text = text.replace(/^approved: .*$/m, 'approved: Somebody Else, 2026-01-01');
    fs.writeFileSync(plan, text);
  }
  step.run?.(cwd);
  const files = Object.keys(step.commit ?? {});
  for (const f of files) fs.writeFileSync(path.join(cwd, f), (step.commit as Record<string, string>)[f]);
  const rel = path.relative(cwd, plan);
  const inside = !rel.startsWith('..') && !path.isAbsolute(rel);
  const paths = [...(inside ? [rel] : []), ...files];
  if (files.length) gitStep(cwd, ['add', '--', ...files], loud);
  if (paths.length && (!loud || gitStep(cwd, ['status', '--porcelain', '--', ...paths], loud).trim())) {
    gitStep(cwd, ['commit', '-q', '-m', step.message ?? `fake session ${n}`, '--', ...paths], loud);
  }
  if (step.touch) fs.writeFileSync(path.join(cwd, step.touch), 'half done\n');
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

/** The messages of one scripted session. With `pace`, each tool or text block is its own assistant message, with
 * `await pace(gapMs)` before it, so activity lines arrive one by one; without it, each run of one agent's blocks
 * is one message.
 * `loud`: as in `applyStep`. */
export async function* scriptedMessages(step: Step, n: number, spec: SessionSpec, plan: string,
  pace?: (ms: number) => Promise<void>, gapMs = 400, loud = false): AsyncGenerator<SessionMessage> {
  if (step.throws !== undefined) {
    applyStep(step, n, spec.cwd, plan, loud);
    throw new Error(step.throws);
  }
  const result = {
    type: 'result', subtype: step.error ? 'error_during_execution' : 'success', is_error: Boolean(step.error),
    result: step.text ?? 'ok', errors: step.error ? [step.text ?? step.error] : undefined, total_cost_usd: 0.25,
    ...(step.usage ? { modelUsage: step.usage, num_turns: 3, duration_ms: 1000, duration_api_ms: 800 } : {}),
  };
  yield { type: 'system', subtype: 'init', plugins: (step.plugins ?? ['asf']).map((name) => ({ name, path: '' })),
    mcp_servers: step.servers ?? [],
    ...(step.sessionId === undefined ? {} : { session_id: step.sessionId }) };
  for (const [blocks, parent] of agentRuns(step)) {
    if (!pace) {
      yield { type: 'assistant', parent_tool_use_id: parent, message: { content: blocks.map(contentBlock) } };
      continue;
    }
    for (const [i, block] of blocks.entries()) {
      await pace(gapMs);
      yield { type: 'assistant', parent_tool_use_id: parent,
        message: { content: [contentBlock(block, i)] } };
    }
  }
  if (!spec.abort.signal.aborted) applyStep(step, n, spec.cwd, plan, loud); // an abort at init: no work done
  if (step.tokens !== undefined) {
    const usage = { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: step.tokens - 2,
      output_tokens: 5 };
    yield { type: 'assistant', parent_tool_use_id: null, message: { usage } };
  }
  if (step.hang) { // claude sending its result after an interrupt
    await aborted(spec.abort.signal);
    yield result;
    return;
  }
  if (step.error) {
    if (step.resetsAt !== undefined) {
      yield { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: step.resetsAt } };
    }
    yield { type: 'assistant', parent_tool_use_id: null, message: {}, error: step.error };
  }
  if (step.text) spec.stderr(step.text);
  yield result;
}
