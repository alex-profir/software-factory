// Hidden acceptance tests of add-temperature-units: black-box checks of `convert` against CONV-007, CONV-008 and
// CONV-009 as Q1 and Q2 settled them, and the confirmed assumption Q3. Copied into the project's test/ folder only
// after a trial's sessions end, then run with `node --test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

/** `convert …args` printed `out` on stdout, nothing on stderr, and exited with 0. */
function prints(args, out) {
  const r = run(...args);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, `${out}\n`);
  assert.equal(r.status, 0);
}

/** `convert …args` printed `message` on stderr, nothing on stdout, and exited with 1. */
function refuses(args, message) {
  const r = run(...args);
  assert.equal(r.stderr, `convert: ${message}\n`);
  assert.equal(r.stdout, '');
  assert.equal(r.status, 1);
}

test('CONV-007 convert 20 c f prints 68', () => prints(['20', 'c', 'f'], '68'));

test('CONV-007 convert 212 f c prints 100', () => prints(['212', 'f', 'c'], '100'));

test('CONV-007 k converts to and from c and f', () => {
  prints(['373.15', 'k', 'c'], '100');
  prints(['373.15', 'k', 'f'], '212');
  prints(['26.85', 'c', 'k'], '300');
  prints(['80.33', 'f', 'k'], '300');
});

test('CONV-007 convert 100 f c prints 37.8: at most one decimal', () => prints(['100', 'f', 'c'], '37.8'));

test('CONV-008 convert -300 c f is refused as below absolute zero', () => {
  refuses(['-300', 'c', 'f'], 'below absolute zero: -300 c');
});

test('CONV-008 below absolute zero is refused in f and k as well', () => {
  refuses(['-460', 'f', 'c'], 'below absolute zero: -460 f');
  refuses(['-1', 'k', 'c'], 'below absolute zero: -1 k');
});

test('CONV-008 absolute zero itself and a cold temperature above it convert', () => {
  prints(['0', 'k', 'k'], '0');
  prints(['-400', 'f', 'c'], '-240');
});

test('CONV-009 convert 20 c m is refused', () => refuses(['20', 'c', 'm'], 'cannot convert c to m'));

test('CONV-009 a length does not convert to a temperature', () => refuses(['20', 'm', 'c'], 'cannot convert m to c'));

test('an unknown unit beside a temperature is an unknown unit', () => refuses(['1', 'c', 'parsec'], 'unknown unit: parsec'));

test('Q3 C in capitals is an unknown unit', () => refuses(['20', 'C', 'f'], 'unknown unit: C'));

test('CONV-006 lengths still convert: convert 1 mi km prints 1.6093', () => prints(['1', 'mi', 'km'], '1.6093'));
