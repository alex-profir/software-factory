/** The story of `list-units`: it builds its three tasks straight through, its first review round raises Q1 and
 * parks it, and once Q1 is answered it builds the fourth task in the picked option's variant, passes a second
 * round and finishes. */
import fs from 'node:fs';
import path from 'node:path';
import type { Block, Step } from '../steps.ts';
import {
  type Ctx, canned, cannedOptions, decide, decisionLine, finish, hasCanned, idle, insertBefore, main, read,
  reviewText, sub, tool, variant,
} from './common.ts';

const LU = 'list-units';
const LU_WORK = `work/${LU}`;
const LU_TASK_4 = '- [ ] 4. BLOCKED → Q1: Print the units in the agreed order, and say which in CONV-010 and a test '
  + '(CONV-010)';
const LU_OPTIONS = cannedOptions(LU, 'question.md', 'Q1');
const LU_FIRST_END = canned(LU, '1/units-end.js');

/** The branch and the files it starts with, from the repo root `root` on the base branch. */
export function listUnitsOpening(root: string, today: string): { branch: string; files: Record<string, string> } {
  return { branch: 'feat/list-units', files: {
    [`${LU_WORK}/plan.md`]: canned(LU, 'plan.md').replace('{today}', today),
    'specs/convert.md': insertBefore(read(root, 'specs/convert.md'), '## Imperial lengths', canned(LU, 'spec.md') + '\n'),
  } };
}

export function listUnits(ctx: Ctx): Step {
  const q1 = ctx.questions.find((q) => q.id === 'Q1');
  const answered = q1 !== undefined && q1.status === 'answered';
  if (ctx.mode === 'apply') return answered ? applyQ1(ctx) : idle(ctx);
  const open = ctx.tasks.filter((t) => !ctx.ticked.includes(t));
  if (['approved', 'building', 'parked'].includes(ctx.status)) {
    const next = open.find((t) => t !== 4 || answered); // task 4 waits on Q1
    if (next === undefined) return idle(ctx);
    if (next === 4) return buildFour(ctx, open.length === 1);
    const step = buildOne(ctx, next, open.length === 1);
    // usage-limit: the first build session is cut by the limit once task 1 is ticked; the retry carries on
    if (next === 1 && ctx.scenes.has('usage-limit') && !ctx.limited) {
      return { ...step, error: 'rate_limit', text: 'usage limit reached',
        resetsAt: Date.now() / 1000 + (ctx.speed > 0 ? 60 / ctx.speed : 0) };
    }
    return step;
  }
  if (ctx.status === 'review') return ctx.tasks.includes(4) ? reviewTwo(ctx) : reviewOne(ctx);
  if (ctx.status === 'ready') return finish(ctx, 'List the units', (url) => canned(LU, 'report.md').replace('{pr}', url));
  return idle(ctx);
}

/** Build task `n` of the first three from the canned code. The last open task moves the work to review and drops
 * the `· planned → list-units` marks, as asf:pickup does once every task is ticked. */
function buildOne(ctx: Ctx, n: number, last: boolean): Step {
  const { cwd } = ctx;
  const commit: Record<string, string> = {};
  let tools: Block[];
  let message: string;
  if (n === 1) {
    commit['src/units.js'] = read(cwd, 'src/units.js') + LU_FIRST_END;
    commit['src/cli.js'] = canned(LU, '1/cli.js');
    message = `${LU}: list the known units with convert --list`;
    tools = [tool(cwd, 'Read', `${LU_WORK}/plan.md`), tool(cwd, 'Bash', 'asf ref CONV-010'),
      tool(cwd, 'Read', 'src/units.js'), tool(cwd, 'Read', 'src/cli.js'), tool(cwd, 'Edit', 'src/units.js'),
      tool(cwd, 'Edit', 'src/cli.js'), tool(cwd, 'Bash', 'node src/cli.js --list'),
      { text: 'Task 1 done: `convert --list` prints the units from the length table.' }];
  } else if (n === 2) {
    commit['src/cli.js'] = canned(LU, '2/cli.js');
    message = `${LU}: name --list in the usage error`;
    tools = [tool(cwd, 'Bash', 'asf ref CONV-011'), tool(cwd, 'Read', 'src/cli.js'), tool(cwd, 'Edit', 'src/cli.js'),
      tool(cwd, 'Bash', 'node src/cli.js 5 km'), { text: 'Task 2 done: the usage error names `convert --list`.' }];
  } else {
    commit['test/cli.test.js'] = read(cwd, 'test/cli.test.js') + canned(LU, '3/cli-tests.js');
    message = `${LU}: test the list and the usage error`;
    tools = [tool(cwd, 'Read', 'test/cli.test.js'), tool(cwd, 'Edit', 'test/cli.test.js'),
      tool(cwd, 'Bash', 'node --test test/cli.test.js'),
      { text: 'Task 3 done: tests for `--list` and the usage error pass.' }];
  }
  if (last) {
    commit['specs/convert.md'] = read(cwd, 'specs/convert.md').replaceAll(` · planned → ${LU}`, '');
    message += '; mark CONV-010, CONV-011 built';
    tools.push(tool(cwd, 'Edit', 'specs/convert.md'), { text: 'Every task is ticked: moving to review.' });
  }
  return { tick: [n], status: last ? 'review' : 'building', commit, message, tools, tokens: 90_000 + 40_000 * n };
}

/** The first review round: two reviewers, one finding kept that needs the owner's choice. It becomes Q1, which
 * blocks a new task 4, and the work parks. */
function reviewOne(ctx: Ctx): Step {
  const { cwd } = ctx;
  const questions = read(cwd, `${LU_WORK}/questions.md`);
  return {
    status: 'parked',
    commit: { [`${LU_WORK}/review-1.md`]: reviewText(LU, 'review-1.md', cwd),
      [`${LU_WORK}/questions.md`]: (questions ? questions.replace(/\n*$/, '\n\n') : '') + canned(LU, 'question.md') },
    run: (dir) => {
      const plan = path.join(dir, LU_WORK, 'plan.md');
      const text = fs.readFileSync(plan, 'utf8');
      fs.writeFileSync(plan, text.replace(/^(- \[[ x]\] 3\. .*)$/m, `$1\n${LU_TASK_4}`));
    },
    message: `${LU}: review round 1; park on Q1`,
    blocks: [ // the reviewers start, their work shows, then the result
      ...main(tool(cwd, 'Bash', `asf route ${LU}`), tool(cwd, 'Agent', `fresh-eyes review of ${LU}`),
        tool(cwd, 'Agent', `adversarial review of ${LU}`)),
      ...sub(tool(cwd, 'Read', 'src/cli.js'), tool(cwd, 'Read', 'test/cli.test.js'), tool(cwd, 'Grep', '--list')),
      ...main({ text: 'One finding kept: the order of the list is not specified, and picking one is a product choice.' },
        tool(cwd, 'Write', `${LU_WORK}/review-1.md`), tool(cwd, 'Edit', `${LU_WORK}/questions.md`),
        tool(cwd, 'Edit', `${LU_WORK}/plan.md`), tool(cwd, 'Bash', 'asf check'),
        { text: 'Parked on Q1: in what order should `convert --list` print the units?' })],
    tokens: 210_000,
  };
}

/** Q1's answer as *Writing an answer* in asf:answer writes it: CONV-010 with the order the picked option gives,
 * and the plan's `## Decisions` line; both null when an apply session wrote them already. `option` is the index
 * of the option it is built as. */
function answerQ1(ctx: Ctx): { spec: string | null; decision: string | null; option: number } {
  const q1 = ctx.questions.find((q) => q.id === 'Q1') as Ctx['questions'][number];
  const option = variant(q1, LU_OPTIONS);
  if (/^- Q1: /m.test(read(ctx.cwd, `${LU_WORK}/plan.md`))) return { spec: null, decision: null, option };
  const decision = decisionLine('Q1', q1.answer, LU_OPTIONS, option, canned(LU, `4/option-${option + 1}/decision.md`));
  const spec = insertBefore(read(ctx.cwd, 'specs/convert.md'), '\n### CONV-011',
    canned(LU, `4/option-${option + 1}/spec.md`).trimEnd() + '\n');
  return { spec, decision, option };
}

/** Apply it now on the parked work: the answer goes into the spec and the plan; no code. */
function applyQ1(ctx: Ctx): Step {
  const { cwd } = ctx;
  const { spec, decision } = answerQ1(ctx);
  return { commit: spec === null ? {} : { 'specs/convert.md': spec },
    run: decide(`${LU_WORK}/plan.md`, decision === null ? [] : [decision]),
    message: `${LU}: apply the answer to Q1`, tokens: 60_000,
    tools: [tool(cwd, 'Read', `${LU_WORK}/questions.md`), tool(cwd, 'Edit', 'specs/convert.md'),
      tool(cwd, 'Edit', `${LU_WORK}/plan.md`), { text: 'Q1 applied to CONV-010 and the plan; nothing built.' }] };
}

/** Task 4, built in the variant of the option Q1 picked, after writing the answer down if no apply session did. */
function buildFour(ctx: Ctx, last: boolean): Step {
  const { cwd } = ctx;
  const { spec, decision, option } = answerQ1(ctx);
  const dir = `4/option-${option + 1}`;
  const commit: Record<string, string> = spec === null ? {} : { 'specs/convert.md': spec };
  commit['test/cli.test.js'] = read(cwd, 'test/cli.test.js') + canned(LU, `${dir}/cli-tests.js`);
  const tools: Block[] = [tool(cwd, 'Read', `${LU_WORK}/questions.md`), tool(cwd, 'Edit', 'specs/convert.md'),
    tool(cwd, 'Edit', `${LU_WORK}/plan.md`)];
  if (hasCanned(LU, `${dir}/units-end.js`)) {
    commit['src/units.js'] = read(cwd, 'src/units.js').replace(LU_FIRST_END, canned(LU, `${dir}/units-end.js`));
    tools.push(tool(cwd, 'Edit', 'src/units.js'));
  }
  tools.push(tool(cwd, 'Edit', 'test/cli.test.js'), tool(cwd, 'Bash', 'node --test test/cli.test.js'),
    { text: `Task 4 done: the list's order follows Q1 (option ${option + 1}).` });
  return { tick: [4], status: last ? 'review' : 'building', commit,
    run: decide(`${LU_WORK}/plan.md`, decision === null ? [] : [decision]),
    message: `${LU}: print the units in the order Q1 settled`, tools, tokens: 180_000 };
}

/** The second review round: clean, so the review is finished. */
function reviewTwo(ctx: Ctx): Step {
  const { cwd } = ctx;
  return {
    status: 'ready', commit: { [`${LU_WORK}/review-2.md`]: reviewText(LU, 'review-2.md', cwd) },
    message: `${LU}: finish the review`,
    blocks: [
      ...main(tool(cwd, 'Bash', `asf route ${LU}`), tool(cwd, 'Agent', `fresh-eyes review of ${LU}`),
        tool(cwd, 'Agent', `adversarial review of ${LU}`)),
      ...sub(tool(cwd, 'Read', 'src/units.js'), tool(cwd, 'Read', 'test/cli.test.js'),
        tool(cwd, 'Read', 'specs/convert.md')),
      ...main(tool(cwd, 'Write', `${LU_WORK}/review-2.md`),
        { text: 'Review round 2: no blocking findings. Ready for the final gates.' })],
    tokens: 160_000,
  };
}
