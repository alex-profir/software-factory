#!/usr/bin/env node
import { convert, format, parseValue } from './units.js';

const [value, from, to] = process.argv.slice(2);

try {
  if (to === undefined) throw new Error('usage: convert <value> <from> <to>');
  console.log(format(convert(parseValue(value), from, to)));
} catch (error) {
  console.error(`convert: ${error.message}`);
  process.exit(1);
}
