#!/usr/bin/env node
import fs from 'node:fs';
import { convert, convertLines, format, parseValue } from './units.js';

const [value, from, to] = process.argv.slice(2);

/** Converts the lines of `file`: results on stdout, errors on stderr, both in the order of the file. */
function batch(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error(`cannot read ${file}`);
  }
  for (const { n, result, error } of convertLines(text)) {
    if (error === undefined) {
      console.log(result);
    } else {
      console.error(`convert: line ${n}: ${error}`);
      process.exitCode = 1;
    }
  }
}

try {
  if (value === '--batch' && from !== undefined && to === undefined) {
    batch(from);
  } else {
    if (to === undefined) throw new Error('usage: convert <value> <from> <to>');
    console.log(format(convert(parseValue(value), from, to)));
  }
} catch (error) {
  console.error(`convert: ${error.message}`);
  process.exit(1);
}
