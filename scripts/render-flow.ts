/** `pnpm render-flow`: draws every diagram in docs/flow.html (each `<svg id="…">`) as docs/images/<id>-light.png and
 * <id>-dark.png, for the README and docs/flow.md. GitHub shows an HTML file as source, so run this after every change to
 * a diagram and commit the images. Needs Google Chrome or Chromium; `CHROME` names the program when it is not in a usual
 * place. */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const PLACES = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'];

function fail(message: string): never {
  process.stderr.write(`render-flow: ${message}\n`);
  process.exit(1);
}

const chrome = PLACES.find((p) => p && fs.existsSync(p)) ?? fail('no Chrome found; set CHROME to its path');
const html = fs.readFileSync(path.join(DOCS, 'flow.html'), 'utf8');
const head = /<link rel="preconnect"[\s\S]*?<\/style>/.exec(html)?.[0];
const diagrams = [...html.matchAll(/<svg id="([\w-]+)" viewBox="0 0 (\d+) (\d+)"[\s\S]*?<\/svg>/g)];
if (!head || !diagrams.length) fail('docs/flow.html has no styles or no diagram where this script looks for them');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-flow-'));

async function draw([svg, id, width, height]: RegExpMatchArray, theme: string): Promise<void> {
  const page = path.join(dir, `${id}-${theme}.html`);
  const drawn = path.join(dir, `${id}-${theme}.png`);
  fs.writeFileSync(page, `<!DOCTYPE html><html data-theme="${theme}"><meta charset="utf-8">${head}
<style>body{background:var(--card)}svg{display:block;width:${width}px;height:${height}px;color:var(--ink)}</style>${svg}</html>`);
  await promisify(execFile)(chrome, ['--headless', '--hide-scrollbars', '--force-device-scale-factor=2',
    `--user-data-dir=${dir}/${id}-${theme}`, `--window-size=${width},${height}`, '--virtual-time-budget=8000',
    `--screenshot=${drawn}`, pathToFileURL(page).href], { timeout: 60_000 });
  if (!fs.existsSync(drawn)) throw new Error(`Chrome drew nothing for ${id}, ${theme}`);
  fs.copyFileSync(drawn, path.join(DOCS, 'images', `${id}-${theme}.png`));
  process.stdout.write(`docs/images/${id}-${theme}.png\n`);
}

try {
  for (const theme of ['light', 'dark']) await Promise.all(diagrams.map((d) => draw(d, theme)));
} catch (e) {
  process.stderr.write(`render-flow: ${(e as Error).message}\n`);
  process.exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
