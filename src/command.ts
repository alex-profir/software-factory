/** Runs one shell command to its end, its time limit or a stop, with everything it started. */
import { spawn } from 'node:child_process';
import os from 'node:os';

/** How long a command told to stop has before it is killed. */
const KILL_AFTER_MS = 5_000;
const MAX_OUTPUT = 256 * 1024 * 1024;
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface Ran {
  /** the exit status; negative: the signal that ended it */
  code: number;
  /** stdout and stderr, in the order they came */
  output: string;
  /** it reached its time limit and was stopped */
  timedOut: boolean;
}

/** Runs `cmd` with /bin/sh in `cwd`. `limitMs`: 0 for no limit. The command leads its own process group, so stopping
 * it also stops what it started: a test runner's workers, or a server left in the background holding its output
 * open. An aborted `signal` stops it the same way. */
export function runCommand(cmd: string, cwd: string, limitMs: number, signal?: AbortSignal): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', 'exec 2>&1\n' + cmd], { cwd, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let killer: NodeJS.Timeout | undefined;
    const send = (name: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, name);
      } catch { /* the group is gone */ }
    };
    const stop = () => {
      if (killer !== undefined) return;
      send('SIGTERM');
      killer = setTimeout(() => {
        send('SIGKILL');
        child.stdout.destroy(); // a process that left the group may still hold it open
      }, KILL_AFTER_MS);
    };
    const onExit = () => send('SIGKILL');
    const limit = limitMs > 0
      ? setTimeout(() => { timedOut = true; stop(); }, Math.min(limitMs, MAX_TIMER_MS)) : undefined;
    const clear = () => {
      clearTimeout(limit);
      clearTimeout(killer);
      signal?.removeEventListener('abort', stop);
      process.off('exit', onExit);
    };
    process.once('exit', onExit);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) stop();
      else chunks.push(chunk);
    });
    child.on('error', (e) => { clear(); reject(e); });
    child.on('close', (status, name) => {
      clear();
      resolve({ code: size > MAX_OUTPUT ? -1 : status ?? -(name ? os.constants.signals[name] : 1), timedOut,
        output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}
