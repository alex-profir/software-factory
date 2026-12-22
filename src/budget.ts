/** Context-budget hook: tells the model once per session to wrap up at the soft budget. */
import fs from 'node:fs';
import path from 'node:path';
import { get } from './config.ts';
import { findProject } from './store.ts';

const FIRST = (pct: number, budget: number) => `Context budget reached: ${pct}% used, budget ${budget}%.`;
const UNATTENDED = ' A fresh session will continue. Finish only the task or review round in progress, or leave a task cleanly '
  + 'unstarted, tick finished tasks in plan.md, overwrite handoff.md (Done, Next, Must know), '
  + 'commit, then end your turn. Do not start another task.';
const INTERACTIVE = ' If you are building tasks of asf work: finish the task in progress, tick it, overwrite '
  + 'handoff.md, commit, and tell the owner to continue with asf:pickup <key> in a fresh session. '
  + 'If you are in a step nothing can continue (drafting, a review pass), finish that step first.';

/** Tokens a message's usage block says the context holds. A server tool such as the advisor makes several passes over
 * it and the block's own counts add them up, so with `iterations` only the last pass of the model itself counts. */
export function usageTokens(usage: Record<string, unknown>): number {
  const passes = Array.isArray(usage.iterations) ? usage.iterations : [];
  const last = passes.findLast((p) => (p as Record<string, unknown> | null)?.type === 'message');
  const counts = (last ?? usage) as Record<string, unknown>;
  return ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
    .reduce((sum, k) => sum + (Number(counts[k]) || 0), 0);
}

/** Context size after the last main-conversation assistant message in the last 400 lines; 0 if none. */
export function usedTokens(transcript: string): number {
  let lines: string[];
  try {
    lines = fs.readFileSync(transcript, 'utf8').split(/\r\n|\r|\n/).slice(-400);
  } catch {
    return 0;
  }
  for (const line of lines.reverse()) {
    try {
      const entry = JSON.parse(line);
      const usage = entry.message.usage;
      if (entry.type === 'assistant' && !entry.isSidechain && usage && typeof usage === 'object' && !Array.isArray(usage)) {
        return usageTokens(usage);
      }
    } catch { /* not an entry */ }
  }
  return 0;
}

export interface HookPayload {
  cwd?: string;
  transcript_path?: string;
  session_id?: string;
  /** set when the tool call is a sub-agent's */
  agent_id?: string;
}

/** The PostToolUse result: a block with the wrap-up text the first time the budget is passed; null otherwise,
 * and null outside a project or without a session id. */
export function hook(payload: HookPayload, env: Record<string, string | undefined>, markerDir: string)
  : { decision: 'block'; reason: string } | null {
  // the budget is the main conversation's: a sub-agent must neither be told to wrap up nor use up the one warning
  if (payload.agent_id) return null;
  let cfg;
  try {
    cfg = findProject(payload.cwd || '.', env).cfg;
  } catch {
    return null;
  }
  // a run's session keeps what its run started with: the run's hard stop was fixed then, so a later save must not
  // move the wrap-up past it
  const handed = (name: string, dotted: string) => {
    const n = env.ASF_UNATTENDED === '1' ? Number(env[name]) : NaN;
    return n > 0 ? n : Number(get(cfg, dotted));
  };
  const budget = handed('ASF_BUDGET_PCT', 'context.budget_pct');
  const window = handed('ASF_WINDOW_TOKENS', 'context.window_tokens');
  if (!payload.session_id) return null; // no id to fire once per; a shared marker would silence every later session
  const used = payload.transcript_path ? usedTokens(payload.transcript_path) : 0;
  const marker = path.join(markerDir, `asf-budget-${payload.session_id}`);
  if (used * 100 < budget * window || fs.existsSync(marker)) return null;
  fs.writeFileSync(marker, '');
  return { decision: 'block',
    reason: FIRST(Math.floor((used * 100) / window), budget) + (env.ASF_UNATTENDED === '1' ? UNATTENDED : INTERACTIVE) };
}
