---
name: dispatch
description: Use when the user wants approved asf work built unattended ("run PROJ-123 overnight", "build this in the background", "start the runner", "run the approved work tonight", "set up a nightly run"). Frees the work's branch in this checkout, then starts the runner, which builds each key in its own worktree with fresh headless Claude Code sessions until the work is done, parked on questions, stalled or capped. Also has the cron, launchd and tmux recipes for a nightly run.
---

# dispatch

Hand approved work to the runner, in the background. The runner builds steps 5 to 7 (build, review, report, PR) in a worktree per key, so this checkout stays free. It never creates tickets and never asks, and merges only where `gates.merge` is `auto`, by the rules of `asf merge`: what it cannot settle waits in the question queue for `asf:answer`.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place. In anything you start in the background or put in a schedule, write the script's absolute path.
- Workspace project (`repos` in `asf where --json` is not empty): *Workspace projects* in `rules.md` applies. Run from the workspace folder (the master session) or from any repo, for keys of any repo. It never switches a checkout, so step 2 is skipped: a key refused as `<branch> is checked out in <path> (repo <name>); switch that checkout to <base> first` is reported to the owner with its repo and path, to switch it themselves, and left out of the run. An `approved` key whose branch does not exist yet is not refused: the runner fetches origin's base, creates the branch from the newer of the local base and origin's, then the worktree (the dry run prints `<key>: would create <branch> from <ref> and run in <wt>`; the ref is computed without fetching and may differ after the fetch). Other statuses with a missing branch are refused as before. `loop.max_usd_per_run` and `loop.stop_at` are run-wide, read from the project's own sections; the other settings come from each key's repo.
- Needs the owner, since it may switch this checkout. With `ASF_UNATTENDED=1` (`echo "$ASF_UNATTENDED"`), change nothing and say so.
- Run `asf where --json` once. `<work>` is its `work` folder, `config` its config, `runs` and `logs` the folders where the runner keeps its status files and logs. `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- The run sessions load the asf plugin from the user's settings, so it must be installed at user scope (README). Without it, every key ends `failed`.

## 1. Choose the work

- Run `asf work --json`. Candidates: status `approved`, `building`, `review` or `ready`, or `parked` with `open` above 0.
- Keys named by the owner: use those, in that order. None named: one candidate, take it; several, ask which (*Asking*; key, status, done/open/blocked for each); none, say so and stop. Small work that skipped approval has no `approved:` line, so the runner refuses it: ask the owner to approve it (*Asking*: "Approve (recommended)" or "Leave it"). On Approve, add `approved: <git config user.name>, <YYYY-MM-DD>` as the plan's last header line (and set `size: normal` if it has more than 3 tasks). In a private project, edit the plan in `<work>` and save it (`asf save -m "<key>: approve"`). Otherwise commit it in step 2's commit when its branch is checked out here, else on that branch (summary `approve`).
- Run `asf run --dry-run <keys>`. Each key prints `<key>: would run <branch> in <path>` or `<key>: refused — <why>`. Tell the owner about each refusal that is not "checked out in" this checkout or the approval step 2 commits, and drop that key. In a workspace project every "checked out in" refusal is reported this way, with its repo.

## 2. Free the branch

Workspace project: skip this step. Switch nothing; report each "checked out in" refusal (repo, path, base) for the owner to switch, and continue with the keys that would run.

A branch is checked out in one place only, and the runner refuses a branch checked out in the main checkout. For each chosen key whose branch is checked out here (`git branch --show-current`):

1. `git status --porcelain`. Commit the work's own changes (its work folder, the spec files it edits) with the `git.commit` template, summary `save the draft`: `git add <those paths>`, never `-A`. In a private project those files are in the home: `asf save -m "<key>: save the draft"` instead. Anything else uncommitted that blocks the switch: stop and ask the owner to commit or stash it.
2. `git switch <git.base>`.

Then `asf run --dry-run <keys>` again: every key must say `would run`.

## 3. Start it

- Logs go in the `logs` folder from `asf where --json`; the runner keeps each key's sessions, cost and outcome in `runs`. Create `logs` if it is missing. The worktrees go to `loop.worktrees` (`asf config get loop.worktrees`, with `{repo}` set to the repo folder's name, relative to the repo root). In a project kept outside its repo that folder is outside the repo too, and nothing is written into the repo.
- Start the runner detached from this session, so it outlives it. From the repo root, or the workspace folder:

  ```
  nohup caffeinate -i asf run <keys> >> "<logs>/$(date +%F).log" 2>&1 &
  ```

  Write `asf` as the absolute path of the command if it is not on the PATH of whatever starts it. `caffeinate -i` keeps a Mac awake; leave it out on other systems. To use another `claude`, put `ASF_CLAUDE_BIN=<path>` in front.
- To watch the run, `tail -f <log>`. The board's drawer (`asf board`) also shows what each running key is doing right now.
- You can start a run with `asf run --answered <key>` or `asf run --apply <key>` (one key) when answers wait in the inbox; the board does it for you (*Answers from the board*).
- Tell the owner in a few lines: the keys, the log, and that when it ends `asf:answer` is the next step. Then stop: do not wait for the run.

## What the runner does

- Per key, in order: a worktree at `<worktrees>/<key>` (an existing worktree of that branch is reused), then fresh Claude Code sessions there with `ASF_UNATTENDED=1`, each continuing through `asf:pickup`. A session denies any permission prompt, since nobody can answer it, and runs in `loop.permission_mode`, on `loop.model` (`opus` when empty) and at `loop.effort` when that is set; below `risk: high`, a session that starts with the plan at `review` or `ready` runs on `loop.review.model` (default `sonnet`) and `loop.review.effort` instead, each falling back to the `loop` one when empty. In a private project it also gets the project's folder in the home as a working directory. The runner ends a session at `context.hard_pct` of the window and tells the next one to check `git status` first.
- A session that builds the last task ends there, so the review starts in a fresh session without the build's context. When a session leaves `review` or `ready`, the runner runs `asf gate` itself, unless its own last gate is a fresh pass. A failing gate sends the log (`work/<key>/gates.log`) to the next session, which fixes it, commits and ends. At `ready` with a fresh pass, the next session finishes the work. After a session cut at the context ceiling it does not gate: the next session commits first. After `gates.attempts` failed gates in a row (a refusal counts as one) it parks the work: an open question in `questions.md` and a task `BLOCKED → Qn: make the final gates pass`. Work that reaches `done` or `partial` without a fresh gate pass of the runner's own ends `failed`. The gate runs the base branch's `gates.final`, so a session cannot change it.
- It stops a key when the plan reaches `done`, `partial` or `parked`; when two sessions in a row neither tick a task, change the status nor finish a review round (`stalled`); at `loop.max_sessions` or `loop.max_usd_per_run` (`capped`); after `loop.stop_at` (`stopped`); when a session changes the config or an `approved:` line, the asf plugin is not loaded in the session, or `claude` fails for a reason other than a usage limit or a passing API error (`failed`). It waits out usage limits and backs off on API errors.
- It refuses, touching nothing: work with no branch, a status it does not take, no `approved:` line, a branch checked out in the main checkout, a key another run is building, a reused worktree with uncommitted changes that none of its own sessions left, and every key when `claude` cannot be found (set `ASF_CLAUDE_BIN`). It also refuses every key, in `--dry-run` too, when `claude auth status` says the command-line login is signed out or expired (the desktop app being signed in does not count): run `claude auth login`, or use `claude setup-token` and set `CLAUDE_CODE_OAUTH_TOKEN`. It does not refuse when `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` is set, or when the status cannot be read.
- Jira and Figma. Run sessions get the main checkout's own MCP servers (the ones added to this project with `claude mcp add --scope local`, less those turned off with `/mcp`), and the claude.ai connectors only when they are on there. The runner refuses a key when `ANTHROPIC_API_KEY` is set, `tickets.provider` is `jira` and the project has no Atlassian server of its own (local or user scope, one whose name or config says atlassian or jira), since the claude.ai connectors do not load under an API key. It parks a key whose own server needs signing in, with a question: sign in once with `/mcp` in Claude Code in the main checkout, then run again.
- Sign-in. A run needs a Claude login that holds overnight. If the command-line login has expired, the first session fails and the night is lost. When `claude auth status` reports neither `authMethod: oauth_token` nor an API key, tell the owner about the long-lived token in *Unattended sign-in*, in the asf repo's `docs/unattended-runs.md` (`claude setup-token`, kept in the keychain and exported from `~/.zshrc`; `asf:setup` offers it), and do not set it up yourself or ask for a token in chat.
- Work that ends `done` goes through `asf merge` when `gates.merge` is `report` or `auto`: it waits for GitHub's checks, rates the finished diff in a read-only session (its cost counts toward the run), brings in a base that moved and gates again, then merges or leaves the work to the owner. The next key starts after that.
- The log ends with one block per key: `<key>: <result> — <detail>`, the PR if the report names one, whether it was merged or every reason it was left to the owner, and the count of open questions and assumptions. Exit code: `0` every key done, partial, recorded or applied, `3` the rest parked, `1` otherwise.
- To stop it early: `kill $(cat "$(git -C <repo> rev-parse --path-format=absolute --git-common-dir)/asf-run-<key>.pid")`, where `<repo>` is the repo root, or in a workspace project the key's repo (`<repos[repo]>`, from its plan's `repo:`), so it works from the master session too. The runner stops its session, or the final gate it is running, and ends the key `stopped`. That session's uncommitted edits stay in the worktree, and the next run takes them over; do not add edits of your own there.

## Answers from the board

The board's drawer lets the owner answer an open question or assumption of unmerged work. It writes the answer to the key's inbox, `<runs>/<key>.inbox/<Qn>.json` (`<runs>` is the `runs` folder from `asf where --json`), and starts a run if none holds the key.

- **Every run** (any mode) first records a waiting inbox: per answer, the item's status and `answer:` line, its `BLOCKED → Qn:` markers removed, a `parked` plan with nothing blocked set to `building`, an overturn on a plan in `review`, `ready`, `done` or `partial` set back to `building`, and for a confirm the report's ` · unconfirmed (Qn)` marker removed. One commit `<key>: answer <Qn>` per answer (`asf save` in a private project). It records again before each session and once before it exits, so an answer sent during a session lands before the next one, never in the middle. An item already settled in Claude Code is left alone and the board's answer dropped. The sessions are told which answers were recorded, and apply their spec and plan edits.
- **`asf run --answered <key>`** is what the board starts for *Record it*. It builds only if an answer freed a task; otherwise it ends `recorded` with no session, so a confirm never acts as a start button. Finished work with an open PR is answered the same way: a confirm is pushed (when the branch has an upstream) with no session, an overturn reopens the key to `building`.
- **`asf run --apply <key>`** is what the board starts for *Apply it now*. It records, then runs one session that applies the recorded answers and builds nothing; then it goes on as a run would. It is the only way the runner touches a `draft`, which it never builds: it ends `applied`.
- A run refused before it records (the branch checked out in the main checkout, say) records nothing and marks each inbox file `refused: <why>`; the board shows the reason with *Retry* and *Withdraw*. A run refused only because another run holds the key leaves the files unmarked: that run records them.

## Nightly recipes

Examples for the owner to copy; this skill never installs a schedule. A key whose work is already done is refused untouched, so a stale key costs nothing. A scheduler has a short `PATH` (cron's is `/usr/bin:/bin`), and `claude` is a script that needs `node` on it: set `PATH` to the folders of `node` and `claude` (`dirname "$(command -v node)"`, `dirname "$(command -v claude)"`) and run asf as an absolute `node` with the absolute path of `asf.mjs`. Set `loop.stop_at` (for example `"07:00"`) to end before the morning. After the first night, a `Please run /login` failure in the log means the scheduler cannot reach the Claude login; with `ANTHROPIC_API_KEY` or a `claude setup-token` token (`CLAUDE_CODE_OAUTH_TOKEN`) as the route, the scheduler needs it in its environment, in the launching script, since it does not read `~/.zshrc`.

- **cron** (`crontab -e`; `%` must be escaped):

  ```
  0 23 * * 1-5 cd /path/to/repo && PATH=/path/to/node-dir:/path/to/claude-dir:/usr/bin:/bin ASF_CLAUDE_BIN=/path/to/claude /path/to/node /path/to/asf.mjs run PROJ-123 PROJ-124 >> /path/to/logs/$(date +\%F).log 2>&1
  ```

- **launchd** (macOS; runs inside the login session): a `~/Library/LaunchAgents/<label>.plist` with `ProgramArguments` (the same command through `/bin/sh -c`), `WorkingDirectory`, `EnvironmentVariables` (the same `PATH`), `StartCalendarInterval` and `StandardOutPath`, loaded with `launchctl bootstrap gui/$(id -u) <plist>`. See `man launchd.plist`.
- **tmux** (start now, watch later with `tmux attach -t asf:dispatch`):

  ```
  tmux new -d -s asf:dispatch 'cd /path/to/repo && caffeinate -i /path/to/node /path/to/asf.mjs run PROJ-123 2>&1 | tee -a /path/to/logs/$(date +%F).log'
  ```

In these, `/path/to/node` is `command -v node`, and `/path/to/asf.mjs` is `skills/guide/scripts/asf.mjs` in the marketplace's copy of the plugin. Not `command -v asf`: that is in a plugin cache folder named after the version, which a plugin update replaces, so a schedule would keep the old engine or break. `claude plugin marketplace list` shows the asf marketplace's source: a local folder is itself the copy; for one added from GitHub, Claude Code keeps its clone in `~/.claude/plugins/marketplaces/<marketplace name>/`. `/path/to/logs` is the `logs` folder from `asf where --json`.
