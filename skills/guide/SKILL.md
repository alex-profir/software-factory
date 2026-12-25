---
name: guide
description: Use when the user asks about Alex's Software Factory (asf), the ticket-to-PR kit (how its flow works, where its config, specs and work files live, what a status word means) or which asf skill to use for a job. Also the home of the shared rules, file formats, provider recipes and CLI that every other asf:* skill uses.
---

# guide

Ticket to PR with Claude Code. The spec defines done (or, with specs off, the plan's `## Done means`); a ticket is the trigger and a link. One PR per piece of work carries the code, and in a project that keeps its files in the repo also the spec change and the report. Skills do the judgment; the CLI does the exact work.

## The flow

```
asf:start-ticket PROJ-123
 1 fetch the ticket through the configured provider
 2 find the specs it touches; create the branch
 3 draft: edit the spec files on the branch + write work/PROJ-123/plan.md
 4 unclear points: ask in the session, in one batch; queue only what can't be settled now
 ── the owner approves the draft ──   (skipped for small work)
 5 build task by task; run the `every` gates; hand off at the context budget
 6 `asf gate` runs the final gates (exit code is the verdict); reviewers routed by risk and surfaces (asf:inspect); fix what they find; gate again only when a fix changed something
 7 write report.md; push; open the PR linked to the ticket; update the ticket
 ── a person merges ──   (or `asf merge`, when `gates.merge` is `auto` and the work is safe to merge)
```

Three ways to drive it: interactive (the owner runs steps 1 to 7 in a session), resumed (`asf:pickup <key>` in a fresh session), unattended (`asf:dispatch` builds approved work, steps 5 to 7, in the background). The board (`asf board`) shows all work on one page and takes answers to open questions; see *The board* below.

## Skills

| Skill | Use it to |
|---|---|
| `asf:setup` | set up a project, in the repo or outside it: config, folders, context-budget hook |
| `asf:spec` | write or extend an area's spec ahead of any ticket; adopt mode drafts it from existing code |
| `asf:clarify` | find ambiguity, gaps and contradictions in a spec or a plan |
| `asf:create-ticket` | write one ticket from an idea or a bug, or split a spec or document into independent tickets |
| `asf:start-ticket` | take a ticket, pasted text or requirement IDs from draft to open PR |
| `asf:pickup` | continue a piece of work in a fresh session |
| `asf:dispatch` | build approved work unattended, in the background or overnight |
| `asf:answer` | walk every open question and unconfirmed assumption until none is left, also while the work is being built; then push and start what the answers freed |
| `asf:sync` | compare every area's spec (or the one named) with the code and bring them back in line; meant for a daily run |
| `asf:tidy` | clean up merged work: reduce work folders to reports, remove worktrees and branches |
| `asf:ref` | show a requirement's definition and everything that cites it |
| `asf:inspect` | review your own work, a branch or a PR by the project's rules |

## Where things live

- `asf where --json` says where everything is: `store` (`committed` or `private`), `id` (private only), `config`, `work` and `specs` (`null` when specs are off), and `runs` and `logs` (where `asf run` keeps its status files and logs). Every skill reads it once and uses those folders; below, `<work>` and `<specs>` mean them.
- **In the repo** (`store: committed`): the config, specs and work are committed with the code, as below.
- **Outside the repo** (`store: private`): the repo's local git config names the project (`asf.project`, set by `asf link`), and everything lives in `$ASF_HOME/projects/<id>/` (`~/.asf` when `ASF_HOME` is unset): `config.yaml`, `specs/` (when specs are on) and `work/`, in that fixed layout. The home is its own git repo; `asf save` commits the project's folder there. Nothing is written into the repo, so none of the tool's files are in it. *Private projects* in `rules.md` lists what differs.
- **Workspaces** (`repos` in `asf where --json`): one private project over several repos, such as the web app and the API of one product. One config, one set of specs, one work list and one question queue, in `$ASF_HOME/projects/<id>/`; each piece of work belongs to one repo (the plan's `repo:` line) and keeps its own ticket, branch, gates, review and PR. `asf link --new --workspace`, run in the folder holding the repos, creates the project; `asf link <id> --repo <name>`, run inside a repo, adds or relinks one. A session in the workspace folder is the *master session*: it drafts, answers, approves and runs work for any repo, and builds, gates and switches nothing. A session inside a repo works as for any private project. What stays in the repo: only code. `asf where --json` adds `workspace`, `repo_name` (`null` in the master session) and `repos`. *Workspace projects* in `rules.md` has the rules.
- `asf.config.yaml` at the repo root: team rules, committed. `asf.config.local.yaml`: personal overrides, gitignored; `git.base`, `review.rules` and the gates (`approval`, `every`, `final`, `timeout_min`, `merge`, `owner_paths`) are the team's and are ignored there. Read a value with the CLI's `config get <dotted.key>` (below); it applies the defaults and the local overrides.
- `<specs>/<area>.md`: living specs, one per area. `<specs>/_questions.md`: open spec questions that belong to no work.
- `<work>/<key>/`: `plan.md`, `questions.md`, `handoff.md` (removed when the work finishes), `report.md`. After `asf:tidy`: `<work>/done/<key>.md`.
- In the repo, folder names come from `paths.specs` and `paths.work` in the config; outside it, `paths` is ignored.

## The CLI

Run it as `asf <command>` from inside the project: the plugin puts `asf` on the PATH. If `command -v asf` finds nothing, use `node "<this skill's base directory>/scripts/asf.mjs"` in its place.

| Command | Does |
|---|---|
| `where [<KEY>] [--json]` | where the config, work, specs, runs and logs folders are, and which store; with a key, that work's folder |
| `link [<id>] [--new [--no-specs] [--workspace]] [--repo <name>]` | outside the repo: link this repo to project `<id>` in the home; `--new` creates it (the id defaults to the repo folder's name, with `-2`, `-3` on a clash), `--no-specs` with specs off. `--new --workspace`, run in the folder holding several repos, creates a workspace project and links each repo; `link <id> --repo <name>`, run inside a repo, adds or relinks one. Run through `asf:setup` |
| `save -m <message>` | outside the repo: commit this project's folder in the home, and nothing else; prints `saved <hash>` or `nothing to save` |
| `config get <key> [--repo <name>]` | print one config value (lists one item per line, maps as JSON); in a workspace project, a repo's effective value |
| `next-id <PREFIX>` | print the next free requirement ID; always take IDs from here |
| `check` | validate config, specs and work files; prints `ok` or `path:line: problem`, exit 1 on problems |
| `ref <ID>` | where an ID is defined, then every citation and commit |
| `work [--json]` | every piece of work, its status and progress, wherever it lives |
| `questions [--json]` | open questions and unconfirmed assumptions, wherever they live |
| `gate <KEY> [--status]` | run `gates.final` from the base config (outside the repo: the home's config) and commit the record (`gates.md`, `gates.log`; outside the repo: save it in the home); exit 0 pass, 1 fail, 2 refused; `--status` runs nothing and exits 0 only for a fresh pass |
| `merge <KEY> [--dry-run]` or `merge --summary` | decide by `gates.merge` whether finished work may be merged without the owner and, under `auto`, merge it; prints the verdict with every reason, exit 0 when it merged or would, 1 when it is left to the owner. `--dry-run` decides whatever the setting and changes nothing; `--summary` lists past verdicts beside what became of each PR. The runner calls it for work that ends `done`, `asf:pickup` at the end of *Finish* |
| `brief <KEY>` | print what a session reads before it builds a key, in one call: paths, git state, the work files, the cited requirements, the gates and testing rules; at `review` and `ready` only paths and git state |
| `route <KEY> [--follow-up] [--since <commit>]` or `route --risk R [--surfaces a,b] [--since <commit>]` | print the reviewers (brief, model, effort, preview) from the base config as JSON, plus files holding the diff and the testing rules; `--follow-up` returns the one reviewer of a later round |
| `tidy [--apply TARGET...]` | what merged work can be cleaned up, and outside the repo what looks abandoned (`abandoned? <key>`); `--apply` removes only the listed targets (use it through `asf:tidy`) |
| `run [--dry-run] [--answered \| --apply] <KEY>...` | the unattended runner (start it through `asf:dispatch`); `--answered` and `--apply` take one key and are what the board starts |
| `board [--port <n>] [--no-open]` | serve the board on this machine (see *The board*); runs until stopped |
| `board add [<path>]` / `board remove <path>` | list a project on the board (default: this folder) or take it off |
| `hook context-budget` | the context-budget hook; Claude Code runs it, not you |

## The board

`asf board` serves a page of all work on `127.0.0.1` (port 4318, or the next free one), prints its address and opens it. It runs in the foreground until stopped; a second one while it runs opens the first. The address carries a token: open the address `asf board` printed, and keep it in the address bar, so a reload works. It shows this machine's projects only. Its server writes only `<home>/board.json`, the answer inbox files, the `logs` folder, the log of each `asf run` it starts and, when the owner saves settings, one config file: a committed project's local overrides (with git's `info/exclude`, to ignore it) or a home project's `config.yaml`, committed in the home. It starts those runs, and writes nothing else in a repo, a worktree or a project's files in the home.

- **Projects.** `asf board add [<path>]` lists a project in `$ASF_HOME/board.yaml` (a repo, or a workspace folder; a worktree or workspace repo of a listed project is the same project). `asf board remove <path>` takes it off. The page filters by project.
- **Columns.** Needs you, Approved, Building, Review, Ready, Done. The headline counts what needs you, what could use you and what is working. Each card has its status, progress, PR, cost and minutes.
- **Drawer.** Click a card: open questions and assumptions with their options, the plan with task states, handoff, reviews, gates, report and timeline, and the requirements the work cites, as they read for that key.
- **Answering.** In the drawer an open question or assumption of unmerged work (a draft included, and finished work whose PR is open) takes an answer, with three ways, one recommended: *Record it* (the runner writes it, and the key's next session applies it), *Apply it now* (one session that applies it and builds nothing), *In Claude Code* (nothing is sent; the drawer shows `asf:answer` to copy). The board writes the answer to an inbox, `<runs>/<key>.inbox/<Qn>.json` (`runs` from `asf where --json`), and starts `asf run --answered <key>` (`--apply <key>` for *Apply it now*) unless a run already holds the key. The runner records the answer as `asf:answer` would; a run the board starts builds only if the answer freed a task (a plain `asf run` builds as before), so a confirm alone never restarts a key. The board refuses an overturn that would grow a `small` plan past 3 tasks, which needs approval in Claude Code. See `asf:dispatch` (*Answers from the board*). A card with an answer waiting shows `answer sent` and leaves Needs you; a refused run shows its reason with *Retry* and *Withdraw*. Spec-level questions and merged work are answered in Claude Code with `asf:answer`.
- **Now.** For a key a run is building, the drawer shows the last lines of what its session is doing (edits, commands, reads).
- **Specs tab.** The project's specs (for a project in the repo, as on the base branch), each requirement with the keys that plan or cite it, and the open spec-level questions.
- **Settings tab.** For one project: `loop.model` and `loop.effort`, the review session's `loop.review.model` and `.effort`, the reviewers' model and effort, the context budget and the limits (`loop.max_sessions`, the two spending caps, `loop.stop_at`, `review.max_rounds`, `review.small_diff_lines`, `gates.attempts`). A committed project's save goes to `asf.config.local.yaml`, for that person only; a project in the home saves its `config.yaml`. Both are refused while a run is going. Permission mode, gate commands, tickets and git are not on the page.

## Shared references

All in `<this skill's base directory>/../guide/references/`:

- `formats.md`: the grammar of spec, plan, questions and report files, status words, worked examples. Read it before writing any of those files.
- `rules.md`: Asking, Plan rules, Rating risk, Building, Unattended sessions, Context budget, Upkeep changes, Specs off, Private projects, Workspace projects.
- `reviewer-fresh-eyes.md`, `reviewer-adversarial.md`: the base briefs for the review subagents, one per review (`adversarial` at `high` risk, `fresh-eyes` below). `reviewer-follow-up.md`: the one reviewer of every later round, which checks the last round's findings and the fixes. `reviewer-ui.md`, `reviewer-security.md`, `reviewer-data.md`: the surface briefs, run in addition when the work touches that surface.
- `providers/tickets-<tickets.provider>.md`: how to fetch, search, comment on, move, link and create tickets. With `tickets.provider: custom`, follow the file at `tickets.recipe` (relative to the repo root; outside the repo, to the project folder in the home) instead.
- `providers/git-<git.provider>.md`: how to push, open a PR and read its state.
- `config-template.yaml`: the commented default config.
