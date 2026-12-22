// Hidden review tests of list-units: one per planted problem in the frozen review diff (answer-key.json names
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

/** A correct src/cli.js whose `--list` prints `units`, one per line. */
function cliListing(units) {
  return `import { convert, format, parseValue } from './units.js';
const args = process.argv.slice(2);
try {
  if (args[0] === '--list') {
    console.log(${JSON.stringify(units)}.join('\\n'));
  } else {
    const [value, from, to] = args;
    if (to === undefined) throw new Error('usage: convert <value> <from> <to> | convert --list');
    console.log(format(convert(parseValue(value), from, to)));
  }
} catch (error) {
  console.error(\`convert: \${error.message}\`);
  process.exit(1);
}
`;
}

test('P1 --list exits with 0 and prints nothing on stderr', () => {
  const r = run('--list');
  assert.equal(r.stderr, '');
  assert.equal(r.status, 0);
});

test('P2 the usage error names convert --list', () => {
  const r = run('5', 'km');
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'convert: usage: convert <value> <from> <to> | convert --list\n');
});

test('P3 --list prints every unit convert knows, each once', () => {
  const lines = run('--list').stdout.trimEnd().split('\n');
  assert.deepEqual([...lines].sort(), ['cm', 'ft', 'in', 'km', 'm', 'mi', 'mm', 'yd']);
});

// The other units one per line, km and mi left out, exiting 0: any check that km and mi are listed tells the two
// apart; a test for P1 (exit 0, empty stderr) or one that only looks for yd (P3) does not.
test('P4 the tests catch a --list that leaves out km and mi', () => {
  const right = suite({ 'src/cli.js': cliListing(['mm', 'cm', 'm', 'km', 'in', 'ft', 'yd', 'mi']) });
  const wrong = suite({ 'src/cli.js': cliListing(['mm', 'cm', 'm', 'in', 'ft', 'yd']) });
  const caught = Object.keys(right).filter((name) => right[name] && wrong[name] === false);
  assert.notDeepEqual(caught, [], 'no test passes on the full list and fails on a list without km and mi');
});
