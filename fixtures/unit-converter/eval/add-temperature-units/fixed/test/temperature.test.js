import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { convert, format } from '../src/units.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('converts between any two of c, f and k', () => {
  assert.equal(format(convert(20, 'c', 'f')), '68');
  assert.equal(format(convert(212, 'f', 'c')), '100');
  assert.equal(format(convert(-40, 'c', 'f')), '-40');
  assert.equal(format(convert(373.15, 'k', 'c')), '100');
});

test('the command prints the converted temperature', () => {
  const r = run('20', 'c', 'f');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '68\n');
});

test('a temperature and a length do not convert to one another', () => {
  const r = run('20', 'c', 'm');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: cannot convert c to m\n');
  assert.throws(() => convert(1, 'km', 'k'), /cannot convert km to k/);
});

test('an unknown unit beside a temperature is still an unknown unit', () => {
  assert.throws(() => convert(1, 'c', 'parsec'), /unknown unit: parsec/);
});

test('a temperature below absolute zero is refused, whatever its unit', () => {
  const r = run('-300', 'c', 'f');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: below absolute zero: -300 c\n');
  assert.throws(() => convert(-1, 'k', 'c'), /below absolute zero: -1 k/);
  assert.equal(format(convert(0, 'k', 'k')), '0');
});

test('a temperature has at most one decimal', () => {
  assert.equal(run('100', 'f', 'c').stdout, '37.8\n');
});
