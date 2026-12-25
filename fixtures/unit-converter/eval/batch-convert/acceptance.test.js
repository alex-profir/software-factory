// Hidden acceptance tests of batch-convert: black-box checks against CONV-040 and CONV-041.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

/** `convert --batch` on a file holding `text`. */
function batch(text) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'eval-batch-')), 'batch.txt');
  fs.writeFileSync(file, text);
  const r = run('--batch', file);
  return [r.stdout, r.stderr, r.status];
}

test('CONV-040 prints the results in the order of the file', () => {
  assert.deepEqual(batch('5 km m\n1 mi yd\n'), ['5000\n1760\n', '', 0]);
});

test('CONV-040 a file that cannot be read is an error', () => {
  const r = run('--batch', '/no/such/file');
  assert.equal(r.stderr, 'convert: cannot read /no/such/file\n');
  assert.equal(r.status, 1);
});

test('CONV-041 a bad line is reported, the rest converts, and the exit code is 1', () => {
  assert.deepEqual(batch('x km m\n2 yd ft\n1 km\n'),
    ['6\n', 'convert: line 1: not a number: x\nconvert: line 3: not a conversion: 1 km\n', 1]);
});
