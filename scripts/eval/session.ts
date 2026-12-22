/** The session `asf run` takes under ASF_EVAL: a real session in a clean environment (no user, project or
 * local settings, only the candidate as a plugin, the claude.ai connectors off) that writes every message to
 * disk as it goes. Dev only: src/cli.ts loads it by a path built at run time, so the bundle holds none of it.
 *
 *   ASF_EVAL_CANDIDATE   absolute path of the candidate checkout, whose src/session.ts starts the session
 *                      (required)
 *   ASF_EVAL_PLUGIN  absolute path of the candidate's plugin, staged apart from its fixtures (required)
 *   ASF_EVAL_RECORD  folder the messages go into, as messages/<n>.jsonl (required)
 *   ASF_EVAL_MODEL   model id (optional) */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { StartSession, claudeSession } from '../../src/session.ts';
import { cleanArgs, cleanEnv } from './clean.ts';

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The file of this session: 1 + the number of sessions already recorded (those of one key run one after another). */
function nextFile(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).length + 1}.jsonl`);
}

export const evalSession: StartSession = async function* (spec) {
  const candidate = need('ASF_EVAL_CANDIDATE');
  const plugin = need('ASF_EVAL_PLUGIN');
  const record = need('ASF_EVAL_RECORD');
  const model = process.env.ASF_EVAL_MODEL;
  const file = nextFile(path.join(record, 'messages'));
  // The session never learns where the judge is: ASF_EVAL_CANDIDATE is the checkout that holds the fixture's hidden
  // tests and answer keys, ASF_EVAL_RECORD the trial's record. This module read what it needs from process.env.
  const env = cleanEnv(spec.env);
  for (const name of Object.keys(env)) if (name.startsWith('ASF_EVAL')) delete env[name];
  // the session is the candidate's own, loaded from its source
  const own = (await import(pathToFileURL(path.join(candidate, 'src', 'session.ts')).href)) as
    { claudeSession: typeof claudeSession };
  for await (const msg of own.claudeSession({ ...spec, env, ...(model ? { model } : {}) }, cleanArgs(plugin))) {
    try { // a failed append never fails the session
      fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), msg })}\n`);
    } catch { /* the record is lost, the session goes on */ }
    yield msg;
  }
};
