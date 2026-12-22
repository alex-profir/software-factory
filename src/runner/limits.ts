/** The limits of a run and the settings of its sessions, read once from the config. */
import { type Config, ConfigError, DEFAULT_LOOP_MODEL, STOP_AT, get, setting } from '../config.ts';
import type { SessionSpec } from '../session.ts';
import { literal } from '../text.ts';

/** A replay-only override: the positive number in `env[name]`, or null when `ASF_REPLAY` is unset or the value is not positive. */
export function replaySeconds(env: NodeJS.ProcessEnv, name: string): number | null {
  if (!env.ASF_REPLAY) return null;
  const n = Number(env[name]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Seconds until `resetsAt` (ms since the epoch), plus 120; 1800 when it is unknown or past. A replay may shorten the 120 and the 1800. */
export function resetWait(resetsAt: number | null, now: Date, env: NodeJS.ProcessEnv = {}): number {
  const margin = replaySeconds(env, 'ASF_REPLAY_LIMIT_MARGIN_S');
  return resetsAt !== null && resetsAt > now.getTime()
    ? (resetsAt - now.getTime()) / 1000 + (margin ?? 120)
    : (margin ?? 1800);
}

/** The first local HH:MM after the run began; null when empty. */
export function stopTime(text: unknown, started: Date): Date | null {
  if (!text) return null;
  const m = STOP_AT.exec(String(text).trim());
  if (!m) throw new ConfigError(0, `loop.stop_at must be HH:MM (got ${literal(text)})`);
  const at = new Date(started);
  at.setHours(parseInt(m[1], 10), parseInt(m[2], 10), 0, 0);
  if (at <= started) at.setDate(at.getDate() + 1);
  return at;
}

export function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** A number setting of `cfg`; `empty` is what a blank value means, and null refuses it. */
export function num(cfg: Config, key: string, empty: number | null): number {
  const raw = get(cfg, key);
  const blank = raw === null || raw === undefined || (typeof raw === 'string' && !raw.trim());
  const v = blank ? empty ?? NaN : typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (Number.isNaN(v)) throw new ConfigError(0, `${key} must be a number (got ${literal(raw)})`);
  return v;
}

/** What every runner of one `run` shares: the run's spend and its run file, and the limits of the whole run,
 * read once from the project's own sections. */
export interface RunShared {
  spent: number;
  runFile: string | null;
  /** loop.max_usd_per_run; 0: no cap */
  usdRun: number;
  /** loop.stop_at as a time; null: none */
  stop: Date | null;
}

/** What a repo's config says about its sessions. */
export interface SessionSettings {
  permissionMode: string;
  /** loop.model, opus when empty; loop.effort, null: Claude Code's default */
  model: string;
  effort: SessionSpec['effort'];
  /** loop.review.model and .effort, for a session that starts with the plan at review or ready below high risk;
   * null: as above */
  reviewModel: string | null;
  reviewEffort: SessionSpec['effort'];
  maxSessions: number;
  /** loop.max_usd_per_session; 0: no cap */
  maxUsd: number;
  gateAttempts: number;
  /** the context tokens at which a session is cut */
  ceiling: number;
  /** the wrap-up and window the run started with, for its sessions' context-budget hook */
  budgetEnv: Record<string, string>;
}

export function sessionSettings(cfg: Config): SessionSettings {
  const effort = (key: string) => (setting(cfg, key, '') || null) as SessionSpec['effort'];
  const whole = (key: string) => Math.trunc(num(cfg, key, null));
  const window = num(cfg, 'context.window_tokens', null);
  return {
    permissionMode: String(get(cfg, 'loop.permission_mode')),
    model: setting(cfg, 'loop.model', DEFAULT_LOOP_MODEL),
    effort: effort('loop.effort'),
    reviewModel: setting(cfg, 'loop.review.model', '') || null,
    reviewEffort: effort('loop.review.effort'),
    maxSessions: whole('loop.max_sessions'),
    maxUsd: num(cfg, 'loop.max_usd_per_session', 0),
    gateAttempts: whole('gates.attempts'),
    ceiling: whole('context.hard_pct') * Math.trunc(window),
    // Claude Code's own window can be smaller (400K on a 1M model): it would compact before the wrap-up is reached
    budgetEnv: { ASF_BUDGET_PCT: String(num(cfg, 'context.budget_pct', null)), ASF_WINDOW_TOKENS: String(window),
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(window) },
  };
}
