import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

test('--decimals sets how many decimals are printed', () => {
  const r = run('--decimals', '1', '1', 'mi', 'km');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '1.6\n');
});
