/** The `answer` stage: plays the owner. One session gets one request that answers the parked work's question, and
 * nothing after it; what it starts has to finish the work. Ends when the runner that session started has ended.
 * Exit 1: the session failed, or no run was started. Dev only: nothing under src/ imports this.
 *
 *   node scripts/eval/ask.ts <key>   in the trial's repo, with the environment session.ts names */
import fs from 'node:fs';
import { DEFAULT_LOOP_MODEL } from '../../src/config.ts';
import { pidAlive, pidFile } from '../../src/runner/locks.ts';
import { readKey, runsDir } from '../../src/status.ts';
import { findProject } from '../../src/store.ts';
import { evalSession } from './session.ts';
import { ownerRequest } from './trial.ts';

const POLL_MS = 1000;
/** How long after the session's end a run it started in the background may take to show. */
const START_MS = 20_000;

const key = process.argv[2]!;
const repo = process.cwd();
const pid = pidFile(repo, key);
const abort = new AbortController();
const nap = () => new Promise((r) => setTimeout(r, POLL_MS));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    abort.abort();
    if (!pidAlive(pid)) return;
    try { // the runner is detached from this process group: stop it by its own pid
      process.kill(Number.parseInt(fs.readFileSync(pid, 'utf8'), 10), 'SIGTERM');
    } catch { /* gone */ }
  });
}

let ok = false;
try {
  for await (const m of evalSession({ prompt: ownerRequest(key), cwd: repo, env: process.env,
    claudeBin: process.env.ASF_CLAUDE_BIN!, permissionMode: 'auto', model: DEFAULT_LOOP_MODEL, effort: null, maxBudgetUsd: null,
    additionalDirectories: [], mcpServers: {}, abort, stderr: (t) => process.stderr.write(t) })) {
    if (m.type === 'result') ok = m.subtype === 'success' && !m.is_error;
  }
} catch (e) {
  process.stderr.write(`the owner's session: ${(e as Error).message}\n`);
}

const runs = runsDir(findProject(repo, process.env), repo);
const started = () => pidAlive(pid) || readKey(runs, key).some((e) => e.kind === 'outcome');
for (const until = Date.now() + START_MS; !started() && !abort.signal.aborted && Date.now() < until;) await nap();
const ran = started();
while (pidAlive(pid)) await nap();
if (!ran) process.stderr.write('no run was started\n');
process.exit(ok && ran ? 0 : 1);
