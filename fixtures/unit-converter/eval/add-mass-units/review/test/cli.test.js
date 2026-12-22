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

test('converts a mass', () => {
  const r = run('2', 'kg', 'g');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '2000\n');
});

test('a length and a mass do not convert', () => {
  const r = run('1', 'kg', 'm');
  assert.equal(r.status, 1);
});
