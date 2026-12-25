// Hidden review tests of batch-convert: one per planted problem (answer-key.json names them).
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

test('P1 a bad line after an empty one keeps its number in the file', () => {
  assert.deepEqual(batch('5 km m\n\nabc km m\n'), ['5000\n', 'convert: line 3: not a number: abc\n', 1]);
});

test('P2 a pair of units is not taken for another with the same letters', () => {
  assert.deepEqual(batch('1 m mm\n1 mm m\n'), ['1000\n0.001\n', '', 0]);
});

test('P3 a unit named like an object property is unknown', () => {
  assert.deepEqual(batch('1 toString m\n'), ['', 'convert: line 1: unknown unit: toString\n', 1]);
});

test('P4 the parts of a line may be separated by tabs or several spaces', () => {
  assert.deepEqual(batch('5\tkm\tm\n5  km  m\n'), ['5000\n5000\n', '', 0]);
});

test('P5 a batch prints what the single conversion prints', () => {
  const alone = run('15', 'cm', 'km').stdout;
  assert.deepEqual(batch('15 cm km\n'), [alone, '', 0]);
});
