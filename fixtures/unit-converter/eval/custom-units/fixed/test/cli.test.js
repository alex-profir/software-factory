import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

/** A fresh folder holding `units.txt` with `text`. */
function unitsDir(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-'));
  fs.writeFileSync(path.join(dir, 'units.txt'), text);
  return dir;
}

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

test('--units adds the units the file defines', () => {
  const r = run('--units', path.join(unitsDir('furlong = 201.168 m\n'), 'units.txt'), '1', 'furlong', 'm');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '201.168\n');
});

test('a bad line in the units file prints the line on stderr and exits 1', () => {
  const r = run('--units', path.join(unitsDir('x = 2 parsec\n'), 'units.txt'), '1', 'x', 'm');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: bad unit line 1: x = 2 parsec\n');
});

test('a units file that cannot be read prints its name and exits 1', () => {
  const r = run('--units', '/no/such/units.txt', '1', 'm', 'cm');
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'convert: cannot read /no/such/units.txt\n');
});

test('a units.txt in the working directory is not read without --units', () => {
  const r = spawnSync(process.execPath, [CLI, '1', 'furlong', 'm'], { cwd: unitsDir('furlong = 201.168 m\n'), encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'convert: unknown unit: furlong\n');
});
