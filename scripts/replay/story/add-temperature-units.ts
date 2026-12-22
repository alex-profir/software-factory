/** The story of `add-temperature-units`: a draft with two questions and an assumption. The answers, applied on the
 * draft or by the first build session, steer the canned code, tests and spec (a variant per option). Once approved
 * it builds tasks 1-2 in a session cut at the context ceiling, then tasks 3-4 with a bug the final gates catch; a
 * session fixes it and passes review, and the finish opens the PR. Overturning the assumption, at any point, adds
 * task 5, and the work goes through review, gates and finish again, on the same PR. */
import fs from 'node:fs';
import path from 'node:path';
import type { Block, Step } from '../steps.ts';
import {
  type Ctx, canned, cannedOptions, decide, decisionLine, finish, git, idle, insertBefore, main, read, replaceOnce,
  reviewText, sub, tool, variant,
} from './common.ts';

const KEY = 'add-temperature-units';
const WORK = `work/${KEY}`;
const PLAN = `${WORK}/plan.md`;
const SPEC = 'specs/convert.md';
const CODE = 'src/temperature.js';
const TESTS = 'test/temperature.test.js';
const PLANNED = ` · planned → ${KEY}`;
/** Where each question's spec variant goes: before the heading of the requirement after the one it settles. */
const SPEC_AT = { Q1: '\n### CONV-009', Q2: '\n### CONV-008' } as const;
const OPTIONS = { Q1: cannedOptions(KEY, 'questions.md', 'Q1'), Q2: cannedOptions(KEY, 'questions.md', 'Q2') };
const BUG = canned(KEY, '3/bug.js');
/** The line option 2 of Q1 (convert a temperature below absolute zero as given) puts in src/temperature.js. */
export const TEMP_Q1_OPTION_2_MARKER = canned(KEY, 'q1/option-2/code.js').trim();

/** The branch and the files it starts with, from the repo root `root` on the base branch: the draft plan, its
 * questions, and the temperatures section at the end of the spec (so it merges beside list-units' section). */
export function temperatureOpening(root: string): { branch: string; files: Record<string, string> } {
  return { branch: `feat/${KEY}`, files: {
    [PLAN]: canned(KEY, 'plan.md'),
    [`${WORK}/questions.md`]: canned(KEY, 'questions.md'),
    [SPEC]: read(root, SPEC).replace(/\n*$/, '\n') + canned(KEY, 'spec.md'),
  } };
}

export function temperatureUnits(ctx: Ctx): Step {
  if (ctx.mode === 'apply') return applyAnswers(ctx);
  const open = ctx.tasks.filter((t) => !ctx.ticked.includes(t));
  if (['approved', 'building', 'parked'].includes(ctx.status)) {
    if (open.includes(1) || open.includes(2)) return buildFirst(ctx);
    if (open.includes(3) || open.includes(4)) return buildSecond(ctx);
    if (overturnWaiting(ctx)) return buildOverturn(ctx);
    return idle(ctx);
  }
  if (ctx.status === 'review') return review(ctx);
  if (ctx.status === 'ready') return finish(ctx, 'Add temperature units', (url) => report(ctx, url));
  return idle(ctx); // a draft builds nothing
}

/** Q3 was overturned and the plan has no task for it yet. */
function overturnWaiting(ctx: Ctx): boolean {
  return ctx.questions.some((q) => q.id === 'Q3' && q.status === 'overturned') && !ctx.tasks.includes(5);
}

/** The option each of Q1 and Q2 is built as (index); a question not answered yet is built as its recommended one. */
function picked(ctx: Ctx): { Q1: number; Q2: number } {
  const of = (id: 'Q1' | 'Q2') => variant(ctx.questions.find((q) => q.id === id) ?? { answer: '' }, OPTIONS[id]);
  return { Q1: of('Q1'), Q2: of('Q2') };
}

/** The answered questions whose answer is not written yet (no `- Q<n>: ` line in `## Decisions`), written as
 * *Writing an answer* does: each one's spec variant into the spec, and its decision line. */
function answers(ctx: Ctx): { ids: string[]; spec: string; decisions: string[] } {
  const plan = read(ctx.cwd, PLAN);
  let spec = read(ctx.cwd, SPEC);
  const ids: string[] = [];
  const decisions: string[] = [];
  for (const id of ['Q1', 'Q2'] as const) {
    const q = ctx.questions.find((x) => x.id === id);
    if (q === undefined || q.status !== 'answered' || new RegExp(`^- ${id}: `, 'm').test(plan)) continue;
    const option = variant(q, OPTIONS[id]);
    const dir = `${id.toLowerCase()}/option-${option + 1}`;
    spec = insertBefore(spec, SPEC_AT[id], canned(KEY, `${dir}/spec.md`).trimEnd() + '\n');
    decisions.push(decisionLine(id, q.answer, OPTIONS[id], option, canned(KEY, `${dir}/decision.md`)));
    ids.push(id);
  }
  return { ids, spec, decisions };
}

/** Apply it now: the answers not written yet go into the spec and the plan; no code. On a draft too. */
function applyAnswers(ctx: Ctx): Step {
  const { cwd } = ctx;
  const a = answers(ctx);
  if (!a.ids.length) return idle(ctx);
  return { commit: { [SPEC]: a.spec }, run: decide(PLAN, a.decisions),
    message: `${KEY}: apply the answers to ${a.ids.join(', ')}`, tokens: 60_000,
    tools: [tool(cwd, 'Read', `${WORK}/questions.md`), tool(cwd, 'Bash', 'asf ref CONV-007'),
      tool(cwd, 'Edit', SPEC), tool(cwd, 'Edit', PLAN), tool(cwd, 'Bash', 'asf check'),
      { text: `${a.ids.join(' and ')} applied to the spec and the plan; nothing built.` }] };
}

/** `code:` of the spec with `file` added. */
function addCode(spec: string, file: string): string {
  return spec.replace(/^code: (.*)$/m, (_, list: string) => `code: ${list}, ${file}`);
}

/** Tasks 1 and 2, after writing down the answers no apply session did. It writes the hand-off as the context
 * budget asks, and its usage reaches the ceiling, so the runner cuts it. */
function buildFirst(ctx: Ctx): Step {
  const { cwd } = ctx;
  const a = answers(ctx);
  const units = read(cwd, 'src/units.js');
  const start = units.indexOf('/** `value` given in');
  const end = units.indexOf('\n}\n', units.indexOf('export function convert(')) + 3;
  if (start < 0 || end < 3) throw new Error('replay: convert() is not in src/units.js');
  const routed = `import { TEMPERATURES, convertTemperature } from './temperature.js';\n\n`
    + units.slice(0, start) + canned(KEY, '2/convert.js') + units.slice(end);
  const tools: Block[] = [tool(cwd, 'Read', PLAN), tool(cwd, 'Read', `${WORK}/questions.md`)];
  if (a.ids.length) tools.push(tool(cwd, 'Edit', SPEC), tool(cwd, 'Edit', PLAN));
  tools.push(tool(cwd, 'Bash', 'asf ref CONV-007'), tool(cwd, 'Read', 'src/units.js'), tool(cwd, 'Write', CODE),
    tool(cwd, 'Bash', 'node -e "import(\'./src/temperature.js\').then((t) => console.log(t.convertTemperature(20, \'c\', \'f\')))"'),
    { text: 'Task 1 done: c, f and k convert through Kelvin.' },
    tool(cwd, 'Bash', 'asf ref CONV-009'), tool(cwd, 'Edit', 'src/units.js'), tool(cwd, 'Edit', SPEC),
    tool(cwd, 'Bash', 'node src/cli.js 20 c f'), tool(cwd, 'Bash', 'node src/cli.js 20 c m'),
    { text: 'Task 2 done: `convert` sends temperatures to the new module and refuses a temperature with a length.' },
    { text: 'The context budget is reached: writing the hand-off and stopping.' }, tool(cwd, 'Write', `${WORK}/handoff.md`));
  return { tick: [1, 2], status: 'building', run: decide(PLAN, a.decisions),
    commit: { [CODE]: canned(KEY, '1/temperature.js'), 'src/units.js': routed, [SPEC]: addCode(a.spec, CODE),
      [`${WORK}/handoff.md`]: canned(KEY, 'handoff.md') },
    message: `${KEY}: convert between c, f and k, and send temperatures through convert`, tools,
    tokens: ctx.ceilingTokens };
}

/** Tasks 3 and 4 in the variants the answers picked. The code carries a canned bug (fromKelvin multiplies by the
 * scale), which the new tests catch at the runner's final gates. With every task ticked it moves to review and
 * drops the `· planned` marks, unless an overturned Q3 still needs its task. */
function buildSecond(ctx: Ctx): Step {
  const { cwd } = ctx;
  const a = answers(ctx);
  const p = picked(ctx);
  const q1 = `q1/option-${p.Q1 + 1}`;
  const q2 = `q2/option-${p.Q2 + 1}`;
  const code = replaceOnce(replaceOnce(canned(KEY, '3/temperature.js'), '{Q1}', canned(KEY, `${q1}/code.js`)),
    '{Q2}\n', canned(KEY, `${q2}/code.js`));
  const tests = canned(KEY, '4/temperature.test.js') + canned(KEY, `${q1}/test.js`) + canned(KEY, `${q2}/test.js`);
  const last = !overturnWaiting(ctx);
  let spec = addCode(a.spec, TESTS);
  if (last) spec = spec.replaceAll(PLANNED, '');
  const tools: Block[] = [tool(cwd, 'Read', `${WORK}/handoff.md`), tool(cwd, 'Bash', 'git status --porcelain'),
    tool(cwd, 'Read', PLAN), tool(cwd, 'Read', CODE), tool(cwd, 'Bash', 'asf ref CONV-008'), tool(cwd, 'Edit', CODE),
    { text: `Task 3 done: below absolute zero follows Q1 (option ${p.Q1 + 1}).` }, tool(cwd, 'Edit', CODE),
    tool(cwd, 'Write', TESTS), tool(cwd, 'Edit', SPEC),
    { text: `Task 4 done: rounding follows Q2 (option ${p.Q2 + 1}), and the temperatures have their tests.` }];
  if (last) tools.push({ text: 'Every task is ticked: moving to review; the runner runs the final gates.' });
  return { tick: [3, 4], status: last ? 'review' : 'building', run: decide(PLAN, a.decisions),
    commit: { [CODE]: code, [TESTS]: tests, [SPEC]: spec },
    message: `${KEY}: below absolute zero and rounding as Q1 and Q2 settled, and the tests${last ? '; mark CONV-007, CONV-008, CONV-009 built' : ''}`,
    tools, tokens: 240_000 };
}

/** The task an overturned Q3 calls for (C, F and K in capitals as well), added as task 5 and built at once. CONV-007
 * is corrected; its `· planned` mark goes again as the work moves back to review. */
function buildOverturn(ctx: Ctx): Step {
  const { cwd } = ctx;
  const code = read(cwd, CODE);
  const table = code.indexOf('\n};\n') + 4;
  if (table < 4) throw new Error(`replay: the table is not in ${CODE}`);
  const spec = insertBefore(
    replaceOnce(read(cwd, SPEC), ', written in lowercase,', ', in lowercase or in capitals (C, F, K),'),
    '\n\n### CONV-008', '\n' + canned(KEY, 'overturn/spec.md').trimEnd()).replaceAll(PLANNED, '');
  return {
    status: 'review',
    run: (wt) => {
      const file = path.join(wt, PLAN);
      const plan = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, plan.replace(/^(- \[[ xX]\] 4\. .*)$/m, `$1\n- [x] 5. ${canned(KEY, 'overturn/task.md').trim()}`));
    },
    commit: { [CODE]: code.slice(0, table) + canned(KEY, 'overturn/code.js') + code.slice(table),
      [TESTS]: read(cwd, TESTS) + canned(KEY, 'overturn/test.js'), [SPEC]: spec },
    message: `${KEY}: accept C, F and K in capitals as well, as Q3's answer asks`,
    tools: [tool(cwd, 'Read', `${WORK}/questions.md`), { text: 'Q3 was overturned: the units should take capitals too. Adding task 5.' },
      tool(cwd, 'Edit', PLAN), tool(cwd, 'Edit', SPEC), tool(cwd, 'Edit', CODE), tool(cwd, 'Edit', TESTS),
      tool(cwd, 'Bash', 'node --test test/temperature.test.js'),
      { text: 'Task 5 done: C, F and K work as c, f and k do. Back to review.' }],
    tokens: 150_000,
  };
}

/** A review round. After a failed final gate it fixes the bug first, in a commit of its own, as asf:pickup says a
 * failed gate comes first. The round finds nothing blocking, so the review is finished: `ready`. This step
 * commits by itself in `run`, the review file naming the HEAD the reviewers saw. */
function review(ctx: Ctx): Step {
  const { cwd } = ctx;
  const fix = ctx.gateFailed && read(cwd, CODE).includes(BUG);
  const round = fs.readdirSync(path.join(cwd, WORK)).filter((f) => /^review-\d+\.md$/.test(f)).length + 1;
  const file = `${WORK}/review-${round}.md`;
  const tools: Block[] = [];
  if (fix) {
    tools.push(tool(cwd, 'Read', `${WORK}/gates.log`),
      { text: 'The gates fail on `convert 20 c f`: fromKelvin multiplies by the scale where it should divide.' },
      tool(cwd, 'Edit', CODE), tool(cwd, 'Bash', 'node --test'), { text: 'Fixed; every test passes.' });
  }
  tools.push(tool(cwd, 'Bash', `asf route ${KEY}`), tool(cwd, 'Agent', `fresh-eyes review of ${KEY}`),
    tool(cwd, 'Agent', `adversarial review of ${KEY}`));
  return {
    status: 'ready',
    run: (wt) => {
      if (fix) {
        fs.writeFileSync(path.join(wt, CODE), replaceOnce(read(wt, CODE), BUG, canned(KEY, '3/fix.js')));
        git(wt, 'commit', '-q', '-m', `${KEY}: divide by the scale on the way back from Kelvin`, '--', CODE);
      }
      const text = reviewText(KEY, `review-${Math.min(round, 2)}.md`, wt).replace(/review round \d+/, `review round ${round}`);
      fs.writeFileSync(path.join(wt, file), text);
      git(wt, 'add', '--', file, PLAN);
      git(wt, 'commit', '-q', '-m', `${KEY}: finish the review`, '--', file, PLAN);
    },
    blocks: [ // the reviewers start, their work shows, then the result
      ...main(...tools),
      ...sub(tool(cwd, 'Read', CODE), tool(cwd, 'Read', 'src/units.js'), tool(cwd, 'Read', TESTS), tool(cwd, 'Read', SPEC)),
      ...main(tool(cwd, 'Write', file), { text: `Review round ${round}: no blocking findings. Ready for the final gates.` })],
    tokens: 200_000,
  };
}

/** The report: Q3's line says whether the owner left it open (` · unconfirmed (Q3)`, which the runner removes on
 * a confirm), kept it, or overturned it. */
function report(ctx: Ctx, url: string): string {
  const q3 = ctx.questions.find((q) => q.id === 'Q3');
  const assumed = q3?.status === 'overturned' ? canned(KEY, 'overturn/assumed.md').trimEnd()
    : canned(KEY, 'assumed.md').trimEnd() + (q3?.status === 'open' ? ' · unconfirmed (Q3)' : '');
  return canned(KEY, 'report.md').replace('{pr}', url).replace('{assumed}', assumed);
}
