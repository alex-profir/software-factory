/** The clean environment the probe and every trial session run in, and the check that a session ran in it. Dev
 * only: nothing under src/ imports this. */
import fs from 'node:fs';
import path from 'node:path';

/** What a Claude Code session sets for the processes it starts (its session, effort, messaging socket). A trial
 * started from inside Claude Code must run as one started from a terminal does. */
const PARENT = /^(CLAUDECODE|CLAUDE_CODE_.+|CLAUDE_EFFORT|CLAUDE_PID|AI_AGENT)$/;
const KEPT = new Set(['CLAUDE_CODE_OAUTH_TOKEN']); // a login, not the parent session's

/** `env` without an API key (so the plan login is what is used), without what a parent Claude Code session set, and
 * with the claude.ai connectors off. */
export function cleanEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  delete out.ANTHROPIC_API_KEY;
  for (const name of Object.keys(out)) if (PARENT.test(name) && !KEPT.has(name)) delete out[name];
  return out;
}

/** The arguments that, with `cleanEnv`, make a session clean: no user, project or local settings, and only `plugin`
 * (the candidate) as a plugin. */
export function cleanArgs(plugin: string): string[] {
  return ['--setting-sources', '', '--plugin-dir', plugin];
}

function executable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** A trial's PATH: `scratchBin` (the fake `gh`), then `pluginBin` (the staged candidate's `asf`), then `parent`
 * without every folder that holds an executable `asf`. Claude Code puts each enabled plugin's bin/ on the Bash
 * tool's PATH, so a trial started from a Claude Code session with the plugin enabled inherits that plugin's bin/: left in,
 * the session's `asf` calls could run it instead of the candidate's. */
export function trialPath(scratchBin: string, pluginBin: string, parent: string): string {
  const kept = parent.split(path.delimiter).filter((d) => d && !executable(path.join(d, 'asf')));
  return [scratchBin, pluginBin, ...kept].join(path.delimiter);
}

/** The `claude` sessions start: ASF_CLAUDE_BIN, else the first executable `claude` on PATH; null when none. */
export function claudeBin(env: NodeJS.ProcessEnv): string | null {
  if (env.ASF_CLAUDE_BIN) return env.ASF_CLAUDE_BIN;
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const file = path.join(dir, 'claude');
    if (executable(file)) return file;
  }
  return null;
}

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export interface InitLoad { plugins: { name: string; path: string }[]; mcpServers: string[] }

/** Why a session whose init reported `load` did not run only the candidate at `candidate`, or null when it did. Plugins
 * whose path is `builtin` ship inside Claude Code and do not count. */
export function foreignLoad(load: InitLoad, candidate: string): string | null {
  const own = load.plugins.filter((p) => p.path !== 'builtin');
  if (!(own.length === 1 && own[0].name === 'asf' && real(own[0].path) === real(candidate))) {
    return `the session loaded ${JSON.stringify(own)}, not only asf at ${candidate}`;
  }
  if (load.mcpServers.length) return `the session has MCP servers: ${load.mcpServers.join(', ')}`;
  return null;
}

/** Why a trial whose sessions' inits are `inits` (null: a session that recorded none) is void: it cannot show it
 * ran only the candidate at `candidate`, because no session started, a session sent no init, or an init loaded anything
 * else. Null when every session ran only that candidate. */
export function trialVoid(inits: (InitLoad | null)[], candidate: string): string | null {
  if (!inits.length) return 'no session started';
  for (const [i, load] of inits.entries()) {
    const why = load === null ? 'recorded no init message' : foreignLoad(load, candidate);
    if (why !== null) return `session ${i + 1}: ${why}`;
  }
  return null;
}
