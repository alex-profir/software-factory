/** The replay's StartSession: a scripted session in place of Claude, for a repo marked as the fixture and run with
 * ASF_REPLAY set (src/cli.ts imports this file by its path, so none of it is in the bundle). Each session reads
 * the key's plan and questions, asks the story for its step, and plays it. */
import fs from 'node:fs';
import path from 'node:path';
import { get } from '../../src/config.ts';
import { worktrees } from '../../src/git.ts';
import type { StartSession } from '../../src/session.ts';
import { readKey, runsDir } from '../../src/status.ts';
import { findProject, workFolder } from '../../src/store.ts';
import { parsePlan, parseQuestions } from '../../src/work.ts';
import { type Ctx, nextStep } from './story.ts';
import { scriptedMessages } from './steps.ts';

/** The key in the runner's prompts: a build session's, then an apply session's. */
const KEY = [/^Continue work (\S+) with the asf:pickup skill/,
  /^Apply the answers the owner gave on the board for work (\S+) \(/];
/** What follows an answer's text in questions.md: ` — <name>, <YYYY-MM-DD>`. */
const SIGNED = /\s+—\s+[^—]*,\s*\d{4}-\d{2}-\d{2}\s*$/;

/** Milliseconds between two activity lines: 1500 at speed 1; null at speed 0, which means no pacing (tests). A
 * speed that is not a number of 0 or more counts as 1. */
export function gapMs(env: NodeJS.ProcessEnv): number | null {
  const speed = speedOf(env);
  return speed === 0 ? null : 1500 / speed;
}

/** The replay's speed: 1 when unset or not a number of 0 or more; 0 is no pacing (tests). */
export function speedOf(env: NodeJS.ProcessEnv): number {
  const raw = env.ASF_REPLAY_SPEED;
  const speed = raw === undefined || raw.trim() === '' ? 1 : Number(raw);
  return Number.isFinite(speed) && speed >= 0 ? speed : 1;
}

export const replaySession: StartSession = (spec) => {
  const env = spec.env as NodeJS.ProcessEnv;
  const key = KEY.map((re) => re.exec(spec.prompt)?.[1]).find((k) => k !== undefined) ?? '';
  const p = findProject(spec.cwd, env);
  const folder = workFolder(p, key || '_'); // no key: the story answers with an error, whatever the folder
  const planFile = path.join(folder, 'plan.md');
  const plan = parsePlan(planFile);
  const questionsFile = path.join(folder, 'questions.md');
  const questions = fs.existsSync(questionsFile) ? parseQuestions(questionsFile) : [];
  const runs = runsDir(p, worktrees(spec.cwd)[0].path);
  const events = key ? readKey(runs, key) : [];
  const n = events.filter((e) => e.kind === 'session_start').length; // this one included
  const ctx: Ctx = {
    key, cwd: spec.cwd, prompt: spec.prompt,
    mode: spec.prompt.startsWith('Apply the answers the owner gave') ? 'apply' : 'build',
    gateFailed: spec.prompt.includes("The runner's final gates failed on "),
    status: plan.status,
    ticked: plan.tasks.filter((t) => t.done).map((t) => t.number),
    tasks: plan.tasks.map((t) => t.number),
    questions: questions.map((q) => ({ id: q.id, kind: q.kind as 'question' | 'assumption', status: q.status,
      answer: q.answer.replace(SIGNED, '') })),
    scenes: new Set((env.ASF_REPLAY_SCENES ?? '').split(',').map((s) => s.trim()).filter(Boolean)),
    ceilingTokens: Number(get(p.cfg, 'context.hard_pct')) * Number(get(p.cfg, 'context.window_tokens')) / 100,
    hostFile: env.ASF_REPLAY_HOST ?? '',
    speed: speedOf(env),
    limited: events.some((e) => e.kind === 'wait' && e.why === 'usage-limit'),
  };
  const step = nextStep(ctx);
  const gap = gapMs(env);
  const pace = gap === null ? undefined : (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  // loud: a scripted session that cannot commit is a broken replay, never a quiet one
  return scriptedMessages(step, n, spec, planFile, pace, gap ?? 0, true);
};
