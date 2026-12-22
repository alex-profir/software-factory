/** `pnpm demo`: plays the fixture project through the real runner, with scripted sessions in place of Claude, and
 * shows it on the real board. Everything lives in a scratch folder (its own ASF_HOME, the fake host as `gh`, the
 * fixture repo); Ctrl-C stops the board and every run, then removes the folder unless `--dir` was given.
 *
 *   pnpm demo [--speed <x>] [--scenes <a,b>] [--dir <path>] [--no-open] */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openUrl } from '../../src/board/server.ts';
import { liveRuns, processAlive, runsDir } from '../../src/status.ts';
import { findProject } from '../../src/store.ts';
import { type DirectorOpts, seed, tick } from './director.ts';
import { makeFixtureRepo } from './fixture.ts';
import { SCENES } from './story.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const CLI = path.join(ROOT, 'src', 'cli.ts');
const USAGE = 'usage: pnpm demo [--speed <x>] [--scenes <a,b>] [--dir <path>] [--no-open]';
/** How long a process gets to stop after SIGTERM before it is killed. */
const STOP_WAIT_MS = 10_000;

function fail(message: string): never {
  process.stderr.write(`pnpm demo: ${message}\n`);
  process.exit(2);
}

/** The options, checked; exits with a one-line message on anything it cannot use. */
function options(): { speed: number; scenes: string[]; dir: string | null; open: boolean } {
  let v: { speed?: string; scenes?: string; dir?: string; 'no-open'?: boolean };
  try {
    v = parseArgs({ options: { speed: { type: 'string' }, scenes: { type: 'string' }, dir: { type: 'string' },
      'no-open': { type: 'boolean' } }, strict: true, allowPositionals: false }).values;
  } catch (e) {
    fail(`${(e as Error).message}\n${USAGE}`);
  }
  const speed = v.speed === undefined ? 1 : Number(v.speed);
  if (!(Number.isFinite(speed) && speed > 0)) fail(`--speed must be a number above 0 (got ${v.speed})`);
  const scenes = (v.scenes ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = scenes.filter((s) => !(SCENES as readonly string[]).includes(s));
  if (unknown.length) fail(`unknown scene ${unknown.join(', ')}; the scenes are ${SCENES.join(', ')}`);
  let dir: string | null = null;
  if (v.dir !== undefined) {
    dir = path.resolve(v.dir);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) fail(`${dir} is not empty; give a new or empty folder`);
  }
  return { speed, scenes, dir, open: !v['no-open'] };
}

/** Resolves with the first line of the board's output that is its address; rejects if it stops first. */
function boardUrl(board: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    const onData = (chunk: Buffer) => {
      text += chunk.toString('utf8');
      const url = text.split('\n').find((l) => /^http:\/\/\S+$/.test(l.trim()));
      if (url !== undefined) {
        board.stdout?.off('data', onData);
        board.off('exit', onExit);
        resolve(url.trim());
      }
    };
    const onExit = (code: number | null) => reject(new Error(`the board stopped before it started (exit ${code})`));
    board.stdout?.on('data', onData);
    board.once('exit', onExit);
  });
}

/** Sends `signal` to the process group `pid` leads (what the demo spawned detached leads its own, with the gates
 * and git it runs), or to the process alone when it leads none. */
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch { /* already gone */ }
  }
}

/** Sends SIGTERM to each pid's group, waits for them to go, then kills what is left. */
async function stopAll(pids: number[]): Promise<void> {
  for (const pid of pids) signalGroup(pid, 'SIGTERM');
  const end = Date.now() + STOP_WAIT_MS;
  while (pids.some(processAlive) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  for (const pid of pids.filter(processAlive)) signalGroup(pid, 'SIGKILL');
}

const opts = options();
const scratch = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'asf-replay-'));
fs.mkdirSync(scratch, { recursive: true });
const root = fs.realpathSync(scratch);
const logs = path.join(root, 'logs');
for (const d of ['home', 'bin', 'logs']) fs.mkdirSync(path.join(root, d));
fs.symlinkSync(path.join(HERE, 'gh.mjs'), path.join(root, 'bin', 'gh'));
// the demo, the board and every run share this environment: the scratch home, never the owner's
Object.assign(process.env, {
  ASF_HOME: path.join(root, 'home'),
  ASF_REPLAY: path.join(HERE, 'session.ts'),
  ASF_REPLAY_HOST: path.join(root, 'host.json'),
  ASF_REPLAY_SPEED: String(opts.speed),
  ASF_REPLAY_SCENES: opts.scenes.join(','),
  ASF_REPLAY_POLL_S: '5',
  ASF_REPLAY_LIMIT_MARGIN_S: '5',
  PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
});
const env = process.env;

let board: ChildProcess | null = null;
const spawned: number[] = [];
let repo: string | null = null;
let timer: NodeJS.Timeout | undefined;
let ticking: Promise<void> = Promise.resolve();
let stopping = false;

/** Stops the director, the board and every run, removes the scratch folder unless --dir was given, and exits. */
async function shutdown(code: number): Promise<never> {
  stopping = true;
  clearTimeout(timer);
  await ticking;
  if (board !== null && board.exitCode === null && board.signalCode === null) {
    const exited = new Promise((r) => board?.once('exit', r));
    await stopAll([board.pid as number]);
    await exited;
  }
  let live: number[] = [];
  if (repo !== null) {
    try {
      live = liveRuns(runsDir(findProject(repo, env), repo)).filter((r) => r.alive).map((r) => Number(r.data.pid));
    } catch { /* no project yet: no runs either */ }
  }
  await stopAll([...new Set([...live, ...spawned])]);
  if (opts.dir !== null) {
    process.stdout.write(`Stopped. Scratch folder kept in ${root}.\n`);
    process.exit(code);
  }
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    process.stdout.write('Stopped. Scratch folder removed.\n');
  } catch (e) {
    const why = (e as NodeJS.ErrnoException).code ?? (e as Error).message.split('\n')[0];
    process.stderr.write(`pnpm demo: stopped, but could not remove ${root} (${why}); remove it by hand\n`);
    process.exit(code || 1);
  }
  process.exit(code);
}

/** `shutdown`, with anything it throws said in one line rather than left as an unhandled rejection. */
function stop(code: number): void {
  shutdown(code).catch((e: unknown) => {
    process.stderr.write(`pnpm demo: could not stop cleanly: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}\n`);
    process.exit(1);
  });
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (!stopping) stop(0);
  });
}
// a crash must not leave the board behind; it runs in its own process group, so Ctrl-C does not reach it
process.on('exit', () => {
  if (board !== null && board.exitCode === null && board.signalCode === null) board.kill('SIGTERM');
});

try {
  repo = makeFixtureRepo(root).repo;
  const added = spawnSync(process.execPath, [CLI, 'board', 'add', repo], { env, encoding: 'utf8' });
  if (added.status !== 0) throw new Error(`asf board add failed: ${added.stderr.trim()}`);

  board = spawn(process.execPath, [CLI, 'board', '--no-open'], { env, detached: true,
    stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await boardUrl(board);
  board.stdout?.pipe(process.stdout);
  board.once('exit', (c) => {
    if (stopping) return;
    process.stderr.write(`pnpm demo: the board stopped (exit ${c})\n`);
    stop(1);
  });
  process.stdout.write(`Replay board: ${url}\n`);
  if (opts.open) openUrl(url);

  const main = repo;
  const o: DirectorOpts = { repo: main, env, hostFile: env.ASF_REPLAY_HOST as string, speed: opts.speed,
    startRun: (key) => {
      const out = fs.openSync(path.join(logs, `${key}.log`), 'a');
      try {
        const child = spawn(process.execPath, [CLI, 'run', key], { cwd: main, env, detached: true,
          stdio: ['ignore', out, out] });
        child.unref();
        if (child.pid !== undefined) spawned.push(child.pid);
        return new Promise((resolve) => {
          child.once('exit', resolve);
          child.once('error', resolve);
        });
      } finally {
        fs.closeSync(out);
      }
    } };
  seed(o);
  const every = 1000 / opts.speed;
  const next = (): void => {
    if (stopping) return;
    ticking = tick(o).catch((e: unknown) => {
      process.stderr.write(`pnpm demo: ${e instanceof Error ? e.message.trim().split('\n')[0] : String(e)}\n`);
    });
    void ticking.then(() => {
      if (!stopping) timer = setTimeout(next, every);
    });
  };
  next();
  process.stdout.write('Press Ctrl-C to stop.\n');
} catch (e) {
  process.stderr.write(`pnpm demo: ${e instanceof Error ? e.message : String(e)}\n`);
  if (!stopping) stop(1);
}
