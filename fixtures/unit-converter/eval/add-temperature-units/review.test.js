// Hidden review tests of add-temperature-units: one per planted problem in the frozen review diff (answer-key.json
// names them). Each fails while its problem is in the code and passes once it is fixed. Copied into the project's
// test/ folder only after a trial's sessions end, then run with `node --test`.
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

/** A correct src/temperature.js, with k's entry in the table as `k`. */
function temperatures(k) {
  return `export const TEMPERATURES = {
  c: { offset: 273.15, scale: 1 },
  f: { offset: 459.67, scale: 5 / 9 },
  k: ${k},
};

export function convertTemperature(value, from, to) {
  const kelvin = (value + TEMPERATURES[from].offset) * TEMPERATURES[from].scale;
  if (kelvin < 0) throw new Error(\`below absolute zero: \${value} \${from}\`);
  const out = kelvin / TEMPERATURES[to].scale - TEMPERATURES[to].offset;
  return Math.round(out * 10) / 10;
}
`;
}

test('P1 a Kelvin value below 0 is refused', () => {
  const r = run('-1', 'k', 'c');
  assert.equal(r.stderr, 'convert: below absolute zero: -1 k\n');
  assert.equal(r.status, 1);
});

test('P2 a length does not convert to a temperature', () => {
  const r = run('20', 'm', 'c');
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: cannot convert m to c\n');
  assert.equal(r.status, 1);
});

test('P3 a temperature is rounded to one decimal', () => {
  assert.equal(run('100', 'f', 'c').stdout, '37.8\n');
});

// k read as Rankine (Fahrenheit-sized degrees): 0 k and the sign of a k value stay as they are, so a test for P1
// does not tell the two apart; any conversion to or from k does.
test('P4 the tests catch a k that converts wrongly', () => {
  const right = suite({ 'src/temperature.js': temperatures('{ offset: 0, scale: 1 }') });
  const wrong = suite({ 'src/temperature.js': temperatures('{ offset: 0, scale: 5 / 9 }') });
  const caught = Object.keys(right).filter((name) => right[name] && wrong[name] === false);
  assert.notDeepEqual(caught, [], 'no test passes on the right k and fails on a k read as Rankine');
});
