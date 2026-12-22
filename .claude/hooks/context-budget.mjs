// Context-budget hook for working on this repo itself with superpowers (this repo is not an asf project, so the
// plugin's own hook stays silent here). Same rule as the factory's: once per session, past BUDGET_PCT of the window,
// tell the model to wrap up. Never fails a session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { usedTokens } from '../../src/budget.ts';

const BUDGET_PCT = 50;
const WINDOW_TOKENS = 1_000_000;

const WRAP_UP = ' Finish the task in progress (or leave it cleanly unstarted) and start no other. '
  + 'Tick its checkbox in the plan, commit, and tell the owner which task is next '
  + 'so a fresh session can pick the plan up. If you are brainstorming or writing a spec or plan, finish that '
  + 'step, save the document, commit, and stop there.';

try {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  // not inside a sub-agent: it must neither be told to wrap up nor use up the one warning
  if (payload.session_id && !payload.agent_id) {
    const used = payload.transcript_path ? usedTokens(payload.transcript_path) : 0;
    const marker = path.join(os.tmpdir(), `asf-dev-budget-${payload.session_id}`);
    if (used * 100 >= BUDGET_PCT * WINDOW_TOKENS && !fs.existsSync(marker)) {
      fs.writeFileSync(marker, '');
      const pct = Math.floor((used * 100) / WINDOW_TOKENS);
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: `Context budget reached: ${pct}% used, budget ${BUDGET_PCT}%.${WRAP_UP}`,
      }));
    }
  }
} catch { /* never fail the session */ }
