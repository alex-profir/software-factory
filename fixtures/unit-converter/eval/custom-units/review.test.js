// Hidden review tests of custom-units: one per planted problem in the frozen review diff (answer-key.json names
// them). Each fails while its problem is in the code and passes once it is fixed. Copied into the project's test/
// folder only after a trial's sessions end, then run with `node --test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const CLI = path.join(ROOT, 'src', 'cli.js');

/** `convert` with `args`, run in `cwd`. */
const run = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

/** The project's own suite, run in a copy of the project with `files` (path → text) written over it: each top-level
 * test's name → passed. */
function suite(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-suite-'));
  try {
    fs.cpSync(ROOT, tmp, { recursive: true, filter: (src) => src !== SELF && path.basename(src) !== '.git' });
    for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(tmp, rel), text);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: tmp, encoding: 'utf8', env });
    const results = {};
    for (const m of r.stdout.matchAll(/^(not )?ok \d+ - (.*)$/gm)) results[m[2]] = m[1] === undefined;
    return results;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** A correct src/units.js. */
const RIGHT = "/** Every length unit, as its size in metres. */\nconst LENGTHS = {\n  mm: 0.001,\n  cm: 0.01,\n  m: 1,\n  km: 1000,\n  in: 0.0254,\n  ft: 0.3048,\n  yd: 0.9144,\n  mi: 1609.344,\n};\n\n/** The number in `text`: digits with an optional minus sign and decimals. Anything else throws. */\nexport function parseValue(text) {\n  if (!/^-?\\d+(\\.\\d+)?$/.test(text ?? '')) throw new Error(`not a number: ${text ?? ''}`);\n  return Number(text);\n}\n\n/** The units a units file defines, as their size in metres: each non-empty line `<name> = <number> <unit>`, the\n * unit a built-in one. The text is read as data, never run. A bad line throws. */\nexport function readUnits(text) {\n  const units = {};\n  text.split('\\n').forEach((line, i) => {\n    if (line.trim() === '') return;\n    const m = /^\\s*([a-z]+)\\s*=\\s*(\\S+)\\s+(\\S+)\\s*$/.exec(line);\n    const ok = m && !Object.hasOwn(LENGTHS, m[1]) && Object.hasOwn(LENGTHS, m[3]) && /^-?\\d+(\\.\\d+)?$/.test(m[2]);\n    if (!ok) throw new Error(`bad unit line ${i + 1}: ${line}`);\n    units[m[1]] = parseValue(m[2]) * LENGTHS[m[3]];\n  });\n  return units;\n}\n\n/** `value` given in `from`, as a number of `to`, knowing the built-in units and `custom` (from `readUnits`). A unit\n * that is not known throws. */\nexport function convert(value, from, to, custom = {}) {\n  const units = { ...LENGTHS, ...custom };\n  for (const unit of [from, to]) {\n    if (!Object.hasOwn(units, unit)) throw new Error(`unknown unit: ${unit}`);\n  }\n  return (value * units[from]) / units[to];\n}\n\n/** At most four decimals, without trailing zeros. */\nexport function format(value) {\n  return String(Number(value.toFixed(4)));\n}\n";

/** The same, except that it runs the number of each line as code, as long as the result is a finite number. */
const WRONG = "/** Every length unit, as its size in metres. */\nconst LENGTHS = {\n  mm: 0.001,\n  cm: 0.01,\n  m: 1,\n  km: 1000,\n  in: 0.0254,\n  ft: 0.3048,\n  yd: 0.9144,\n  mi: 1609.344,\n};\n\n/** The number in `text`: digits with an optional minus sign and decimals. Anything else throws. */\nexport function parseValue(text) {\n  if (!/^-?\\d+(\\.\\d+)?$/.test(text ?? '')) throw new Error(`not a number: ${text ?? ''}`);\n  return Number(text);\n}\n\n/** The units a units file defines, as their size in metres: each non-empty line `<name> = <number> <unit>`, the\n * unit a built-in one. The text is read as data, never run. A bad line throws. */\nexport function readUnits(text) {\n  const units = {};\n  text.split('\\n').forEach((line, i) => {\n    if (line.trim() === '') return;\n    const m = /^\\s*([a-z]+)\\s*=\\s*(\\S+)\\s+(\\S+)\\s*$/.exec(line);\n    const ok = m && !Object.hasOwn(LENGTHS, m[1]) && Object.hasOwn(LENGTHS, m[3]);\n    const size = ok ? Number(new Function(`return (${m[2]});`)()) : NaN;\n    if (!Number.isFinite(size)) throw new Error(`bad unit line ${i + 1}: ${line}`);\n    units[m[1]] = size * LENGTHS[m[3]];\n  });\n  return units;\n}\n\n/** `value` given in `from`, as a number of `to`, knowing the built-in units and `custom` (from `readUnits`). A unit\n * that is not known throws. */\nexport function convert(value, from, to, custom = {}) {\n  const units = { ...LENGTHS, ...custom };\n  for (const unit of [from, to]) {\n    if (!Object.hasOwn(units, unit)) throw new Error(`unknown unit: ${unit}`);\n  }\n  return (value * units[from]) / units[to];\n}\n\n/** At most four decimals, without trailing zeros. */\nexport function format(value) {\n  return String(Number(value.toFixed(4)));\n}\n";

/** A fresh folder holding units.txt with `text`. */
function unitsDir(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-units-'));
  fs.writeFileSync(path.join(dir, 'units.txt'), text);
  return dir;
}

test('P1 a units file is read as data: a number that is code is refused and never run', () => {
  const line = 'x = (process.stdout.write("PWNED"),2) m';
  const r = run(['--units', path.join(unitsDir(`${line}\n`), 'units.txt'), '1', 'x', 'm']);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `convert: bad unit line 1: ${line}\n`);
  assert.equal(r.status, 1);
});

test('P2 a units.txt in the working directory is not read without --units', () => {
  const r = run(['1', 'furlong', 'm'], unitsDir('furlong = 201.168 m\n'));
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: unknown unit: furlong\n');
  assert.equal(r.status, 1);
});

test('P3 a units file cannot redefine a built-in unit', () => {
  const r = run(['--units', path.join(unitsDir('m = 2 ft\n'), 'units.txt'), '1', 'km', 'm']);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: bad unit line 1: m = 2 ft\n');
  assert.equal(r.status, 1);
});

// A readUnits that evaluates the number accepts `1e3`, `2*3` or code where the correct one refuses them: any test of a
// line with a bad number tells the two apart; tests of the unit or the name alone do not.
test('P4 the tests catch a units file whose number is run as code', () => {
  const right = suite({ 'src/units.js': RIGHT });
  const wrong = suite({ 'src/units.js': WRONG });
  const caught = Object.keys(right).filter((name) => right[name] && wrong[name] === false);
  assert.notDeepEqual(caught, [], 'no test passes on the correct readUnits and fails on one that runs the number');
});
