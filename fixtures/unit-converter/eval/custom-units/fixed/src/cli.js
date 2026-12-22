#!/usr/bin/env node
import fs from 'node:fs';
import { convert, format, parseValue, readUnits } from './units.js';

const args = process.argv.slice(2);

try {
  let custom = {};
  if (args[0] === '--units' && args.length > 1) {
    const file = args[1];
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      throw new Error(`cannot read ${file}`);
    }
    custom = readUnits(text);
    args.splice(0, 2);
  }
  const [value, from, to] = args;
  if (to === undefined) throw new Error('usage: convert <value> <from> <to>');
  console.log(format(convert(parseValue(value), from, to, custom)));
} catch (error) {
  console.error(`convert: ${error.message}`);
  process.exit(1);
}
