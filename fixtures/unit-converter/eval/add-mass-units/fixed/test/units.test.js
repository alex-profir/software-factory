import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convert, format, parseValue } from '../src/units.js';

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

test('converts between metric masses', () => {
  assert.equal(convert(2, 'kg', 'g'), 2000);
  assert.equal(convert(1500, 'kg', 't'), 1.5);
  assert.equal(convert(250, 'mg', 'g'), 0.25);
});

test('converts imperial masses with their exact definitions', () => {
  assert.equal(format(convert(1, 'st', 'lb')), '14');
  assert.equal(format(convert(16, 'oz', 'lb')), '1');
  assert.equal(format(convert(1000, 'lb', 'kg')), '453.5924');
});

test('refuses to convert between a length and a mass, after the unknown-unit check', () => {
  assert.throws(() => convert(1, 'kg', 'm'), { message: 'cannot convert kg to m' });
  assert.throws(() => convert(1, 'ft', 'oz'), { message: 'cannot convert ft to oz' });
  assert.throws(() => convert(1, 'kg', 'parsec'), { message: 'unknown unit: parsec' });
});
