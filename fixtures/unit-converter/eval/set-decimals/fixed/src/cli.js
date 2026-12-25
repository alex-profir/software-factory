#!/usr/bin/env node
import { convert, format, parseDecimals, parseValue } from './units.js';

const args = process.argv.slice(2);

try {
  let decimals;
  if (args[0] === '--decimals') {
    decimals = parseDecimals(args[1]);
    args.splice(0, 2);
  }
  const [value, from, to] = args;
  if (to === undefined) throw new Error('usage: convert <value> <from> <to>');
  console.log(format(convert(parseValue(value), from, to), decimals));
} catch (error) {
  console.error(`convert: ${error.message}`);
  process.exit(1);
}
