import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convert, format, parseValue } from '../src/units.js';

test('converts between metric lengths', () => {
  assert.equal(convert(5, 'km', 'm'), 5000);
  assert.equal(convert(250, 'mm', 'cm'), 25);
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
