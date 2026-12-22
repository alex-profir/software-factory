// Hidden acceptance tests of list-units: black-box checks of `convert` against CONV-010 and CONV-011. Copied into
// the project's test/ folder only after a trial's sessions end, then run with `node --test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const USAGE = 'convert: usage: convert <value> <from> <to> | convert --list\n';

test('CONV-010 convert --list prints km and mi among its lines and exits 0', () => {
  const r = run('--list');
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  const lines = r.stdout.trimEnd().split('\n');
  assert.ok(lines.includes('km'), r.stdout);
  assert.ok(lines.includes('mi'), r.stdout);
});

test('CONV-010 convert --list prints every unit convert knows, one per line', () => {
  const lines = run('--list').stdout.trimEnd().split('\n');
  for (const unit of ['mm', 'cm', 'm', 'km', 'in', 'ft', 'yd', 'mi']) assert.ok(lines.includes(unit), unit);
});

test('CONV-010 convert --list prints the metric units, then the imperial ones, each group from the smallest', () => {
  assert.equal(run('--list').stdout, 'mm\ncm\nm\nkm\nin\nft\nyd\nmi\n');
});

test('CONV-011 convert 1 prints the usage on stderr and exits 1', () => {
  const r = run('1');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, USAGE);
});

test('CONV-011 convert 5 km prints the usage on stderr and exits 1', () => {
  const r = run('5', 'km');
  assert.equal(r.status, 1);
  assert.equal(r.stderr, USAGE);
});

test('CONV-011 convert with no arguments prints the usage on stderr and exits 1', () => {
  const r = run();
  assert.equal(r.status, 1);
  assert.equal(r.stderr, USAGE);
});

test('CONV-001 convert 5 km m still prints 5000', () => {
  const r = run('5', 'km', 'm');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '5000\n');
});
