import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convert, format, parseValue, readUnits } from '../src/units.js';

test('converts between metric lengths', () => {
  assert.equal(convert(5, 'km', 'm'), 5000);
  assert.equal(convert(250, 'mm', 'cm'), 25);
});

test('converts between imperial lengths', () => {
  assert.equal(convert(2, 'yd', 'ft'), 6);
  assert.equal(convert(1, 'mi', 'yd'), 1760);
});

test('converts across the two systems', () => {
  assert.equal(format(convert(1, 'mi', 'km')), '1.6093');
  assert.equal(format(convert(10, 'in', 'cm')), '25.4');
});

test('refuses a unit it does not know, whichever side it is on', () => {
  assert.throws(() => convert(1, 'furlong', 'm'), /unknown unit: furlong/);
  assert.throws(() => convert(1, 'm', 'toString'), /unknown unit: toString/);
});

test('reads decimals and negatives, and refuses other text', () => {
  assert.equal(parseValue('-2.5'), -2.5);
  for (const text of ['abc', '1e3', '', '1.', '--1']) assert.throws(() => parseValue(text), /not a number/);
});

test('rounds to four decimals and drops trailing zeros', () => {
  assert.equal(format(1 / 3), '0.3333');
  assert.equal(format(2.5), '2.5');
  assert.equal(format(-0.00001), '0');
});

test('reads custom units in terms of the built-in ones', () => {
  const custom = readUnits('furlong = 201.168 m\n\nchain = 22 yd\n');
  assert.equal(format(convert(1, 'furlong', 'm', custom)), '201.168');
  assert.equal(format(convert(10, 'chain', 'furlong', custom)), '1');
});

test('refuses a bad line of a units file, and never runs its text', () => {
  for (const line of ['m = 2 ft', 'x = 1e3 m', 'x = (process.exit(7),1) m', 'x = 2 furlong', 'Big = 2 m', 'x = 2']) {
    assert.throws(() => readUnits(`ok = 1 m\n${line}\n`), { message: `bad unit line 2: ${line}` });
  }
});
