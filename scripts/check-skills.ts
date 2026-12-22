/** Check every skills/*\/SKILL.md against the skill limits, that the tool's former name is gone (`formerName`),
 * and that the version is the same everywhere it is written (`versions`). Prints one line per failure; exit 1 if any.
 *
 * name equals the folder and is at most 64 characters; description is 1 to 1024 characters;
 * the body after the frontmatter is under 500 lines; no line is a printed option such as "2. something else: say what"
 * (a question to the owner goes through the picker, which always has "Other"). */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../src/version.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = path.join(ROOT, 'skills');

export function problems(file: string): string[] {
  const lines = fs.readFileSync(file, 'utf8').split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  const ends = lines.flatMap((l, i) => (l.trim() === '---' ? [i] : []));
  if (ends.length < 2 || ends[0] !== 0) return ['no --- frontmatter'];
  const fields: Record<string, string> = {};
  const out: string[] = [];
  for (const line of lines.slice(1, ends[1])) {
    const at = line.indexOf(':');
    if (at < 0 || /^\s/.test(line)) continue;
    const key = line.slice(0, at).trim();
    let value = line.slice(at + 1).trim();
    if (value.length >= 2 && value[0] === value[value.length - 1] && `"'`.includes(value[0])) {
      value = value.slice(1, -1);
    } else if (value.includes(': ') || value.includes(' #') || (value && '!&*>|%@`"\'[]{},#?-'.includes(value[0]))) {
      out.push(`${key} is not valid YAML as a plain value (a ': ', ' #' or leading indicator character); quote it or reword it`);
    }
    fields[key] = value;
  }
  const name = fields.name ?? '';
  const description = fields.description ?? '';
  const body = lines.length - ends[1] - 1;
  const folder = path.basename(path.dirname(file));
  if (name !== folder) out.push(`name '${name}' does not equal the folder '${folder}'`);
  if (name.length > 64) out.push(`name is ${name.length} characters; the limit is 64`);
  if (description.length < 1 || description.length > 1024) out.push(`description is ${description.length} characters; it must be 1 to 1024`);
  if (body >= 500) out.push(`body is ${body} lines; it must be under 500`);
  const typed = lines.findIndex((l) => /^\s+\d+\. .*: say what/.test(l));
  if (typed >= 0) out.push(`line ${typed + 1} prints an option for the owner to type an answer to; ask through the picker (rules.md, Asking)`);
  return out;
}

/** Where the tool's former name may stand: the dated records, a link to one of them, the line about it in docs/development.md. */
const RECORDS = /^(docs\/(superpowers|evals)\/|pnpm-lock\.yaml$)/; // the lockfile names other people's packages
const FORMER_ALLOWED = [/\b(docs\/)?(superpowers|evals)\/[\w./-]+/g, /built under the working name Bench/g];

/** `file:line` of every other use of the former name in a tracked file, or in its path. */
function formerName(): string[] {
  const files = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\0');
  return files.filter((f) => f && !RECORDS.test(f) && f !== 'scripts/check-skills.ts' && fs.existsSync(path.join(ROOT, f)))
    .flatMap((f) => {
      const text = fs.readFileSync(path.join(ROOT, f), 'latin1');
      const left = (line: string) => /bench/i.test(FORMER_ALLOWED.reduce((l, re) => l.replace(re, ''), line));
      return [...(/bench/i.test(f) ? [f] : []), ...(text.includes('\0') ? [] : text.split('\n')
        .flatMap((line, i) => (left(line) ? [`${f}:${i + 1}`] : [])))];
    });
}

/** The files whose version differs from src/version.ts; a release changes all three, then rebuilds the bundle. */
function versions(): string[] {
  return ['package.json', '.claude-plugin/plugin.json'].flatMap((f) => {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')) as { version?: string };
    return version === VERSION ? [] : [`${f}: version ${version} is not the ${VERSION} of src/version.ts`];
  });
}

let failed = false;
for (const message of versions()) {
  process.stdout.write(`${message}\n`);
  failed = true;
}
for (const at of formerName()) {
  process.stdout.write(`${at}: uses the tool's former name\n`);
  failed = true;
}
for (const dir of fs.readdirSync(SKILLS).sort()) {
  const file = path.join(SKILLS, dir, 'SKILL.md');
  if (!fs.existsSync(file)) continue;
  for (const message of problems(file)) {
    process.stdout.write(`${path.relative(ROOT, file)}: ${message}\n`);
    failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
