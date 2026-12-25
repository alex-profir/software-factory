/** One run session: a headless `claude -p` behind a small boundary, read into what the engine needs. */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { usageTokens } from './budget.ts';

/** One line of `claude -p --output-format stream-json`: the fields the engine reads, the rest as they come. */
export interface SessionMessage {
  type: string;
  subtype?: string;
  /** null: the main agent's own message; else the tool call that started the sub-agent */
  parent_tool_use_id?: string | null;
  [field: string]: unknown;
}

/** An MCP server as Claude Code's own files describe it; passed on as it is. */
export type McpServerConfig = Record<string, unknown>;

export interface SessionSpec {
  prompt: string;
  cwd: string;
  /** the whole environment the session gets */
  env: Record<string, string | undefined>;
  claudeBin: string;
  permissionMode: string;
  /** null: Claude Code's own default */
  model: string | null;
  /** null: Claude Code's own default */
  effort: string | null;
  /** null: no cap */
  maxBudgetUsd: number | null;
  /** absolute folders the session may use besides cwd: a private project's folder in the home, else [] */
  additionalDirectories: string[];
  /** {} for none */
  mcpServers: Record<string, McpServerConfig>;
  /** the only built-in tools it gets, with no MCP server but `mcpServers`, and neither the settings nor the CLAUDE.md of
   * the folder it runs in; absent: whatever the settings allow */
  tools?: string[];
  abort: AbortController;
  stderr: (text: string) => void;
  /** one short line per tool call or text of the main agent (not a sub-agent's), as `activityLine` makes it */
  activity?: (line: string) => void;
}

/** Starts a session and gives its messages. It throws, at once or while read, when the session cannot start or ends
 * with no result; aborting `spec.abort` ends it. */
export type StartSession = (spec: SessionSpec) => AsyncIterable<SessionMessage>;

/** One model's tokens and cost in a session. */
export interface ModelTokens { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number }

/** What the result message says a session used. */
export interface SessionUsage { models: Record<string, ModelTokens>; turns: number; durationMs: number; apiMs: number }

export interface SessionEnd {
  /** a result message with subtype 'success' and is_error false */
  ok: boolean;
  /** aborted by the engine at the context ceiling */
  cut: boolean;
  /** result subtype 'error_max_budget_usd' */
  budget: boolean;
  /** total_cost_usd of the result; null when no result came */
  cost: number | null;
  /** the last `error` of an assistant message; 'start' when the session threw before any message */
  error: string | null;
  /** ms since the epoch, from the last rate_limit_event whose status is 'rejected' */
  resetsAt: number | null;
  /** watched servers the init message lists as 'needs-auth' */
  needsAuth: string[];
  /** plugin names from the system init message; null when no init came */
  plugins: string[] | null;
  /** session_id of the init message; null when no init came */
  sessionId: string | null;
  /** from the result's modelUsage, num_turns, duration_ms and duration_api_ms; null when no result came */
  usage: SessionUsage | null;
  /** the last 40 lines: stderr, the result's text or errors, a thrown error's message */
  tail: string[];
}

const TAIL = 40;

/** The arguments of a session's `claude`; the prompt goes to its stdin. `mcpConfig`: the file that holds the session's
 * MCP servers, null for none. Setting sources are left unset, so all of them load. */
export function claudeArgs(spec: SessionSpec, mcpConfig: string | null): string[] {
  return ['-p', '--output-format', 'stream-json', '--verbose', // stream-json needs --verbose
    '--system-prompt', '', // the skills are the instructions; Claude Code's own prompt is written for a person's session
    '--permission-mode', spec.permissionMode,
    ...(spec.permissionMode === 'bypassPermissions' ? ['--allow-dangerously-skip-permissions'] : []),
    '--permission-prompts', 'none', // nobody answers: what would prompt is denied at once
    ...(spec.model ? ['--model', spec.model] : []),
    ...(spec.effort ? ['--effort', spec.effort] : []),
    ...(spec.maxBudgetUsd ? ['--max-budget-usd', String(spec.maxBudgetUsd)] : []),
    ...spec.additionalDirectories.flatMap((dir) => ['--add-dir', dir]),
    ...(mcpConfig === null ? [] : ['--mcp-config', mcpConfig]),
    ...(spec.tools ? ['--tools', spec.tools.join(','), '--strict-mcp-config', '--setting-sources', 'user'] : []),
  ];
}

const LOGIN_WAIT_MS = 20_000;

/** Why the sessions of this run would fail at once for want of a login, or '' when they would sign in (this includes
 * an API key or an OAuth token in `env`, which `claude auth status` counts as a login) or when that cannot be told:
 * an old claude without the command, no JSON, a timeout. Only the `loggedIn` flag is read; nothing else of the
 * output is kept, so no credential is read or printed. `env` is what the sessions get. */
export function loginProblem(claudeBin: string, env: Record<string, string | undefined>): string {
  let loggedIn: unknown;
  try {
    const r = spawnSync(claudeBin, ['auth', 'status'], { env, encoding: 'utf8', timeout: LOGIN_WAIT_MS,
      stdio: ['ignore', 'pipe', 'ignore'] });
    loggedIn = (JSON.parse(r.stdout) as { loggedIn?: unknown }).loggedIn; // a signed-out claude exits 1 with the JSON
  } catch {
    return '';
  }
  return loggedIn === false
    ? 'claude is signed out or its login has expired, so every session would fail at once; run `claude auth login`, '
      + 'or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN'
    : '';
}

/** How long an interrupted session has to send its result, which carries its cost, before it is killed. */
const STOP_GRACE_MS = 10_000;
/** How long after its exit the rest of a session's output is read: a process it left behind can hold the pipes open. */
const DRAIN_MS = 3_000;

/** Runs `claude` for `spec` and yields what it prints. `extra`: arguments after the session's own (the evals'). */
export async function* claudeSession(spec: SessionSpec, extra: string[] = []): AsyncGenerator<SessionMessage> {
  // a file only the user can read, never an argument: a server's config can hold credentials, and any user of the
  // machine can list arguments. It goes once the session has read it.
  const dir = Object.keys(spec.mcpServers).length ? fs.mkdtempSync(path.join(os.tmpdir(), 'asf-mcp-')) : null;
  const forget = () => { if (dir !== null) fs.rmSync(dir, { recursive: true, force: true }); };
  let timer: NodeJS.Timeout | undefined;
  let drain: NodeJS.Timeout | undefined;
  let lines: Interface | undefined;
  let stop = () => {};
  let kill = () => {};
  try {
    const config = dir === null ? null : path.join(dir, 'mcp.json');
    if (config !== null) fs.writeFileSync(config, JSON.stringify({ mcpServers: spec.mcpServers }), { mode: 0o600 });
    if (spec.abort.signal.aborted) return;
    const child = spawn(spec.claudeBin, [...claudeArgs(spec, config), ...extra],
      { cwd: spec.cwd, env: spec.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    const running = () => child.exitCode === null && child.signalCode === null;
    kill = () => { if (running()) child.kill('SIGKILL'); };
    stop = () => { // an interrupt, not SIGTERM: claude then stops its own commands and still sends the result
      if (running()) child.kill('SIGINT');
      timer = setTimeout(kill, STOP_GRACE_MS);
    };
    let failed: Error | null = null;
    const closed = new Promise<void>((resolve) => {
      child.on('error', (e) => { failed = e; resolve(); });
      child.on('close', () => resolve());
      child.on('exit', () => {
        drain = setTimeout(() => { lines?.close(); child.stdout.destroy(); child.stderr.destroy(); resolve(); }, DRAIN_MS);
      });
    });
    process.once('exit', kill);
    spec.abort.signal.addEventListener('abort', stop, { once: true });
    child.stderr.setEncoding('utf8').on('data', spec.stderr);
    child.stdin.on('error', () => {}); // it ended before it read the prompt: its exit says why
    child.stdin.end(spec.prompt);
    let result = false;
    lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of lines) {
      let message: SessionMessage;
      try {
        message = JSON.parse(line) as SessionMessage;
      } catch {
        if (line.trim()) spec.stderr(line); // not a message: kept for the tail
        continue;
      }
      if (message.type === 'system' && message.subtype === 'init') forget();
      if (message.type === 'result') result = true;
      yield message;
    }
    await closed;
    if (failed !== null) throw failed;
    if (!result) throw new Error(`claude ended without a result (${child.signalCode ?? `exit ${child.exitCode}`})`);
  } finally {
    clearTimeout(timer);
    clearTimeout(drain);
    spec.abort.signal.removeEventListener('abort', stop);
    process.removeListener('exit', kill);
    kill(); // the reader left early
    forget();
  }
}

const ACTIVITY_MAX = 160;

/** What a content block of the main agent says it is doing, in one short line: a tool's name and what it works
 * on (the first line of it, never a written file's content), or a text's first line. Null for any other block. */
export function activityLine(block: { type: string; name?: string; input?: unknown; text?: string }, cwd: string)
  : string | null {
  let line: string;
  if (block.type === 'text') {
    line = firstLine(block.text);
  } else if (block.type === 'tool_use' && typeof block.name === 'string') {
    const input = (block.input ?? {}) as Record<string, unknown>;
    const arg = (key: string) => typeof input[key] === 'string' ? input[key] : '';
    let detail = '';
    if (['Edit', 'Write', 'Read', 'NotebookEdit'].includes(block.name)) {
      const file = arg('file_path');
      const rel = file && path.isAbsolute(file) ? path.relative(cwd, file) : file;
      detail = rel.startsWith('..') ? file : rel;
    } else if (block.name === 'Bash') detail = arg('command');
    else if (block.name === 'Grep' || block.name === 'Glob') detail = arg('pattern');
    else if (block.name === 'Task' || block.name === 'Agent') detail = arg('description');
    const first = firstLine(detail);
    line = first ? `${block.name} ${first}` : block.name;
  } else return null;
  if (line === '') return null;
  const chars = Array.from(line);
  return chars.length > ACTIVITY_MAX ? chars.slice(0, ACTIVITY_MAX - 1).join('') + '…' : line;
}

/** The first non-empty line of `text`, trimmed. */
function firstLine(text: string | undefined): string {
  return (text ?? '').split(/\r\n|\r|\n/).map((l) => l.trim()).find((l) => l !== '') ?? '';
}

/** Runs one session to its end. At `ceiling` (context tokens × 100) it aborts the session and keeps reading: a
 * result that still arrives sets the cost. An init without the asf plugin aborts the session at once.
 * `watch`: servers whose sign-in the init message shows (claude connects them before it); one that needs it aborts
 * the session. */
export async function runSession(start: StartSession, spec: SessionSpec, ceiling: number, watch: string[])
  : Promise<SessionEnd> {
  const end: SessionEnd = { ok: false, cut: false, budget: false, cost: null, error: null, resetsAt: null,
    needsAuth: [], plugins: null, sessionId: null, usage: null, tail: [] };
  const add = (text: string) => {
    end.tail.push(...text.split(/\r\n|\r|\n/).filter((x) => x.trim()));
    if (end.tail.length > TAIL) end.tail.splice(0, end.tail.length - TAIL);
  };
  let seen = false;
  try {
    // inside the try: one that throws at once is a session that could not start
    for await (const m of start({ ...spec, stderr: (text) => { add(text); spec.stderr(text); } })) {
      seen = true;
      if (m.type === 'system' && m.subtype === 'init') {
        end.plugins = ((m.plugins ?? []) as { name: string }[]).map((pl) => pl.name);
        end.sessionId = typeof m.session_id === 'string' ? m.session_id : null;
        if (!end.plugins.includes('asf')) spec.abort.abort(); // no skill, rules or hook: refuse before any work
        else {
          end.needsAuth = ((m.mcp_servers ?? []) as { name: string; status: string }[])
            .filter((server) => watch.includes(server.name) && server.status === 'needs-auth').map((server) => server.name);
          if (end.needsAuth.length) spec.abort.abort();
        }
      } else if (m.type === 'assistant') {
        if (typeof m.error === 'string') end.error = m.error;
        if (spec.activity && m.parent_tool_use_id === null) {
          const blocks = (m.message as { content?: unknown } | undefined)?.content;
          for (const b of Array.isArray(blocks) ? blocks : []) {
            const line = b !== null && typeof b === 'object' ? activityLine(b, spec.cwd) : null;
            if (line !== null) spec.activity(line);
          }
        }
        const usage = (m.message as { usage?: Record<string, unknown> } | undefined)?.usage;
        if (!end.cut && m.parent_tool_use_id === null && usage && usageTokens(usage) * 100 >= ceiling) {
          end.cut = true; // the hard ceiling
          spec.abort.abort();
        }
      } else if (m.type === 'rate_limit_event') {
        const info = m.rate_limit_info as { status?: string; resetsAt?: number } | undefined;
        if (info?.status === 'rejected') end.resetsAt = info.resetsAt === undefined ? null : info.resetsAt * 1000;
      } else if (m.type === 'result') {
        end.cost = Number(m.total_cost_usd) || 0;
        end.ok = m.subtype === 'success' && !m.is_error;
        end.budget = m.subtype === 'error_max_budget_usd';
        // a session that waits for a background sub-agent sends a result per turn: its cost, tokens and API time are
        // the session's so far, its turns and duration that turn's alone
        const usage = sessionUsage(m);
        if (end.usage) {
          usage.turns += end.usage.turns;
          usage.durationMs += end.usage.durationMs;
        }
        end.usage = usage;
        add(m.subtype === 'success' ? String(m.result ?? '') : ((m.errors ?? []) as string[]).join('\n'));
      }
    }
  } catch (e) {
    // after the engine aborts (the ceiling, a sign-in, a stop) the session may throw: that is not an error
    if (!spec.abort.signal.aborted) {
      if (!seen) end.error = 'start';
      add(e instanceof Error ? e.message : String(e));
    }
  }
  return end;
}

/** The usage a result message (success or error) carries. */
export function sessionUsage(result: Record<string, unknown>): SessionUsage {
  const models: Record<string, ModelTokens> = {};
  const raw = (result.modelUsage ?? {}) as Record<string, Record<string, unknown>>;
  for (const [name, u] of Object.entries(raw)) {
    models[name] = { input: Number(u.inputTokens) || 0, output: Number(u.outputTokens) || 0,
      cacheRead: Number(u.cacheReadInputTokens) || 0, cacheWrite: Number(u.cacheCreationInputTokens) || 0,
      costUsd: Number(u.costUSD) || 0 };
  }
  return { models, turns: Number(result.num_turns) || 0, durationMs: Number(result.duration_ms) || 0,
    apiMs: Number(result.duration_api_ms) || 0 };
}
