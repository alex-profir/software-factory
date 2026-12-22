/** `pnpm eval probe`: one tiny session in the clean environment trials run in. Dev only: nothing under src/
 * imports this. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeSession } from '../../src/session.ts';
import { claudeBin, cleanArgs, cleanEnv, foreignLoad } from './clean.ts';

export interface ProbeResult {
  ok: boolean;
  plugins: { name: string; path: string }[];
  model: string;
  tools: number;
  mcpServers: string[];
  apiKeySource: string | null;
  costUsd: number | null;
  error: string | null;
}

/** One tiny session with no setting sources and only the local plugin: shows what a clean session loads and whether
 * it runs on the plan login. */
export async function probe(candidate: string, model: string | undefined): Promise<ProbeResult> {
  const out: ProbeResult = { ok: false, plugins: [], model: '', tools: 0, mcpServers: [], apiKeySource: null,
    costUsd: null, error: null };
  const bin = claudeBin(process.env);
  if (!bin) {
    out.error = 'cannot find claude on PATH; set ASF_CLAUDE_BIN to its path';
    return out;
  }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'asf-eval-probe-'));
  let success = false;
  const stderr: string[] = [];
  try {
    const session = claudeSession({ prompt: 'Reply with the single word ready.', cwd, env: cleanEnv(process.env),
      claudeBin: bin, permissionMode: 'default', model: model ?? null, effort: null, maxBudgetUsd: null,
      additionalDirectories: [], mcpServers: {},
      abort: new AbortController(), stderr: (t) => stderr.push(t) }, cleanArgs(candidate));
    for await (const m of session) {
      if (m.type === 'system' && m.subtype === 'init') {
        out.plugins = ((m.plugins ?? []) as { name: string; path: string }[]).map((pl) => ({ name: pl.name, path: pl.path }));
        out.model = String(m.model ?? '');
        out.tools = ((m.tools ?? []) as unknown[]).length;
        out.mcpServers = ((m.mcp_servers ?? []) as { name: string }[]).map((s) => s.name);
        out.apiKeySource = typeof m.apiKeySource === 'string' ? m.apiKeySource : null;
      } else if (m.type === 'assistant' && typeof m.error === 'string') {
        out.error = m.error;
      } else if (m.type === 'result') {
        out.costUsd = Number(m.total_cost_usd) || 0;
        success = m.subtype === 'success' && !m.is_error;
        if (!success) out.error ??= m.subtype ?? 'error';
      }
    }
  } catch (e) {
    out.error ??= e instanceof Error ? e.message.split('\n')[0] : String(e);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
  const foreign = foreignLoad({ plugins: out.plugins, mcpServers: out.mcpServers }, candidate);
  out.ok = success && foreign === null;
  if (!out.ok && out.error === null) {
    out.error = !success ? stderr.join('').trim().split('\n').pop() ?? 'the session did not finish' : foreign;
  }
  return out;
}
