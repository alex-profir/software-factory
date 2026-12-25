/** Config: defaults, YAML files, layering and validation. */
import fs from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { referencesDir } from './kit.ts';
import { literal } from './text.ts';

export type Config = Record<string, unknown>;

export const TEAM_FILE = 'asf.config.yaml';
export const LOCAL_FILE = 'asf.config.local.yaml';

export class ConfigError extends Error {
  line: number;
  detail: string;
  constructor(line: number, detail: string) {
    super(line ? `line ${line}: ${detail}` : detail);
    this.line = line;
    this.detail = detail;
  }
}

export class MissingKey extends Error {}

export const STOP_AT = /^([01]?\d|2[0-3]):([0-5]\d)$/; // loop.stop_at, local HH:MM
export const RISKS = ['low', 'medium', 'high'];
export const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const DEFAULT_EFFORT = 'medium';
/** loop.model when empty: a named model, since claude's own default follows the user's settings and the plan. */
export const DEFAULT_LOOP_MODEL = 'opus';

function isMap(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** One file's text as a map; ConfigError naming the file on bad YAML. */
export function parseConfigText(name: string, text: string): Config {
  const doc = parseDocument(text, { version: '1.2', uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length) {
    const e = doc.errors[0];
    throw new ConfigError(e.linePos?.[0].line ?? 0, `${name}: ${e.message}`);
  }
  const value = doc.toJS();
  if (value === null || value === undefined) return {};
  if (!isMap(value)) throw new ConfigError(1, `${name}: the file must start with a top-level \`key: value\``);
  return value;
}

function templateRules(): string {
  const text = fs.readFileSync(path.join(referencesDir(), 'config-template.yaml'), 'utf8');
  return (parseConfigText('config-template.yaml', text).testing as Config).rules as string;
}

const reviewer = (model: string) => ({ model, effort: DEFAULT_EFFORT });

export const DEFAULTS: Config = {
  version: 1,
  paths: { specs: 'specs', work: 'work' },
  specs: { enabled: true },
  tickets: { provider: 'none', project: '', url: '', recipe: '', transitions: {} },
  git: { provider: 'none', base: 'main', upkeep: 'pr', branch: '{type}/{key}-{slug}', commit: '{key}: {summary}' },
  gates: { approval: 'normal', every: [], final: [], attempts: 3, timeout_min: 30, merge: 'person', owner_paths: [] },
  review: { max_rounds: 2, small_diff_lines: 100, rules: '',
    routing: { low: reviewer('haiku'), medium: reviewer('sonnet'), high: reviewer('opus') },
    surfaces: { ui: reviewer('sonnet'), security: reviewer('opus'), data: reviewer('opus') } },
  testing: { tdd: false, rules: templateRules() },
  context: { budget_pct: 50, hard_pct: 60, window_tokens: 1000000 },
  loop: { model: '', effort: '', review: { model: 'sonnet', effort: '' }, max_sessions: 12, permission_mode: 'auto', max_usd_per_session: 0, max_usd_per_run: 0,
    stop_at: '', worktrees: '../worktrees/{repo}' },
};

function merge(base: Config, over: Config): Config {
  for (const [k, v] of Object.entries(over)) {
    if (isMap(base[k]) && (v === null || isMap(v))) merge(base[k] as Config, (v as Config | null) ?? {}); // an empty section keeps its defaults
    else base[k] = v;
  }
  return base;
}

/** The sections a repo entry of a workspace may override; everything else is the project's. */
export const REPO_SECTIONS = ['tickets', 'git', 'gates', 'review', 'testing', 'context', 'loop'];
export const REPO_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The repo names of a workspace, in file order; empty without `repos`. */
export function repoNames(cfg: Config): string[] {
  return isMap(cfg.repos) ? Object.keys(cfg.repos) : [];
}

/** The config seen from one repo: the project's, less `workspace` and `repos`, with the repo's entry (less `path`)
 * merged over it per key. */
export function repoConfig(cfg: Config, name: string): Config {
  const { workspace: _w, repos, ...rest } = structuredClone(cfg);
  const entry = isMap(repos) && isMap(repos[name]) ? repos[name] : {};
  const { path: _p, ...over } = entry;
  return merge(rest, over);
}

/** What only the team's file sets: how work is judged. In the local file these do nothing, since a session could
 * write that file, which git ignores, to loosen its own gate. */
const TEAM_ONLY = ['git.base', 'gates.approval', 'gates.every', 'gates.final', 'gates.timeout_min', 'gates.merge', 'gates.owner_paths', 'review.rules'];

/** The TEAM_ONLY keys `local` sets, removed from it. */
export function dropTeamOnly(local: Config): string[] {
  return TEAM_ONLY.filter((key) => {
    const [section, name] = key.split('.');
    const at = local[section];
    return isMap(at) && Object.hasOwn(at, name) && delete at[name];
  });
}

/** DEFAULTS < the team file's text < the local file's text, less what only the team sets; `name` is what a parse
 * error calls each. */
export function layer(team: { name: string; text: string } | null, local: { name: string; text: string } | null): Config {
  const cfg = structuredClone(DEFAULTS);
  if (team !== null) merge(cfg, parseConfigText(team.name, team.text));
  if (local !== null) {
    const own = parseConfigText(local.name, local.text);
    dropTeamOnly(own);
    merge(cfg, own);
  }
  return cfg;
}

/** The same layers, with the local file read from `localPath` when it exists. */
export function loadLayers(teamText: string | null, teamName: string, localPath: string | null): Config {
  return layer(teamText === null ? null : { name: teamName, text: teamText },
    localPath && fs.existsSync(localPath)
      ? { name: path.basename(localPath), text: fs.readFileSync(localPath, 'utf8') } : null);
}

export function get(cfg: Config, dotted: string): unknown {
  let cur: unknown = cfg;
  for (const part of dotted.split('.')) {
    if (!isMap(cur) || !Object.hasOwn(cur, part)) throw new MissingKey(dotted);
    cur = cur[part];
  }
  return cur;
}

/** The value at `dotted` when it is a non-empty string, else `fallback`. */
export function setting(cfg: Config, dotted: string, fallback: string): string {
  try {
    const v = get(cfg, dotted);
    return typeof v === 'string' && v ? v : fallback;
  } catch {
    return fallback;
  }
}

/** Text for `asf config get`: a scalar as is, a list one item per line, a map as JSON. */
export function formatValue(value: unknown): string {
  if (isMap(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return value.map(formatValue).join('\n');
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return value === null || value === undefined ? '' : String(value);
}

const CHOICES: Record<string, string[]> = {
  'tickets.provider': ['jira', 'github', 'none', 'custom'],
  'git.provider': ['github', 'none'],
  'gates.approval': ['normal', 'always'],
  'gates.merge': ['person', 'report', 'auto'],
  'git.upkeep': ['pr', 'direct'],
};

function getOrNull(cfg: Config, dotted: string): unknown {
  try {
    return get(cfg, dotted);
  } catch {
    return null;
  }
}

function isFile(p: string): boolean {
  return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** A whole number, or text that is one; null for anything else. */
function castsToInt(v: unknown): number | null {
  if (typeof v === 'number') return Math.trunc(v);
  if (typeof v === 'string' && /^\s*[-+]?\d+\s*$/.test(v)) return parseInt(v, 10);
  return null;
}

/** A number, or text that is one; 0 when empty, null for anything else. */
function castsToFloat(v: unknown): number | null {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v)) return parseFloat(v);
  return null;
}

/** Problems found in a merged config; empty when it is fine. `root` anchors tickets.recipe and briefs. */
export function validate(cfg: Config, root?: string): string[] {
  const base = root ?? '.';
  const problems: string[] = [];
  if (cfg.version !== 1) problems.push(`version must be 1 (got ${literal(cfg.version)})`);
  for (const [section, dflt] of Object.entries(DEFAULTS)) {
    if (isMap(dflt) && !isMap(cfg[section])) problems.push(`${section} must be a map (got ${literal(cfg[section])})`);
  }
  for (const [key, allowed] of Object.entries(CHOICES)) {
    const value = getOrNull(cfg, key);
    if (value !== null && value !== undefined && !allowed.includes(value as string)) {
      problems.push(`${key} must be one of ${allowed.join(' | ')} (got ${literal(value)})`);
    }
  }
  const enabled = getOrNull(cfg, 'specs.enabled');
  if (enabled !== null && typeof enabled !== 'boolean') {
    problems.push(`specs.enabled must be true or false (got ${literal(enabled)})`);
  }
  if (getOrNull(cfg, 'tickets.provider') === 'custom') {
    const recipe = getOrNull(cfg, 'tickets.recipe');
    if (!recipe || !isFile(path.join(base, String(recipe)))) {
      problems.push(`tickets.provider is custom but tickets.recipe (${literal(recipe)}) is not an existing file`);
    }
  }
  const pcts: Record<string, number> = {};
  for (const key of ['context.budget_pct', 'context.hard_pct']) {
    if (!isMap(cfg.context)) break;
    const value = getOrNull(cfg, key);
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100) pcts[key] = value;
    else problems.push(`${key} must be a whole number from 1 to 100 (got ${literal(value)})`);
  }
  if (Object.keys(pcts).length === 2 && pcts['context.hard_pct'] <= pcts['context.budget_pct']) {
    problems.push(`context.hard_pct (${pcts['context.hard_pct']}) must be greater than context.budget_pct `
      + `(${pcts['context.budget_pct']})`);
  }
  const gates = isMap(cfg.gates) ? cfg.gates : {};
  for (const key of ['every', 'final']) { // a scalar would run one command per character
    const value = gates[key];
    if (value !== null && value !== undefined
      && !(Array.isArray(value) && value.every((c) => typeof c === 'string'))) {
      problems.push(`gates.${key} must be a list of commands (got ${literal(value)})`);
    }
  }
  const owned = gates.owner_paths;
  if (owned !== null && owned !== undefined && !(Array.isArray(owned) && owned.every((g) => typeof g === 'string' && g))) {
    problems.push(`gates.owner_paths must be a list of paths (got ${literal(owned)})`);
  }
  if ('attempts' in gates && !(Number.isInteger(gates.attempts) && (gates.attempts as number) >= 1)) {
    problems.push(`gates.attempts must be a whole number, 1 or more (got ${literal(gates.attempts)})`);
  }
  if ('timeout_min' in gates && !(Number.isFinite(gates.timeout_min) && (gates.timeout_min as number) >= 0)) {
    problems.push(`gates.timeout_min must be a number, 0 or more (got ${literal(gates.timeout_min)})`);
  }
  const review = isMap(cfg.review) ? cfg.review : {};
  if ('max_rounds' in review && !(Number.isInteger(review.max_rounds) && (review.max_rounds as number) >= 1)) {
    problems.push(`review.max_rounds must be a whole number, 1 or more (got ${literal(review.max_rounds)})`);
  }
  if (review.rules && !(typeof review.rules === 'string' && isFile(path.join(base, review.rules)))) {
    problems.push(`review.rules (${String(review.rules)}) is not an existing file`);
  }
  if ('small_diff_lines' in review
    && !(Number.isInteger(review.small_diff_lines) && (review.small_diff_lines as number) >= 0)) {
    problems.push(`review.small_diff_lines must be a whole number, 0 or more (got ${literal(review.small_diff_lines)})`);
  }
  for (const group of ['routing', 'surfaces']) {
    const entries = review[group];
    if (entries === null || entries === undefined) continue;
    if (!isMap(entries)) {
      problems.push(`review.${group} must be a map (got ${literal(entries)})`);
      continue;
    }
    for (const [name, entry] of Object.entries(entries)) {
      const where = `review.${group}.${name}`;
      if (group === 'routing' && !RISKS.includes(name)) {
        problems.push(`${where} is not a risk level; use ${RISKS.join(' | ')}`);
        continue;
      }
      if (!isMap(entry)) {
        problems.push(`${where} must be a map (got ${literal(entry)})`);
        continue;
      }
      for (const [key, allowed] of [['model', MODELS], ['effort', EFFORTS]] as const) {
        if (key in entry && !allowed.includes(entry[key] as string)) {
          problems.push(`${where}.${key} must be one of ${allowed.join(' | ')} (got ${literal(entry[key])})`);
        }
      }
      const brief = entry.brief;
      if (group === 'surfaces' && brief && !isFile(path.join(base, String(brief)))) {
        problems.push(`${where}.brief (${String(brief)}) is not an existing file`);
      }
      if (group === 'surfaces' && !brief && !isFile(path.join(referencesDir(), `reviewer-${name}.md`))) {
        problems.push(`${where} needs a brief: there is no built-in reviewer-${name}.md`);
      }
    }
  }
  const loop = isMap(cfg.loop) ? cfg.loop : {};
  if (loop.review !== undefined && loop.review !== null && !isMap(loop.review)) {
    problems.push(`loop.review must be a map (got ${literal(loop.review)})`);
  }
  for (const [where, at] of [['loop', loop], ['loop.review', isMap(loop.review) ? loop.review : {}]] as const) {
    for (const [key, allowed] of [['model', MODELS], ['effort', EFFORTS]] as const) {
      const v = at[key];
      if (v !== undefined && v !== null && v !== '' && !allowed.includes(v as string)) {
        problems.push(`${where}.${key} must be empty or one of ${allowed.join(' | ')} (got ${literal(v)})`);
      }
    }
  }
  if (loop.stop_at && !STOP_AT.test(String(loop.stop_at).trim())) {
    problems.push(`loop.stop_at must be empty or HH:MM (got ${literal(loop.stop_at)})`);
  }
  for (const [key, isInt] of [['max_sessions', true], ['max_usd_per_session', false], ['max_usd_per_run', false]] as const) {
    if (!(key in loop)) continue;
    const v = loop[key];
    const n = typeof v === 'boolean' ? null : isInt ? castsToInt(v) : castsToFloat(v);
    if (n === null || n < 0) {
      problems.push(`loop.${key} must be ${isInt ? 'a whole number' : 'a number'}, 0 or more (got ${literal(v)})`);
    }
  }
  problems.push(...validateRepos(cfg, root, problems));
  return problems;
}

/** The workspace and repos problems; per repo, its entry's problems, then those of its merged config, prefixed.
 * `own` is the project's problems so far: a repo's merged config repeats them, so those are left out. */
function validateRepos(cfg: Config, root: string | undefined, own: string[]): string[] {
  const hasWorkspace = Object.hasOwn(cfg, 'workspace');
  const hasRepos = Object.hasOwn(cfg, 'repos');
  const problems: string[] = [];
  if (hasWorkspace !== hasRepos) problems.push('repos and workspace go together: set both or neither');
  if (hasWorkspace && !(typeof cfg.workspace === 'string' && path.isAbsolute(cfg.workspace))) {
    problems.push(`workspace must be an absolute path (got ${literal(cfg.workspace)})`);
  }
  if (!hasRepos) return problems;
  if (!isMap(cfg.repos)) {
    problems.push(`repos must be a map of repo name to its settings (got ${literal(cfg.repos)})`);
    return problems;
  }
  for (const [name, raw] of Object.entries(cfg.repos)) {
    const entry = isMap(raw) ? raw : {};
    if (!REPO_NAME.test(name)) problems.push(`repos.${name} is not a repo name; use lower-case letters, digits and '-'`);
    if (typeof entry.path !== 'string' || !entry.path) {
      problems.push(`repos.${name}.path must be a folder path (got ${literal(entry.path)})`);
    }
    for (const key of Object.keys(entry)) {
      if (key !== 'path' && !REPO_SECTIONS.includes(key)) {
        problems.push(`repos.${name}.${key} cannot be set per repo; set it for the project`);
      }
    }
    problems.push(...validate(repoConfig(cfg, name), root).filter((p) => !own.includes(p)).map((p) => `repos.${name}: ${p}`));
  }
  return problems;
}

/** The folder holding a committed config, here or in a parent up to `stop` (default: the root); null
 * when none. */
export function findCommitted(start: string, stop?: string): string | null {
  let dir = start;
  for (;;) {
    if (isFile(path.join(dir, TEAM_FILE))) return dir;
    const up = path.dirname(dir);
    if (up === dir || dir === stop) return null;
    dir = up;
  }
}
