/** `pnpm eval`: runs the factory on the fixture and compares runs. Dev only: nothing under src/ imports this.
 *
 *   pnpm eval probe [--candidate <path>] [--model <id>]
 *   pnpm eval run <stage> [--key <key>|all] [--runs <n>] [--candidate <path>] [--label <name>] [--model <id>] [--wait]
 *     [--timeout-min <n>] [--base <ref>]
 *   pnpm eval compare <best-dir>... <candidate-variant-dir> */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { COMPARE_USAGE, compareCommand } from './decide.ts';
import { probe } from './probe.ts';
import { RUN_USAGE, runCommand } from './run.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROBE_USAGE = 'pnpm eval probe [--candidate <path>] [--model <id>]';
const USAGE = `usage: ${PROBE_USAGE}\n       ${RUN_USAGE}\n       ${COMPARE_USAGE}`;

function fail(message: string): never {
  process.stderr.write(`pnpm eval: ${message}\n`);
  process.exit(2);
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'probe') {
  let v: { candidate?: string; model?: string };
  try {
    v = parseArgs({ args: rest, options: { candidate: { type: 'string' }, model: { type: 'string' } }, strict: true,
      allowPositionals: false }).values;
  } catch (e) {
    fail(`${(e as Error).message}\nusage: ${PROBE_USAGE}`);
  }
  const result = await probe(path.resolve(v.candidate ?? ROOT), v.model);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.ok ? 0 : 1);
} else if (command === 'run') {
  process.exit(await runCommand(rest));
} else if (command === 'compare') {
  process.exit(compareCommand(rest));
} else {
  fail(command === undefined ? USAGE : `unknown command ${command}\n${USAGE}`);
}
