#!/usr/bin/env node
import { convert, format, parseValue, unitNames } from './units.js';

const args = process.argv.slice(2);

try {
  if (args[0] === '--list') {
    console.log(unitNames().join('\n'));
  } else {
    const [value, from, to] = args;
    if (to === undefined) throw new Error('usage: convert <value> <from> <to> | convert --list');
    console.log(format(convert(parseValue(value), from, to)));
  }
} catch (error) {
  console.error(`convert: ${error.message}`);
  process.exit(1);
}
