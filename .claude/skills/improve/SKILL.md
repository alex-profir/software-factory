---
name: improve
description: Use when the owner of the asf repo wants the factory itself measured or made cheaper, faster or more accurate ("improve asf", "run the asf evals", "try the new model on asf", "improve asf, focus on review"). Dev only, never shipped. Runs pnpm eval on the unit-converter fixture for a baseline, reads the run records for waste, then tries one change to asf at a time in a worktree on eval/<date>, keeps or reverts each by pnpm eval compare, and writes a report with the branch of kept changes.
---

# improve

Make the factory cheaper, faster or more accurate, one measured change at a time. `pnpm eval` does the exact work (runs trials, scores them, applies the keep-or-revert rule); this skill does the judgment (what to try, what the records say).

## Rules

- **Every trial spends the owner's Claude plan.** Trials are real Claude Code sessions on the plan login, in a clean environment (no user settings, plugins, connectors or hooks, only the candidate under test).
- **Run `pnpm eval` from this checkout** (the asf repo root), so the judge and the records (`.evals/`) are this checkout's. Candidates live in the worktree and are passed with `--candidate`.
- **Every `pnpm eval run` goes in the background**: the Bash tool with `run_in_background`, then wait for its completion notification. Never a foreground call with a timeout, no polling, no sleep: a killed `pnpm eval` leaves its detached runner and that runner's `claude` spending plan usage with nobody watching. One run at a time. To stop a run early, send it SIGINT (`pkill -INT -f '[s]cripts/eval/eval.ts run'`; the brackets keep the pattern from matching the shell that runs `pkill`): it stops the trial in progress, records it as partial and exits; wait for the notification as usual. Never stop the background task itself or use `kill -9`. `pnpm eval probe` and `pnpm eval compare` are short and run in the foreground.
- **Never change the judge**: `fixtures/`, `scripts/eval/`, `test/eval.test.ts`, `.claude/skills/improve/`. Never propose a change there; `compare` rejects a candidate that touches them anyway. Never edit anything under `.evals/` except the loop's report, and never edit files in this checkout: changes are made in the worktree only.
- **Keep or revert only by `pnpm eval compare`**, never by your own arithmetic on the numbers.
- **Ask through the picker** (AskUserQuestion): 2 to 4 options, each with its consequence, one marked recommended; the owner may answer in free text instead. Ask only at the points below; between them the loop runs on its own, since the owner may be away.
- Never push, open a PR or merge unless the owner asks. Never remove the worktree or the branch.
- The owner may name a focus: a stage (`build`, `review`), a model, a reviewer, a skill. Keep to it.

## 0. Probe

Run `pnpm eval probe` (with `--model <id>` when the owner named a model). It prints JSON and exits 1 when not `ok`. Not ok: show its `error`, and stop. Ok: say in one line which plugin and model it loaded and its `apiKeySource` (`none` is the plan login); if that is not `none`, ask before going on, since trials would not run on the plan.

## 1. Set up

1. The tracked tree must be clean (`git status --porcelain --untracked-files=no` prints nothing); otherwise ask the owner to commit or stash, and stop.
2. `S` is the start commit: `git rev-parse HEAD` on the current branch. Every `pnpm eval run` in this loop, baseline and candidates, gets `--base <S>`, so each variant's `meta.json` `changed` lists only the loop's own edits.
3. The worktree: `worktrees/<repo>/eval-<date>` next to this repo (here `../worktrees/software-factory/eval-<date>`), on branch `eval/<date>`, `<date>` today as `YYYY-MM-DD`. If `.evals/<date>-loop/report.md` exists, this is a second session of today's loop: take `S`, the worktree and the best-so-far table from it, and continue (for a new loop instead, use `<date>-2` for the branch, worktree and report). Otherwise create it from the current branch: `git worktree add -b eval/<date> <path> <S>`, then `pnpm install --frozen-lockfile` in it (`pnpm eval run` builds the candidate there).
4. Start `.evals/<date>-loop/report.md` now (see *Report*) with `S`, the branch, the worktree path and the focus, and keep it current after every step below. It is also the hand-off if this session has to end: a new session reads it and goes on.
5. Never give a variant the label `loop`.

## 2. Baseline

The stages are `build` and `review`, key `list-units` (the `pnpm eval run` defaults). With a focus on one stage, only that stage; a stage left out is measured later, in step 5.1, when a candidate first needs it. `e2e` and `--key all` only when the owner asks.

**Reuse** a variant `.evals/<folder>/` when its `meta.json` has `commit` equal to `S`, `dirty` false, `claudeVersion` equal to what `claude --version` prints, and `model` equal to the `--model` in use (`null` for the default), and its `<stage>/<key>/summary.md` shows at least 3 trials that are neither void nor partial. Its `fingerprint` (what the trial sessions loaded) is known only after a trial runs: check it against the first candidate's `meta.json` before trusting the comparison (step 5).

**Otherwise run** it, once per stage, in the background:

```
pnpm eval run <stage> --candidate <worktree> --base <S> --label baseline [--model <id>]
```

The worktree is at `S` now, so this measures the current factory. If `.evals/<date>-baseline` already holds another commit, `pnpm eval` refuses and says so: use `--label baseline-<short S>`. This label is only for runs at `S`, made here. Each run prints one line per trial: outcome, minutes, cost, score, record folder.

A baseline trial that is void, failed or parked means the setup, not the factory, is wrong: show the `void` reason from its `trial.json` and the tail of its `runs/<key>.log`, and stop.

Then tell the owner, per stage, what one trial took and cost: median minutes and the SDK cost estimate from the `minutes` and `cost` rows of `<stage>/<key>/summary.md`, and total tokens from each trial's `<stage>/<key>/<n>/summary.md` *Tokens by model* (its `all` row, which is there only when the trial used more than one model; otherwise its single model's row). A candidate needs 3 trials per stage it can affect, and up to 6 a side when the result is close. Ask:

```
Baseline done: review is 1.6 min and $0.74 a trial; a review candidate costs about 3 trials.
  1. Go on (recommended): read the waste and propose candidates
  2. Narrow the focus: say to what
  3. Stop here: keep the baseline for later
```

## 3. Read the waste

Read every baseline trial's `summary.md`: score (with false alarms for review), reviewers by round with model and effort, tokens by model, sessions with the plan's status at start and end, time by plan state, skills, sub-agents (description, model, tokens, minutes), tools, slowest calls, references read, and the *after stage end* columns. Look across trials for what stands out, then open the evidence only there:

- `messages/<n>.jsonl`: session `<n>`'s every SDK message as `{at, msg}`, sub-agents' included (`msg.parent_tool_use_id` set). These files are large: pull the lines around the step with `grep`, or have a sub-agent (Agent tool) read one and return only the finding.
- `runs/<key>.jsonl` (the runner's events: sessions, end reasons, usage), `runs/<key>.activity`, `runs/<key>.log`.
- `work/`: the plan, `review-<n>.md` and other files the run left. `trial.json` `notes`.

Write each finding with its evidence: the trial folder, the session, the step (time from the session's start, tool or sub-agent). Kinds to look for: a reviewer whose findings another reviewer also made, or that found nothing, a second review round that changed nothing, a reference read and never used, a task that needed several sessions, a cut at the context ceiling, a slow or repeated tool call, work after the stage ended, a missed planted problem (`missed` in `trial.json`), a false alarm (`falseAlarms` in `trial.json`: kept findings no planted problem is near, matched by file and line, so read each before calling it one) or a failed acceptance test.

## 4. Candidates

A short ranked list of single changes, each with the stage or stages it can affect, what it should improve, and the finding it answers. Kinds: an edit to a skill (`skills/*/SKILL.md`) or reference (`skills/guide/references/`, the reviewer briefs among them); a default in `src/config.ts` and `skills/guide/references/config-template.yaml` (model, effort, review rounds, context budget, reviewer routing); a reviewer dropped, added or rebriefed (`src/route.ts`, the briefs); a reviewer on another model (`MODELS` in `src/config.ts` may need the new one added); a guardrail in the runner (`src/runner.ts`). Settings change the factory's defaults, never the fixture's `asf.config.yaml` (that is the judge). A change to a shared skill such as `asf:pickup` can affect both stages; when in doubt, it affects both.

Show the list, then ask:

```
Try these in this order?
  1. All, in this order (recommended): reports when done
  2. Change the list: drop or reorder items, then go
  3. Only the first, then ask again
  4. Stop here: the report lists them as not tried
```

The owner may reorder or veto in free text, now or at any later point. A dropped candidate goes in the report as not tried, with the owner's reason.

## 5. Try one at a time

Keep a best-so-far table in the report: per stage, the variant folder that holds the best's trials and the commit it ran. At first it is the baseline for each stage the baseline ran.

For each candidate, in order:

1. In the worktree, check `git status --porcelain` is empty. If a stage the candidate can affect has no best yet (a focus left it out of the baseline), measure it first, before applying the change, with the worktree at its current `eval/<date>` HEAD, the best so far: `pnpm eval run <stage> --candidate <worktree> --base <S> --label best-<stage>-<short HEAD> [--model <id>]` in the background, and add it to the best-so-far table with that commit. Then apply the change, and commit it with a plain sentence that says what it changes. A change under `src/` also needs `pnpm typecheck && pnpm test && pnpm build` there first, with the rebuilt `skills/guide/scripts/asf.mjs` in the same commit.
2. For each stage it can affect, in the background: `pnpm eval run <stage> --candidate <worktree> --base <S> --label <name> [--model <id>]`, where `<name>` is short, unique and made of letters, digits, `.`, `_` and `-` (`c3-no-round-2`). The variant folder is the one the run's lines point to (`→ .evals/<folder>/<stage>/<key>/<n>`): take it from there, since the date in it is the day the run started.
3. **Void trials.** A void trial (`(void: …)` in the run's line, `void` in `trial.json`) is not scored. It is not a verdict on the change's quality, but it can mean the change broke the runner or the plugin. Read the reason and `runs/<key>.log`, write both in the report, and do not keep the candidate: revert it (step 7) and go on with the next. Never run more trials to outvote void ones. The same when `pnpm eval run` exits 2 because the candidate does not build (`pnpm build failed`). A run that ends `usage-limit (partial)`: revert the candidate as not finished, and go to *Stop*.
4. **Same environment.** The candidate's `meta.json` must show `dirty` false and the same `claudeVersion`, `model` and `fingerprint` as the best's variants. If one differs (Claude Code updated mid-loop, say), the numbers are not comparable: run the best's stages again under a new label, as many trials as the candidate has, make that the best for those stages, and say so in the report.
5. Compare, in one call, against the best's trials for the stages the candidate ran: `pnpm eval compare <best stage folder>... <candidate variant folder>`, one best folder per stage from the best-so-far table (`pnpm eval compare .evals/<a>/build .evals/<b>/review .evals/<cand>`). It prints JSON: `verdict` (`keep`, `keep-flagged`, `revert`, `reject` or `more-trials`), `why`, `base`, and `pairs`, one per stage and key with its own verdict, `why`, counts (`caught`, `acceptance`, `badEnds`), medians, spreads and gains. The overall `verdict` is the decision; never combine verdicts yourself. `base` must be `S`.
6. **`more-trials`**: read the `why` of the verdict and of each pair, and run exactly what it names on that stage and key. *The sides differ in complete trials … the best needs N more* or *the candidate needs N more*: N more on that side. *Worse by 1; run more trials until each side has 6*: on each side, as many as it takes to reach 6 complete trials. *Needs at least 3 complete trials on each side*: the short side's shortfall. *The candidate has no trials for N stage/key pairs*: a best folder holds a stage or key the candidate did not run; pass only the stage folders it ran, or run the missing one on the candidate. Then compare again.
   - More trials on the candidate: the same command and `--label` as in step 2.
   - More trials on the best: `pnpm eval run` with the `candidate`, `base` and `model` of that variant's `meta.json` and its label (the folder name without the date), with that checkout at its `commit` and clean. For the worktree, `git switch --detach <commit>` there, run, then `git switch eval/<date>` whatever the run's end (done, partial, interrupted or failed), before anything else. `pnpm eval` writes to `.evals/<today>-<label>`, so a best variant from an earlier day cannot take more trials, and `pnpm eval` refuses one whose checkout no longer matches: then run that side again under a new label, with as many trials as compare asks each side to have, and use it as the best.
   - When a side would go past 9 trials, stop and ask:

     ```
     Candidate c3 still needs more trials after 9 a side (<compare's why>).
       1. Run what compare asks (recommended): about <n> more trials, <minutes> and <cost>
       2. Revert it as undecided and go on with the next
       3. Stop the loop here: write the report
     ```
7. **`keep` or `keep-flagged`**: amend the commit (`git commit --amend`) so its message adds the before/after numbers per stage and key: accuracy counts, median minutes and cost each with the best's spread, trials per side, and compare's `why`. `keep-flagged` (an accuracy gain at a higher time or cost) says so in the message and the report, for the owner to judge. The candidate becomes the best for the stages it ran; numbers measured later sit on top of it, and the report says which.
   **`revert` or `reject`**: in the worktree, check `git log -1` is the candidate's commit, then `git reset --hard HEAD~1`. Record the numbers and the `why`.
8. Update the report, say the verdict in one line, and go on with the next candidate.

## 6. Stop

Stop when the list is done, the owner says stop, or a run comes back partial for a usage limit (`usage-limit (partial)` in its output; the owner may ask for `--wait` instead, which waits the limit out). Then finish the report and give its path, the branch `eval/<date>` and the worktree. The owner opens the PR, or asks for it.

## Report

`.evals/<date>-loop/report.md`, for a person reading it later:

- **Setup**: `S`, the branch and worktree, the focus, `claudeVersion`, model, fingerprint, and the baseline's variant folders (run or reused).
- **Tried, in order**: per candidate, the change, the stages run, its variant folder, per stage and key the before/after accuracy counts, median minutes and cost with the best's spread, trials per side, the verdict and compare's `why`, and its commit when kept. Mark `keep-flagged` ones, and numbers measured on top of one. Void trials with their reasons; undecided candidates.
- **Waste spotted**: each finding with its evidence as links into the record (`<variant>/<stage>/<key>/<n>/summary.md`, `messages/<s>.jsonl` and the step), including what was not tried and why.
- **Kept**: the commits on `eval/<date>`, one per kept change, and the overall before/after against the baseline.
