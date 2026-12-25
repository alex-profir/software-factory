// Hidden acceptance tests of set-decimals: black-box checks against CONV-050.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('CONV-050 prints at most the decimals asked for', () => {
  assert.equal(run('--decimals', '1', '1', 'mi', 'km').stdout, '1.6\n');
  assert.equal(run('1', 'mi', 'km').stdout, '1.6093\n');
});

test('CONV-050 refuses what is not a whole number', () => {
  const r = run('--decimals', '1.5', '1', 'mi', 'km');
  assert.equal(r.stderr, 'convert: not a number of decimals: 1.5\n');
  assert.equal(r.status, 1);
});
