/** Spec files: requirement headings, planned markers, tombstones, next free ID. */
import fs from 'node:fs';
import path from 'node:path';

export const ID_RE = /\b([A-Z][A-Z0-9]{1,9})-(\d{3,})\b/g;
export const PREFIX_RE = /^[A-Z][A-Z0-9]{1,9}$/;
const HEADING = /^###\s+([A-Z][A-Z0-9]{1,9})-(\d{3,})(?:\s+(.*?))?\s*$/;
const PLANNED = /^(.*?)\s*·\s*planned(?:\s*→\s*(\S+))?\s*$/;
const HEADER_LINE = /^([a-z][a-z-]*):\s*(.*?)\s*$/;

export interface Requirement {
  id: string;
  prefix: string;
  number: number;
  title: string;
  planned: boolean;
  home: string | null;
  removed: boolean;
  path: string;
  line: number;
}

export interface Spec {
  area: string;
  prefix: string | null;
  requirements: Requirement[];
  path: string;
}

/** Lines of `text` with CRLF and a BOM handled. */
export function splitLines(text: string): string[] {
  return text.replace(/^﻿+/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/** The file's lines with CRLF and a BOM handled; null when it cannot be read. */
export function readLines(file: string): string[] | null {
  try {
    return splitLines(fs.readFileSync(file).toString('utf8'));
  } catch {
    return null;
  }
}

/** `key: value` lines from line 2 to the first blank line, and the lines that are not. */
export function readHeader(lines: string[]): [Record<string, string>, Array<[number, string]>] {
  const header: Record<string, string> = {};
  const bad: Array<[number, string]> = [];
  for (let n = 2; n <= lines.length; n++) {
    const raw = lines[n - 1];
    if (!raw.trim()) break;
    const m = HEADER_LINE.exec(raw);
    if (m) header[m[1]] = m[2];
    else bad.push([n, `header line is not 'key: value': ${raw.trim()}`]);
  }
  return [header, bad];
}

/** `text` stands in for the file's content, e.g. a file read from a branch with git show. */
export function parseSpec(file: string, text?: string): Spec {
  const lines = (text === undefined ? readLines(file) : splitLines(text)) ?? [];
  const prefix = readHeader(lines)[0].prefix || null;
  const reqs: Requirement[] = [];
  lines.forEach((raw, i) => {
    const m = HEADING.exec(raw);
    if (!m) return;
    const rest = m[3] ?? '';
    const removed = rest === '(removed)';
    let title = removed ? '' : rest;
    let planned = false;
    let home: string | null = null;
    const pm = removed ? null : PLANNED.exec(rest);
    if (pm) {
      title = pm[1];
      planned = true;
      home = pm[2] ?? null;
    }
    reqs.push({ id: `${m[1]}-${m[2]}`, prefix: m[1], number: parseInt(m[2], 10), title, planned, home,
      removed, path: file, line: i + 1 });
  });
  return { area: path.basename(file, path.extname(file)), prefix, requirements: reqs, path: file };
}

/** Every `*.md` in the folder, sorted, except names starting with `_`. */
export function specFiles(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort().map((n) => path.join(dir, n))
    .filter((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
}

export function loadSpecs(dir: string): Spec[] {
  return specFiles(dir).filter((p) => !path.basename(p).startsWith('_')).map((p) => parseSpec(p));
}

/** Highest number for the prefix, tombstones included, plus one. */
export function nextId(specs: Spec[], prefix: string): string {
  const used = specs.flatMap((s) => s.requirements.filter((r) => r.prefix === prefix).map((r) => r.number));
  return `${prefix}-${String(Math.max(0, ...used) + 1).padStart(3, '0')}`;
}
