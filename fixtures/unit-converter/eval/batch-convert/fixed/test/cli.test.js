import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('prints the converted value', () => {
  const r = run('5', 'km', 'm');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '5000\n');
});

test('an unknown unit prints the error on stderr, nothing on stdout, and exits 1', () => {
  const r = run('5', 'km', 'parsec');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: unknown unit: parsec\n');
});

test('--batch prints the results in order, the errors on stderr, and exits 1 when a line failed', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'convert-')), 'batch.txt');
  fs.writeFileSync(file, '5 km m\n5 km parsec\n2 yd ft\n');
  const r = run('--batch', file);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '5000\n6\n');
  assert.equal(r.stderr, 'convert: line 2: unknown unit: parsec\n');
});
