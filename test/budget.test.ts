import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { hook, usedTokens } from '../src/budget.ts';
import { tmpdir, write } from './helpers.ts';

function message(input: number, created: number, read: number, sidechain = false): string {
  const usage = { input_tokens: input, cache_creation_input_tokens: created, cache_read_input_tokens: read, output_tokens: 77 };
  return JSON.stringify({ type: 'assistant', isSidechain: sidechain, message: { usage } });
}

describe('context budget', () => {
  let tmp: string;
  beforeEach(() => { tmp = tmpdir(); });
  const transcript = (...lines: string[]) => write(tmp, 't.jsonl', lines.join('\n') + '\n');

  it('usage comes from the last main-conversation message', () => {
    const t = transcript(message(1000, 2000, 3000), 'not json', message(900000, 0, 0, true));
    expect(usedTokens(t)).toBe(6000);
  });

  it('a message with a server-tool pass counts the context once, from its last pass', () => {
    const pass = (type: string, read: number) => ({ type, input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: read });
    const usage = { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 11000,
      iterations: [pass('message', 5000), pass('advisor_message', 9000), pass('message', 6000)] };
    expect(usedTokens(transcript(JSON.stringify({ type: 'assistant', message: { usage } })))).toBe(6001);
  });

  it('fires once at the budget and names the numbers', () => {
    write(tmp, 'proj/asf.config.yaml', 'version: 1\ncontext:\n  budget_pct: 50\n  window_tokens: 10000\n');
    const payload = { transcript_path: transcript(message(200, 2000, 3000)), session_id: 's1', cwd: path.join(tmp, 'proj') };
    const env = { ASF_UNATTENDED: '1' };
    const first = hook(payload, env, tmp);
    expect(first?.decision).toBe('block');
    expect(first?.reason.startsWith('Context budget reached: 52% used, budget 50%.')).toBe(true);
    expect(hook(payload, env, tmp)).toBeNull();
  });

  it('says nothing inside a sub-agent and still warns the main session', () => {
    write(tmp, 'proj/asf.config.yaml', 'version: 1\ncontext:\n  budget_pct: 50\n  window_tokens: 10000\n');
    const payload = { transcript_path: transcript(message(200, 2000, 3000)), session_id: 's4', cwd: path.join(tmp, 'proj') };
    expect(hook({ ...payload, agent_id: 'a1' }, {}, tmp)).toBeNull();
    expect(hook(payload, {}, tmp)?.decision).toBe('block');
  });

  it('uses the budget a run handed its session, not one saved since', () => {
    write(tmp, 'proj/asf.config.yaml', 'version: 1\ncontext:\n  budget_pct: 90\n  hard_pct: 95\n  window_tokens: 1000000\n');
    const payload = { transcript_path: transcript(message(200, 2000, 3000)), session_id: 's3', cwd: path.join(tmp, 'proj') };
    const env = { ASF_UNATTENDED: '1', ASF_BUDGET_PCT: '40', ASF_WINDOW_TOKENS: '10000' };
    expect(hook(payload, env, tmp)?.reason.startsWith('Context budget reached: 52% used, budget 40%.')).toBe(true);
  });

  it('a payload without a session id never fires', () => {
    write(tmp, 'proj/asf.config.yaml', 'version: 1\ncontext:\n  budget_pct: 50\n  window_tokens: 10000\n');
    const payload = { transcript_path: transcript(message(0, 0, 9000)), cwd: path.join(tmp, 'proj') };
    expect(hook(payload, {}, tmp)).toBeNull();
  });

  it('is silent outside a project', () => {
    fs.mkdirSync(path.join(tmp, 'plain'));
    const payload = { transcript_path: transcript(message(0, 0, 190000)), // 95% of the default window
      session_id: 's2', cwd: path.join(tmp, 'plain') };
    expect(hook(payload, {}, tmp)).toBeNull();
  });
});
