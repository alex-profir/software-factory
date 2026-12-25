# The CLI

The skills call it; you rarely need to. It is `asf` on the PATH inside Claude Code.

| Command | Does |
|---|---|
| `where [<KEY>] [--json]` | where the config, work, specs, runs and logs folders are, and which store (`committed` or `private`); with a key, that work's folder |
| `link [<id>] [--new [--no-specs] [--workspace]] [--repo <name>]` | outside the repo: link this repo to project `<id>` in the home; `--new` creates it (the id defaults to the repo folder's name, with `-2`, `-3` on a clash); `--new --workspace` creates a workspace project over the repos in this folder; `--repo <name>` adds or relinks one repo |
| `save -m <message>` | outside the repo: commit this project's folder in the home, and nothing else |
| `config get <key> [--repo <name>]` | print one config value; `--repo` picks a workspace repo's effective value |
| `next-id <PREFIX>` | print the next free requirement ID |
| `check` | validate config, specs and work files; `ok`, or `path:line: problem` and exit 1 |
| `ref <ID>` | where an ID is defined, then every citation and commit |
| `brief <KEY>` | what a build session reads first: the paths, the branch, the plan and what it cites, in one call |
| `work [--json]` | every piece of work, its status and progress, wherever it lives |
| `questions [--json]` | open questions and unconfirmed assumptions, wherever they live |
| `answer <KEY> <Qn> [<text>]` | send an answer to the run that is building the key, which records it before its next session; no text keeps an assumption; exit 3 when no run is building it |
| `gate <KEY> [--status]` | run the final gates and record the result; exit 0 pass (or nothing to check, which it says), 1 fail, 2 refused; `--status` says whether a pass is still fresh |
| `merge <KEY> [--dry-run]` or `merge --summary` | decide by `gates.merge` whether finished work may merge without you and, under `auto`, merge it ([the rules](flow.md#merging)); exit 0 when it merged or would, 1 when it is left to you; `--dry-run` changes nothing, `--summary` lists past verdicts |
| `route <KEY>` or `route --risk R [--surfaces a,b]` | the reviewers to start (brief, model, effort) as JSON |
| `tidy [--apply TARGET...]` | what merged (or, outside the repo, abandoned) work can be cleaned up; `--apply` removes only the listed targets |
| `run [--dry-run] [--answered \| --apply] <KEY>...` | the unattended runner: builds approved work in a worktree per key with fresh headless sessions (start it through `asf:dispatch`); `--dry-run` says what would run or why not; `--answered` and `--apply` take one key and are what the board starts for an answer |
| `board [--port <n>] [--no-open]` | serve the board on this machine; runs until stopped |
| `board add [<path>]` / `board remove <path>` | list a project on the board (default: this folder) or take it off |
| `hook context-budget` | the context-budget hook; Claude Code runs it |
