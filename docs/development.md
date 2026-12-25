# Developing

```sh
pnpm install
pnpm typecheck && pnpm test
pnpm build          # rebuild skills/guide/scripts/asf.mjs; commit it with any change to src/
pnpm check-skills
```

To use your own copy of the plugin, give `/plugin marketplace add` the path of your clone in place of the repo's name.

`pnpm demo` plays a small fixture project through the real runner and board, with scripted sessions in place of Claude.
It runs in a scratch folder with its own home, so it never touches your projects. Answer its questions on the board.
Options: `--speed <x>`, `--scenes usage-limit,spec-question,ci-red`, `--dir <path>` to keep the folder, `--no-open`.

`pnpm render-flow` draws the diagrams in [`docs/flow.html`](flow.html) as the images that the README and [the full flow](flow.md) show. Run it after a change to a diagram, and commit the images. It needs Chrome; set `CHROME` to its path if it is not found.

The tool was built under the working name Bench, and the eval result in `docs/evals/` still uses it.

## Evals

`pnpm eval` measures the factory itself on the same fixture, with real Claude sessions: what a stage costs in time and tokens, and whether a change to it made it better. Trials run on your Claude Code plan login, in a clean environment: no user, project or local settings, no other plugins, hooks or claude.ai connectors, only the version under test. Each runs in a scratch folder with its own home and the fake `gh`, so it never touches your projects.

```sh
pnpm eval probe                     # one tiny session: does a clean session run with only this plugin? Reports its apiKeySource (none: the plan login)
pnpm eval run review --runs 3       # 3 trials of a stage (build, review, e2e, answer); --candidate <checkout> tests another one
pnpm eval compare <best>... <cand>  # the keep-or-revert verdict, as JSON; the best may span several folders
```

Records go in `.evals/<date>-<label>/` (gitignored): a variant's `meta.json`, and per trial its score, usage, every session's messages, the runner's files and a `summary.md` to read. A run spends plan usage and takes minutes: start it from a terminal, or in the background from Claude Code, and stop it with Ctrl-C, which records the trial in progress as partial.

The `improve` skill in `.claude/skills/` drives the improvement loop: say "improve asf" in a Claude Code session in this repo. It takes a baseline, reads the records for waste, tries one change at a time on an `eval/<date>` branch in a worktree, keeps or reverts each by `pnpm eval compare`, and writes `.evals/<date>-loop/report.md`. It never pushes.

Results worth keeping go in `docs/evals/`. The first compares [the review before and after it was made lighter](evals/2026-12-21-review-before-after.md).
