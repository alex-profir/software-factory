/** The settings the board's page can change: each described once, read with where it comes from, and saved to the
 * one file that is the owner's to change, a committed project's local overrides or the config of a project in the
 * home. Nothing outside the list is ever written. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type Document, isCollection, isScalar, parseDocument, stringify } from 'yaml';
import { type Config, ConfigError, DEFAULTS, DEFAULT_EFFORT, DEFAULT_LOOP_MODEL, EFFORTS, LOCAL_FILE, MODELS, RISKS, STOP_AT, layer, parseConfigText,
  validate } from './config.ts';
import { save, unstage } from './home.ts';
import type { Project } from './store.ts';

export interface Choice { value: string; label: string }
type Kind = 'choice' | 'int' | 'money' | 'time';
type Value = string | number;

interface Setting {
  key: string;
  /** the key's parts, so a surface name with a dot still works */
  path: string[];
  group: 'Models' | 'Context budget' | 'Limits';
  row: string;
  label: string;
  kind: Kind;
  choices?: Choice[];
  min?: number;
  max?: number;
  hint?: string;
  /** the runner takes it from the project, never from a workspace repo */
  projectOnly?: boolean;
}

export interface Field extends Omit<Setting, 'path' | 'projectOnly'> {
  /** '' when unset */
  value: Value;
  /** committed only: the local file sets it */
  yours: boolean;
  /** when yours: what the team's layers give */
  team: Value | null;
  /** the workspace repos that override it */
  repos: Array<{ name: string; value: Value }>;
}

export interface Settings { kind: 'committed' | 'private'; file: string; fields: Field[] }

/** key -> new value; null: reset, that is, drop the local override */
export type Changes = Record<string, Value | null>;


function isMap(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The value at `parts`; undefined when it is not set. */
function lookup(cfg: unknown, parts: string[]): unknown {
  let cur = cfg;
  for (const part of parts) {
    if (!isMap(cur) || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur ?? undefined;
}

/** A config value as the page shows and sends it: a number written as a string is that number. */
function shown(kind: Kind, v: unknown): Value {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return v;
  const text = String(v);
  return (kind === 'int' || kind === 'money') && text.trim() && !Number.isNaN(Number(text)) ? Number(text) : text;
}

const plain = (names: string[]): Choice[] => names.map((n) => ({ value: n, label: n }));

/** The settings of the config `cfg`. `below` is the layer under the file a save writes: a surface's model and
 * effort may be unset only where that layer leaves them so. */
function catalog(cfg: Config, below: Config): Setting[] {
  const out: Setting[] = [];
  const add = (parts: string[], rest: Omit<Setting, 'key' | 'path'>) =>
    out.push({ key: parts.join('.'), path: parts, ...rest });
  const pair = (at: string[], row: string, empty: [string, string] | null) => {
    for (const [i, name, label, names] of [[0, 'model', 'Model', MODELS], [1, 'effort', 'Effort', EFFORTS]] as const) {
      const unset = empty !== null && (at[0] === 'loop' || lookup(below, [...at, name]) === undefined);
      add([...at, name], { group: 'Models', row, label, kind: 'choice',
        choices: [...(unset ? [{ value: '', label: (empty as [string, string])[i] }] : []), ...plain(names)] });
    }
  };
  pair(['loop'], 'Implementer', [`default (${DEFAULT_LOOP_MODEL})`, 'default']);
  pair(['loop', 'review'], 'Review session', ['same as implementer', 'same as implementer']);
  for (const risk of RISKS) pair(['review', 'routing', risk], `Review, ${risk} risk`, null);
  const surfaces = lookup(cfg, ['review', 'surfaces']);
  for (const [name, entry] of Object.entries(isMap(surfaces) ? surfaces : {})) {
    if (isMap(entry)) pair(['review', 'surfaces', name], `Review, ${name}`, ['same as risk level', `default (${DEFAULT_EFFORT})`]);
  }
  const percent = { group: 'Context budget', row: 'Context', kind: 'int', min: 1, max: 100 } as const;
  add(['context', 'budget_pct'], { ...percent, label: 'Wrap up at (%)' });
  add(['context', 'hard_pct'], { ...percent, label: 'Hard stop at (%)' });
  const limit = (parts: string[], row: string, rest: Pick<Setting, 'kind' | 'min' | 'hint' | 'projectOnly'>) =>
    add(parts, { group: 'Limits', row, label: '', ...rest });
  limit(['loop', 'max_sessions'], 'Sessions per ticket', { kind: 'int', min: 1 });
  limit(['loop', 'max_usd_per_session'], '$ per session', { kind: 'money', hint: '0 = no cap' });
  limit(['loop', 'max_usd_per_run'], '$ per run', { kind: 'money', hint: '0 = no cap', projectOnly: true });
  limit(['loop', 'stop_at'], 'Stop at', { kind: 'time', hint: 'HH:MM, empty = never', projectOnly: true });
  limit(['review', 'max_rounds'], 'Review rounds', { kind: 'int', min: 1 });
  limit(['review', 'small_diff_lines'], 'Small diff, in changed lines (0: off)', { kind: 'int', min: 0 });
  limit(['gates', 'attempts'], 'Fix attempts per check', { kind: 'int', min: 1 });
  return out;
}

/** Why `value` does not fit the setting; '' when it does. */
function unfit(s: Setting, value: Value): string {
  if (s.kind === 'choice') {
    const choices = s.choices as Choice[];
    if (choices.some((c) => c.value === value)) return '';
    return `${s.key} must be one of ${choices.map((c) => c.value || 'empty').join(' | ')}`;
  }
  if (s.kind === 'time') {
    return typeof value === 'string' && (value === '' || STOP_AT.test(value)) ? '' : `${s.key} must be empty or HH:MM`;
  }
  const number = typeof value === 'number' && Number.isFinite(value);
  if (s.kind === 'money') return number && value >= 0 ? '' : `${s.key} must be a number, 0 or more`;
  const min = s.min ?? 0;
  if (number && Number.isInteger(value) && value >= min && value <= (s.max ?? Infinity)) return '';
  return `${s.key} must be a whole number${s.max === undefined ? `, ${min} or more` : ` from ${min} to ${s.max}`}`;
}

/** The file a save writes, its text now, the team's file under it (committed), and the layers they give. */
function sources(p: Project) {
  const committed = p.kind === 'committed';
  const file = committed
    ? path.join(p.repo, LOCAL_FILE)
    : p.configPath;
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const name = path.basename(file);
  const team = committed ? { name: path.basename(p.configPath), text: fs.readFileSync(p.configPath, 'utf8') } : null;
  /** the config as it is with `written` in the file */
  const config = (written: string): Config => (team === null ? layer({ name, text: written }, null)
    : layer(team, { name, text: written }));
  const below = team === null ? structuredClone(DEFAULTS) : layer(team, null);
  return { committed, file, name, text, config, below };
}

export function readSettings(p: Project): Settings {
  const at = sources(p);
  const cfg = at.config(at.text);
  const local = at.committed ? parseConfigText(at.name, at.text) : {};
  const repos = Object.entries(isMap(p.projectCfg.repos) ? p.projectCfg.repos : {});
  const fields = catalog(cfg, at.below).map(({ path: parts, projectOnly, ...s }): Field => {
    const yours = lookup(local, parts) !== undefined;
    return { ...s, value: shown(s.kind, lookup(cfg, parts)), yours,
      team: yours ? shown(s.kind, lookup(at.below, parts)) : null,
      repos: projectOnly ? [] : repos.filter(([, entry]) => lookup(entry, parts) !== undefined)
        .map(([name, entry]) => ({ name, value: shown(s.kind, lookup(entry, parts)) })) };
  });
  return { kind: p.kind, file: at.name, fields };
}

/** Set `parts` to `value`, making a map of an empty section on the way (`loop:` with nothing under it). */
function put(doc: Document, parts: string[], value: Value): void {
  if (!isCollection(doc.contents)) doc.contents = null;
  for (let i = 1; i < parts.length; i++) {
    const node = doc.getIn(parts.slice(0, i), true);
    if (node !== undefined && !isCollection(node)) doc.setIn(parts.slice(0, i), doc.createNode({}));
  }
  doc.setIn(parts, value);
}

/** Delete `parts` and every map that leaves empty. */
function remove(doc: Document, parts: string[]): void {
  if (!doc.hasIn(parts)) return;
  doc.deleteIn(parts);
  for (let i = parts.length - 1; i > 0; i--) {
    const node = doc.getIn(parts.slice(0, i), true);
    if (!isCollection(node) || node.items.length) break;
    doc.deleteIn(parts.slice(0, i));
  }
  if (isCollection(doc.contents) && !doc.contents.items.length) doc.contents = null;
}

/** git's exit status in `cwd`; 128 outside a repo. */
function status(cwd: string, args: string[]): number {
  return spawnSync('git', args, { cwd, encoding: 'utf8' }).status ?? 128;
}

/** Have git ignore the local file `name` without changing a tracked file, when it does not already. */
function exclude(repo: string, name: string): void {
  if (status(repo, ['check-ignore', '-q', name]) !== 1) return;
  const common = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const file = path.resolve(repo, common, 'info', 'exclude');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${old && !old.endsWith('\n') ? '\n' : ''}/${name}\n`, 'utf8');
}

function writeWhole(file: string, text: string): void {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file; // a linked file stays a link
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, target);
}

/** The file's text with the changes made, its comments kept. Values already there are replaced where they stand, so
 * the file's layout does not move; adding or removing a key writes the file out anew. */
function edited(at: ReturnType<typeof sources>, found: Array<[Setting, Value | null]>): string {
  const doc = parseDocument(at.text, { version: '1.2' });
  const spliced: Array<[from: number, to: number, now: string]> = [];
  let anew = false;
  for (const [s, value] of found) {
    const under = lookup(at.below, s.path);
    // committed: the team's value needs no override. In the home: an unset choice is a key that is not there.
    const drop = value === null || (at.committed ? value === shown(s.kind, under)
      : value === '' && s.kind === 'choice' && under === undefined);
    if (drop) {
      if (!doc.hasIn(s.path)) continue;
      remove(doc, s.path);
      anew = true;
      continue;
    }
    const node = doc.getIn(s.path, true);
    if (isScalar(node) && node.range && node.range[0] < node.range[1]) {
      const [from, to] = node.range;
      const quoted = at.text[from] === '"' && typeof value === 'string';
      spliced.push([from, to, quoted ? JSON.stringify(value) : stringify(value).trimEnd()]);
    } else {
      anew = true;
    }
    put(doc, s.path, value as Value);
  }
  if (!anew) {
    return spliced.sort((a, b) => b[0] - a[0])
      .reduce((text, [from, to, now]) => text.slice(0, from) + now + text.slice(to), at.text);
  }
  // nothing left: keep the comment lines, and write neither `{}` nor `null`
  if (doc.contents === null) return at.text.split('\n').filter((l) => /^\s*#/.test(l)).map((l) => `${l}\n`).join('');
  return doc.toString({ lineWidth: 0 });
}

/** Save the changes together; [] when saved, else the problems, with nothing written. */
export function saveSettings(p: Project, changes: Changes): string[] {
  try {
    const at = sources(p);
    const cfg = at.config(at.text);
    const settings = catalog(cfg, at.below);
    const found: Array<[Setting, Value | null]> = [];
    const problems: string[] = [];
    for (const [key, value] of Object.entries(changes)) {
      const s = settings.find((x) => x.key === key);
      if (s === undefined) problems.push(`${key} is not a setting`);
      else if (value === null && !at.committed) problems.push(`${key}: there is nothing to reset`);
      else if (value !== null && unfit(s, value)) problems.push(unfit(s, value));
      else found.push([s, value]);
    }
    if (problems.length) return problems;
    if (at.committed && status(p.repo, ['ls-files', '--error-unmatch', at.name]) === 0) {
      return [`${at.name} is tracked by git, so a save would not be just yours`];
    }
    const text = edited(at, found);
    const had = validate(cfg, p.dataRoot);
    const added = validate(at.config(text), p.dataRoot).filter((m) => !had.includes(m));
    if (added.length) return added;
    if (text === at.text) return [];
    writeWhole(at.file, text);
    if (at.committed) {
      exclude(p.repo, at.name);
      return [];
    }
    try {
      save(p, `Settings: ${Object.keys(changes).join(', ')}`, [p.configPath]);
    } catch (e) {
      writeWhole(at.file, at.text);
      unstage(p, [p.configPath]);
      throw e;
    }
    return [];
  } catch (e) {
    if (e instanceof ConfigError) return [e.detail];
    throw e;
  }
}
