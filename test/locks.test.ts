import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { REPO, tmpdir } from './helpers.ts';

const RUNS = 8;
const ROUNDS = 400;

/** A process that, for each line `<file> <time>`, waits for that time and prints whether it took the lock. */
const RUN = `const { lockPid } = await import(${JSON.stringify(path.join(REPO, 'src', 'runner', 'locks.ts'))});
let rest = '';
process.stdin.on('data', (d) => {
  const lines = (rest + d).split('\\n');
  rest = lines.pop();
  for (const line of lines) {
    const [file, at] = line.split(' ');
    while (Date.now() < Number(at)) { /* all at once */ }
    process.stdout.write(lockPid(file) + '\\n');
  }
});
process.stdout.write('up\\n');`;

/** The next line of each process. */
function lines(runs: ChildProcess[]): Promise<string[]> {
  return Promise.all(runs.map((run) => new Promise<string>((resolve) => {
    run.stdout?.once('data', (d) => resolve(String(d).trim()));
  })));
}

it('of runs that find the same dead pid file at the same time, exactly one takes it', async () => {
  const dir = tmpdir();
  const runs = Array.from({ length: RUNS }, () =>
    spawn(process.execPath, ['--input-type=module', '-e', RUN], { stdio: ['pipe', 'pipe', 'inherit'] }));
  try {
    await lines(runs);
    const winners: number[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const file = path.join(dir, `${i}.pid`);
      fs.writeFileSync(file, '99999999'); // no such process
      const said = lines(runs);
      for (const run of runs) run.stdin?.write(`${file} ${Date.now() + 5}\n`);
      winners.push((await said).filter((x) => x === 'true').length);
    }
    expect(winners.filter((n) => n !== 1)).toEqual([]);
  } finally {
    for (const run of runs) run.kill();
  }
}, 60_000);
