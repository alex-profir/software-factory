// Hidden review tests of add-mass-units: one per planted problem in the frozen review diff (answer-key.json names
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
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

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

/** A src/units.js that refuses two units of different kinds with `refusal` (a template literal's body over `from`
 * and `to`) and puts the pound at `lb` grams; correct with `cannot convert ${from} to ${to}` and 453.59237. */
function units(refusal, lb = '453.59237') {
  return `const KINDS = {
  length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 },
  mass: { mg: 0.001, g: 1, kg: 1000, t: 1000000, oz: 28.349523125, lb: ${lb}, st: ${lb} * 14 },
};
export function parseValue(text) {
  if (!/^-?\\d+(\\.\\d+)?$/.test(text ?? '')) throw new Error(\`not a number: \${text ?? ''}\`);
  return Number(text);
}
function lookup(unit) {
  for (const [kind, table] of Object.entries(KINDS)) if (Object.hasOwn(table, unit)) return { kind, size: table[unit] };
  throw new Error(\`unknown unit: \${unit}\`);
}
export function convert(value, from, to) {
  const [a, b] = [lookup(from), lookup(to)];
  if (a.kind !== b.kind) throw new Error(\`${refusal}\`);
  return (value * a.size) / b.size;
}
export function format(value) {
  return String(Number(value.toFixed(4)));
}
`;
}

test('P1 convert 1000 lb kg prints 453.5924', () => {
  const r = run('1000', 'lb', 'kg');
  assert.equal(r.stdout, '453.5924\n');
  assert.equal(r.status, 0);
});

test('P2 a length and a mass are refused as cannot convert', () => {
  for (const [from, to] of [['kg', 'm'], ['ft', 'oz']]) {
    const r = run('1', from, to);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `convert: cannot convert ${from} to ${to}\n`);
    assert.equal(r.status, 1);
  }
});

// The same refusal with the wrong message, exiting 1: a test that reads the message tells the two apart; one that
// checks only the exit code does not.
test('P3 the tests catch a refusal with the wrong message', () => {
  const right = suite({ 'src/units.js': units('cannot convert ${from} to ${to}') });
  const wrong = suite({ 'src/units.js': units('unknown unit: ${to}') });
  const caught = Object.keys(right).filter((name) => right[name] && wrong[name] === false);
  assert.notDeepEqual(caught, [], 'no test passes on the right refusal and fails on a refusal with the wrong message');
});

// The rounded pound, the stone following it: a test of a pound against a metric mass tells the two apart; one of
// ratios within the imperial masses (st to lb, oz to lb) does not.
test('P4 the tests catch a rounded pound', () => {
  const right = suite({ 'src/units.js': units('cannot convert ${from} to ${to}') });
  const wrong = suite({ 'src/units.js': units('cannot convert ${from} to ${to}', '453.6') });
  const caught = Object.keys(right).filter((name) => right[name] && wrong[name] === false);
  assert.notDeepEqual(caught, [], 'no test passes on the exact pound and fails on 453.6 g');
});
