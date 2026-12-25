import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convert, convertLines, format, parseValue } from '../src/units.js';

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

test('converts each line of a batch', () => {
  assert.deepEqual(convertLines('5 km m\n1 mi yd\n'), [{ n: 1, result: '5000' }, { n: 2, result: '1760' }]);
});

test('a bad line of a batch gives its number and error, and the rest still converts', () => {
  assert.deepEqual(convertLines('5 km m\nabc km m\n5 km parsec\n5 km\n2 yd ft\n'), [
    { n: 1, result: '5000' },
    { n: 2, error: 'not a number: abc' },
    { n: 3, error: 'unknown unit: parsec' },
    { n: 4, error: 'not a conversion: 5 km' },
    { n: 5, result: '6' },
  ]);
});

test('a batch counts empty lines, takes tabs, and tells a pair of units from its reverse', () => {
  assert.deepEqual(convertLines('1 m mm\r\n\r\n1\tmm  m\r\n1 toString m\r\n'), [
    { n: 1, result: '1000' },
    { n: 3, result: '0.001' },
    { n: 4, error: 'unknown unit: toString' },
  ]);
});
