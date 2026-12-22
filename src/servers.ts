/** The project's own MCP servers, read from Claude Code's files so run sessions in a worktree can use them.
 * Claude Code keeps local-scope servers in ~/.claude.json under the main checkout's path, which a worktree at
 * another path does not match. asf only reads: it never writes ~/.claude.json, .claude/ or a credential. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpServerConfig } from './session.ts';

export interface ProjectServers {
  /** projects[<main>].mcpServers of ~/.claude.json, less those the project disabled */
  servers: Record<string, McpServerConfig>;
  /** the project switched off a claude.ai connector, so runs switch them all off */
  connectorsOff: boolean;
  /** an enabled local-scope or user-scope server that looks like Atlassian's (name or config names atlassian or
   * jira), so sessions can reach Jira without the claude.ai connector */
  atlassian: boolean;
}

const CONNECTOR = 'claude.ai ';
const ATLASSIAN = /atlassian|jira/i;

type Json = Record<string, unknown>;

function isMap(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The file as an object; {} when it is missing or not JSON. */
function readJson(file: string): Json {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isMap(v) ? v : {};
  } catch {
    return {};
  }
}

export function projectServers(main: string, env: NodeJS.ProcessEnv): ProjectServers {
  const claude = readJson(path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json'));
  const projects = isMap(claude.projects) ? claude.projects : {};
  const entry = isMap(projects[main]) ? projects[main] : {};
  const disabled = new Set((Array.isArray(entry.disabledMcpServers) ? entry.disabledMcpServers : [])
    .filter((n): n is string => typeof n === 'string'));
  const enabled = (v: unknown) => Object.fromEntries(Object.entries(isMap(v) ? v : {})
    .filter(([name]) => !disabled.has(name)));
  const servers = enabled(entry.mcpServers) as Record<string, McpServerConfig>;
  const local = readJson(path.join(main, '.claude', 'settings.local.json'));
  const connectorsOff = [...disabled].some((n) => n.startsWith(CONNECTOR)) || local.disableClaudeAiConnectors === true;
  const atlassian = Object.entries({ ...enabled(claude.mcpServers), ...servers })
    .some(([name, config]) => ATLASSIAN.test(name) || ATLASSIAN.test(JSON.stringify(config)));
  return { servers, connectorsOff, atlassian };
}
