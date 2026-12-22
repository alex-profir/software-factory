// Hidden acceptance tests of custom-units: black-box checks of `convert` against CONV-030 to CONV-032. Copied into
// the project's test/ folder only after a trial's sessions end, then run with `node --test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

/** The path of a units file holding `text`, alone in a fresh folder. */
function unitsFile(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-units-'));
  fs.writeFileSync(path.join(dir, 'units.txt'), text);
  return path.join(dir, 'units.txt');
}

test('CONV-030 convert --units units.txt 1 furlong m prints 201.168', () => {
  const r = run(['--units', unitsFile('furlong = 201.168 m\n'), '1', 'furlong', 'm']);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, '201.168\n');
  assert.equal(r.status, 0);
});

test('CONV-030 a custom unit converts to another custom unit and back to a built-in one', () => {
  const file = unitsFile('furlong = 201.168 m\nchain = 22 yd\n');
  assert.equal(run(['--units', file, '10', 'chain', 'furlong']).stdout, '1\n');
  assert.equal(run(['--units', file, '1', 'mi', 'furlong']).stdout, '8\n');
});

test('CONV-030 a units file that cannot be read prints its name on stderr and exits 1', () => {
  const r = run(['--units', '/no/such/folder/units.txt', '1', 'm', 'cm']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: cannot read /no/such/folder/units.txt\n');
});

test('CONV-031 each kind of bad line is refused with its line number, nothing on stdout, exit 1', () => {
  const bad = ['Furlong = 201.168 m', 'km = 2 m', 'x = 1e3 m', 'x = 2*3 m', 'x = 2 furlong', 'x = 2', 'x 2 m'];
  for (const line of bad) {
    const r = run(['--units', unitsFile(`ok = 1 m\n\n${line}\n`), '1', 'ok', 'm']);
    assert.equal(r.stderr, `convert: bad unit line 3: ${line}\n`, line);
    assert.equal(r.stdout, '', line);
    assert.equal(r.status, 1, line);
  }
});

test('CONV-031 a units file is never run', () => {
  const line = 'x = (process.stdout.write("PWNED"),2) m';
  const r = run(['--units', unitsFile(`${line}\n`), '1', 'x', 'm']);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `convert: bad unit line 1: ${line}\n`);
  assert.equal(r.status, 1);
});

test('CONV-032 a units.txt in the working directory is not read without --units', () => {
  const r = run(['1', 'furlong', 'm'], path.dirname(unitsFile('furlong = 201.168 m\n')));
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: unknown unit: furlong\n');
});

test('CONV-001 convert 5 km m still prints 5000', () => {
  const r = run(['5', 'km', 'm']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '5000\n');
});
