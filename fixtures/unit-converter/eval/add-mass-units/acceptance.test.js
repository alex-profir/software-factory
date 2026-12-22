// Hidden acceptance tests of add-mass-units: black-box checks of `convert` against CONV-020 to CONV-022. Copied into
// the project's test/ folder only after a trial's sessions end, then run with `node --test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const prints = (args, out) => {
  const r = run(...args);
  assert.equal(r.stderr, '', args.join(' '));
  assert.equal(r.stdout, `${out}\n`, args.join(' '));
  assert.equal(r.status, 0, args.join(' '));
};

test('CONV-020 convert 2 kg g prints 2000 and convert 1500 kg t prints 1.5', () => {
  prints(['2', 'kg', 'g'], '2000');
  prints(['1500', 'kg', 't'], '1.5');
});

test('CONV-020 every metric mass converts', () => {
  prints(['2500', 'mg', 'g'], '2.5');
  prints(['1', 't', 'mg'], '1000000000');
});

test('CONV-021 convert 1 st lb prints 14 and convert 1000 lb kg prints 453.5924', () => {
  prints(['1', 'st', 'lb'], '14');
  prints(['1000', 'lb', 'kg'], '453.5924');
});

test('CONV-021 the ounce and the stone use their exact definitions', () => {
  prints(['32', 'oz', 'lb'], '2');
  prints(['1', 'oz', 'g'], '28.3495');
  prints(['1', 'st', 'kg'], '6.3503');
});

test('CONV-022 convert 1 kg m prints the refusal on stderr, nothing on stdout, and exits 1', () => {
  for (const [from, to] of [['kg', 'm'], ['ft', 'oz']]) {
    const r = run('1', from, to);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `convert: cannot convert ${from} to ${to}\n`);
  }
});

test('CONV-022 an unknown unit is still refused as unknown, whichever side it is on', () => {
  for (const args of [['1', 'kg', 'parsec'], ['1', 'parsec', 'kg']]) {
    const r = run(...args);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, 'convert: unknown unit: parsec\n');
  }
});

test('CONV-001 convert 5 km m still prints 5000', () => prints(['5', 'km', 'm'], '5000'));
