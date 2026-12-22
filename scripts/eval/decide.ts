/** The keep-or-revert rule, and `pnpm eval compare`, which applies it to two variants' records. */
import fs from 'node:fs';
import path from 'node:path';
import type { TrialRecord } from './digest.ts';

export interface Counts { caught: number; acceptance: number; badEnds: number }
export type Verdict = { verdict: 'keep' | 'keep-flagged' | 'revert' | 'reject' | 'more-trials'; why: string };
export type Stats = Counts & { trials: number; medianTimeMs: number; medianCostUsd: number };

/** What the loop never changes. A directory ends in `/`. */
const JUDGE = ['fixtures/', 'scripts/eval/', 'test/eval.test.ts', '.claude/skills/improve/'];
const MIN_TRIALS = 3;
const SETTLED_TRIALS = 6;

export function touchesJudge(changed: string[]): string[] {
  return changed.filter((f) => JUDGE.some((j) => (j.endsWith('/') ? f.startsWith(j) : f === j)));
}

const complete = (trials: TrialRecord[]) => trials.filter((x) => !x.partial && x.void === null);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const spread = (xs: number[]) => (xs.length === 0 ? 0 : Math.max(...xs) - Math.min(...xs));
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length === 0 ? 0 : s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function counts(trials: TrialRecord[]): Counts {
  const ok = complete(trials);
  return {
    caught: sum(ok.map((x) => x.caught.length)),
    acceptance: sum(ok.map((x) => Object.values(x.acceptance).filter(Boolean).length)),
    badEnds: ok.filter((x) => x.outcome !== 'stage-end' && x.outcome !== 'done').length,
  };
}

export function stats(trials: TrialRecord[]): Stats {
  const ok = complete(trials);
  return { ...counts(trials), trials: ok.length, medianTimeMs: median(ok.map((x) => x.timeMs)),
    medianCostUsd: median(ok.map((x) => x.costUsd)) };
}

/** How much better the candidate's median time and cost are than best's (negative: worse), and best's spreads. */
function gains(best: TrialRecord[], cand: TrialRecord[]) {
  return {
    timeGain: median(best.map((x) => x.timeMs)) - median(cand.map((x) => x.timeMs)),
    costGain: median(best.map((x) => x.costUsd)) - median(cand.map((x) => x.costUsd)),
    timeSpread: spread(best.map((x) => x.timeMs)),
    costSpread: spread(best.map((x) => x.costUsd)),
  };
}

export function decide(best: TrialRecord[], cand: TrialRecord[]): Verdict {
  const b = complete(best);
  const c = complete(cand);
  if (b.length < MIN_TRIALS || c.length < MIN_TRIALS) {
    return { verdict: 'more-trials', why: `needs at least ${MIN_TRIALS} complete trials on each side (best ${b.length}, candidate ${c.length})` };
  }
  // Counts are sums, so they only compare when both sides have the same number of complete trials.
  if (b.length !== c.length) {
    const [short, need] = b.length < c.length ? ['best', c.length - b.length] : ['candidate', b.length - c.length];
    return { verdict: 'more-trials', why: `the sides differ in complete trials (best ${b.length}, candidate ${c.length}); the ${short} needs ${need} more` };
  }
  const bc = counts(b);
  const cc = counts(c);
  // How much worse the candidate is in each count (negative: better).
  const worse = { caught: bc.caught - cc.caught, acceptance: bc.acceptance - cc.acceptance, badEnds: cc.badEnds - bc.badEnds };
  const entries = Object.entries(worse) as [keyof Counts, number][];
  const drop = entries.filter(([, d]) => d >= 2).map(([k, d]) => `${k} by ${d}`);
  if (drop.length) return { verdict: 'reject', why: `accuracy is worse: ${drop.join(', ')}` };
  const one = entries.filter(([, d]) => d === 1).map(([k]) => k);
  if (one.length) {
    return b.length < SETTLED_TRIALS
      ? { verdict: 'more-trials', why: `${one.join(', ')} is worse by 1; run more trials until each side has ${SETTLED_TRIALS}` }
      : { verdict: 'reject', why: `${one.join(', ')} is still worse by 1 over ${SETTLED_TRIALS} or more trials` };
  }
  const better = entries.filter(([, d]) => d <= -2).map(([k, d]) => `${k} by ${-d}`);
  if (better.length) return { verdict: 'keep-flagged', why: `accuracy is better: ${better.join(', ')}; time and cost may have risen, for the owner to judge` };

  const { timeGain, costGain, timeSpread, costSpread } = gains(b, c);
  if (timeGain > timeSpread && -costGain <= costSpread) {
    return { verdict: 'keep', why: `median time is better by ${timeGain} ms (spread ${timeSpread}) and cost does not rise beyond its spread` };
  }
  if (costGain > costSpread && -timeGain <= timeSpread) {
    return { verdict: 'keep', why: `median cost is better by ${costGain} (spread ${costSpread}) and time does not rise beyond its spread` };
  }
  return { verdict: 'revert', why: `no gain beyond the baseline's spread (time ${timeGain} ms vs ${timeSpread}, cost ${costGain} vs ${costSpread})` };
}

export interface PairResult extends Verdict {
  stage: string;
  key: string;
  best: Stats;
  cand: Stats;
  /** median gains of the candidate (negative: it is worse) and best's spreads, over the complete trials */
  timeGainMs: number;
  costGainUsd: number;
  timeSpreadMs: number;
  costSpreadUsd: number;
}

export function comparePair(stage: string, key: string, best: TrialRecord[], cand: TrialRecord[]): PairResult {
  const g = gains(complete(best), complete(cand));
  return { stage, key, ...decide(best, cand), best: stats(best), cand: stats(cand), timeGainMs: g.timeGain,
    costGainUsd: g.costGain, timeSpreadMs: g.timeSpread, costSpreadUsd: g.costSpread };
}

/** One verdict for the stage+key pairs both variants have. `missing` is how many pairs best has and the candidate
 * lacks. Reject if any pair rejects; more-trials if any needs more or any is missing; else keep-flagged or keep if
 * any pair says so, else revert. A pair that is not worse in accuracy does not veto another's gain. An accuracy gain
 * (keep-flagged) is never vetoed by a rise in time or cost: the pairs that rose beyond their spread are named in
 * `why`, for the owner to judge. A plain keep is reverted when any pair's median time or cost rose beyond its
 * spread. */
export function overall(pairs: PairResult[], missing = 0): Verdict {
  const n = (v: Verdict['verdict']) => pairs.filter((p) => p.verdict === v).length;
  if (pairs.length === 0 && missing === 0) return { verdict: 'revert', why: 'the two variants have no stage and key in common' };
  if (n('reject')) return { verdict: 'reject', why: `${n('reject')} of ${pairs.length} stage/key pairs: reject` };
  if (n('more-trials') || missing) {
    return { verdict: 'more-trials', why: missing ? `the candidate has no trials for ${missing} stage/key pair(s) the best has` : `${n('more-trials')} of ${pairs.length} stage/key pairs: more-trials` };
  }
  const gain = n('keep-flagged') ? 'keep-flagged' : n('keep') ? 'keep' : null;
  if (gain === null) return { verdict: 'revert', why: `${n('revert')} of ${pairs.length} stage/key pairs: revert` };
  const slower = pairs.filter((p) => -p.timeGainMs > p.timeSpreadMs || -p.costGainUsd > p.costSpreadUsd)
    .map((p) => `${p.stage}/${p.key}`);
  if (gain === 'keep-flagged') {
    return { verdict: gain, why: `${n(gain)} of ${pairs.length} stage/key pairs: keep-flagged (accuracy is better)`
      + (slower.length ? `; ${slower.join(', ')} got slower or costlier beyond its spread, for the owner to judge` : '') };
  }
  if (slower.length) {
    return { verdict: 'revert', why: `a pair gains but ${slower.join(', ')} got slower or costlier beyond its spread` };
  }
  return { verdict: gain, why: `${n(gain)} of ${pairs.length} stage/key pairs: ${gain}, no pair is worse beyond its spread` };
}

/** Every trial.json under `dir`. */
function readTrials(dir: string): TrialRecord[] {
  const found: TrialRecord[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'trial.json') found.push(JSON.parse(fs.readFileSync(p, 'utf8')) as TrialRecord);
    }
  };
  walk(dir);
  return found;
}

const group = (trials: TrialRecord[]) => {
  const m = new Map<string, TrialRecord[]>();
  for (const x of trials) m.set(`${x.stage}/${x.key}`, [...(m.get(`${x.stage}/${x.key}`) ?? []), x]);
  return m;
};

/** The candidate's `changed` and `base`; `changed` is null unless meta.json is readable and holds an array of strings. */
function readChanged(file: string): { changed: string[] | null; base: string | null } {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8')) as { changed?: unknown; base?: unknown };
    const base = typeof m?.base === 'string' ? m.base : null;
    return Array.isArray(m?.changed) && m.changed.every((f) => typeof f === 'string') ? { changed: m.changed as string[], base } : { changed: null, base };
  } catch {
    return { changed: null, base: null };
  }
}

export const COMPARE_USAGE = 'pnpm eval compare <best-dir>... <candidate-variant-dir>';

/** `pnpm eval compare`: prints the verdict as JSON and returns the exit code. The last folder is the candidate's
 * variant; the ones before it hold the best's trials, each a variant folder or a stage folder inside one, and together
 * they are the best (a stage and key may come from only one of them). */
export function compareCommand(args: string[]): number {
  if (args.length < 2) {
    process.stderr.write(`pnpm eval: compare takes the best's folders and then the candidate's\nusage: ${COMPARE_USAGE}\n`);
    return 2;
  }
  const bestDirs = args.slice(0, -1);
  const candDir = args[args.length - 1]!;
  for (const d of args) {
    if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) {
      process.stderr.write(`pnpm eval: ${d} is not a folder\nusage: ${COMPARE_USAGE}\n`);
      return 2;
    }
  }
  const best = new Map<string, TrialRecord[]>();
  const from = new Map<string, string>();
  for (const d of bestDirs) {
    for (const [k, trials] of group(readTrials(d))) {
      if (from.has(k)) {
        process.stderr.write(`pnpm eval: ${k} has trials in both ${from.get(k)} and ${d}; give each stage and key from one best folder\n`);
        return 2;
      }
      from.set(k, d);
      best.set(k, trials);
    }
  }
  const cand = group(readTrials(candDir));
  const pairs = [...best.keys()].filter((k) => cand.has(k)).sort().map((k) => {
    const stage = k.slice(0, k.indexOf('/'));
    return comparePair(stage, k.slice(stage.length + 1), best.get(k)!, cand.get(k)!);
  });
  const missing = [...best.keys()].filter((k) => !cand.has(k)).length;
  const shared = (g: Map<string, TrialRecord[]>) => pairs.flatMap((p) => g.get(`${p.stage}/${p.key}`)!);
  const meta = readChanged(path.join(candDir, 'meta.json'));
  const judge = meta.changed === null ? [] : touchesJudge(meta.changed);
  const verdict: Verdict = meta.changed === null
    ? { verdict: 'reject', why: 'the candidate has no readable meta.json `changed`, so it cannot show it leaves the judge alone' }
    : judge.length ? { verdict: 'reject', why: `the candidate changes the judge: ${judge.join(', ')}` } : overall(pairs, missing);
  // Over all shared pairs together only the counts mean something: a median would mix stages. Medians are per pair.
  const pooled = (g: Map<string, TrialRecord[]>) => ({ trials: complete(shared(g)).length, ...counts(shared(g)) });
  process.stdout.write(`${JSON.stringify({ ...verdict, base: meta.base, pooled: { best: pooled(best), cand: pooled(cand) },
    pairs }, null, 2)}\n`);
  return 0;
}
