---
name: setup
description: Use when setting up Alex's Software Factory (asf), the ticket-to-PR kit, in a project ("init asf", "set up asf here", "add spec-driven development to this repo", "start a new project with asf", "set up asf in an empty folder"), or when another asf skill finds no project (asf where fails), or asf:start-ticket finds no commits. Works from an empty folder or an existing repo, on GitHub or no host. Keeps the tool's files in the repo, or outside it in the home ($ASF_HOME) for a repo where those files do not belong. Writes the config, the specs and work folders and, for a plain-skills install, the context-budget hook; in a new repo it makes the first commit, can create the remote, and offers the project skeleton as the first work.
---

# setup

Set up asf in the current git repository, or in a new one.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: before the config exists, `asf where` says the project is not set up; that is the normal start here. Once step 4 has written the config (in the repo) or linked the project (outside it), `asf where --json` gives the `config` file and the `work` and `specs` folders, written `<work>` and `<specs>` below.
- Shared files are in `<this skill's base directory>/../guide/references/`: `config-template.yaml`, `rules.md` (follow its *Asking* section; *Private projects*, *Workspace projects*), `providers/`.
- **In the repo** and **outside** below are the owner's answer to *Where the tool's files live* (step 3).

## Terms

- **No commits**: `git rev-parse -q --verify HEAD` fails.
- **Empty project**: apart from `.git/`, `.claude/` and the files asf writes (`asf.config.yaml`, the specs and work folders), every file in the folder, tracked or not, is a top-level `README*`, `LICENSE*`, `.gitignore` or `.gitattributes`. A new folder, or a repository created on GitHub with a README and cloned, is one; a folder of code that was never committed is not. Only an empty project is offered the project skeleton.

## 1. Check where you are

- `asf where --json` shows `repos` not empty and `repo_name` `null`: this folder is a workspace already set up. Run `asf check`, show the result, and stop: no `git init` offer and no step 7.
- Not a git repository (`git rev-parse --show-toplevel` fails) and the folder holds git repositories one level down (`<folder>/*/.git`): this may be a workspace, the folder holding several repos of one product. Ask *One repo or several* in step 3 before offering `git init`; several means *Workspace* below, one means `git init` as next.
- Not a git repository (`git rev-parse --show-toplevel` fails): offer to run `git init` here (plain `git init`, so the owner's `init.defaultBranch` applies). Declined: stop and say asf needs a git repository. If the owner said not to ask, run it.
- Repo root: `git rev-parse --show-toplevel`.
- `asf where --json` prints `"store": "private"`: the project is already set up outside the repo. Never link it again or ask its questions again. With no commits, or `git.provider` `github` and no `origin`, an earlier setup stopped part-way: run step 7 from the start (it asks only the remote's details), then step 8. Otherwise run `asf check`, show the result, and stop.
- `asf where` fails with `asf.project is <id> but … does not exist`: the repo was linked on another machine, or `ASF_HOME` moved. Say so, and offer: point `ASF_HOME` at the home that holds it (set in the shell profile; restart Claude Code and run `asf:setup` again), or start the project afresh here with `asf link <id> --new`, then continue from step 4's last bullet. Stop until the owner picks.
- `asf.config.yaml` exists at the root: never overwrite it, and never ask its questions again. Read `git.provider` and `tickets.provider` from it (`asf config get`).
  - **No commits**, or `git.provider` is `github` with no `origin`: an earlier setup stopped part-way. Run steps 5 and 6 again (they skip what is there), then step 7 from the start: with no commits it makes the first commit; with `github` and no `origin`, run the auth check below and ask only the remote's details (create or link; name and visibility). Then ask *Project skeleton* when this is an empty project, and go to step 8.
  - `origin` exists and its host (step 2's rule) differs from `git.provider`: say so, and offer to set `git.provider` to match (`gates` and `tickets` stay as they are). Then as below.
  - Otherwise: run `asf check`, show the result, and stop.

## 2. Detect, without asking

- Git host, from `git remote get-url origin`: host `github.com` → `github`; any other host → ask in step 3. No `origin`: the host is unknown, not `none`; *Where the code lives* asks it.
- Base branch: `git symbolic-ref --short refs/remotes/origin/HEAD` without the `origin/` prefix; if that fails (no `origin`, or an empty remote), `git branch --show-current`.
- Gate candidates, from the files present:
  - `package.json` scripts (use the package manager whose lock file is present: `npm run`, `pnpm`, `yarn`);
  - `Makefile` targets such as `lint`, `check`, `test`, `build` (`make <target>`);
  - `composer.json` scripts (`composer <script>`);
  - `pyproject.toml` tools: pytest → `python3 -m pytest`, ruff → `ruff check .`, mypy → `mypy .`.
- Sort them: fast checks (lint, typecheck, quick tests) go in `every`, run after each task; the full test suite and the build go in `final`, which `asf gate` runs when the last task is done, and again after a review that led to fixes.

## 3. Ask, in one batch

By *Asking*: one `AskUserQuestion` call, up to 4 questions each, more in successive calls. The same goes for every offer or yes/no in this skill (`git init`, the settings merge, the first commit, the skeleton ticket). Skip any question the owner's request already answers. If nothing is left, ask nothing. If the owner said not to ask, take the recommended options. Setup choices are never queued in `<specs>/_questions.md`: the config and the closing summary record them.

- **Where the code lives**, only when there is no `origin`. Options: GitHub (create a new repository, or link an existing one by its URL); nowhere (`git.provider: none`: no PRs, work ends with local commits the owner merges). Creating also asks the name (default: the folder name) and the visibility (private recommended). This question has no recommended option (*Asking*: no ` (recommended)` on any label): ask it even in a batch of one. If the owner said not to ask, take nowhere, create nothing, and say so in the summary.
- **Ticket provider and project key**, as one question. Options (at most four): `none` (work starts from pasted text or requirement IDs; keys are slugs); GitHub issues when the host is `github`, found in step 2 or chosen above (key prefix, default `GH`); `jira` (project key such as `PROJ`, the site URL, and the Atlassian MCP server connected); `custom` (a recipe file written from `providers/tickets-custom.md`, and its key prefix). Recommend GitHub issues when the host is `github`, otherwise `none`.
- **One repo, or several repos in this folder**, only when step 1 found repos one level down. One: everything else is unchanged. Several: *Workspace* below; the specs live in the home (recommended, and the only choice built), or in a specs repo, offered and named as not built yet, so choosing it ends in the home option. Say which repos were found.
- **Where the tool's files live**: in this repo (recommended for a team that shares the flow: the config, specs and work are committed and reviewed with the code), or outside it (recommended for a repo where those files do not belong: they live in the home, nothing is written into the repo, and commits, branches and PRs never mention the tool; *Private projects* in `rules.md`). Outside, say where the home is: `ASF_HOME` (`echo "$ASF_HOME"`), or `~/.asf` when it is unset; an owner who wants it elsewhere sets `ASF_HOME` to an absolute path in their shell profile, restarts Claude Code and runs `asf:setup` again. If the owner said not to ask, in the repo.
- **Specs**: on (`specs/` holds the product's behaviour as requirements; work cites them and `asf:sync` keeps them in line with the code) or off (no specs; each plan's `## Done means` says what done is, *Specs off* in `rules.md`). Recommend on for a project with a product to describe (an app, a service, an API), off for a library, tooling or config repo.
- **Gates**: show the proposed `every` and `final` commands. Options: use them (recommended); change them; none for now (nothing is checked automatically). In an empty project, do not ask: there is nothing to check yet, both lists stay `[]`, and the project skeleton sets them. Any other project with no candidates gets the question with nothing proposed: the owner writes commands in "Other", or chooses none for now.
- **Git host**, only when step 2 found another host: `github` (GitHub Enterprise), or `none` (any other host, GitLab included, is not supported yet: no PRs; work ends with a local commit).
- **Context-budget hook**, only for a plain-skills install (step 6): add it (recommended), or skip it (the budget is then advisory in interactive sessions; unattended runs still enforce it).
- **Project skeleton**, only in an empty project. The skeleton is the first piece of work: choose the stack and tooling, lay out the project so it builds and its tests run, and set the gates. Options: now (this session continues into it after setup); later (it waits as the next step, with a ticket when the owner agrees to create one in step 8); not needed (the owner will set the project up another way). Recommend later when there is a ticket provider, now otherwise; if the owner said not to ask, later.
- **Commit the setup**, only in the repo, in an empty project that has commits (a clone): commit it to the base branch as `Set up asf`, and push it when there is a host (recommended: `asf:start-ticket` will not start while `.gitignore` has uncommitted changes, and work branches start from the pushed base); or leave it uncommitted.

With no commits, also show in the batch that setup ends with a first commit on the base branch (step 7): `Set up asf` in the repo, `Initial commit` outside it; and, when a remote is created or linked, that it is pushed.

**Before writing anything**, when the host is `github` (found or chosen): run `gh auth status`. If it fails, tell the owner to log in (they can type `! gh auth login` in the prompt), then stop. Nothing has been written yet; running `asf:setup` again starts over.

## 4. Write the config

- **In the repo:** copy `config-template.yaml` to `asf.config.yaml` at the repo root.
- **Outside:** run `asf link --new` (`--no-specs` when the owner chose specs off). It creates the project's folder in the home from the template (and the home itself on first use), sets `asf.project` in the repo's local git config, and prints `linked <id>`: the repo folder's name, with `-2`, `-3` when the home already has it. Write nothing into the repo. `asf where --json` now gives `config`, the file to edit.

Then edit values in place. Keep every comment and the testing rules.

| Key | Value |
|---|---|
| `specs.enabled` | `false` when the owner chose off; otherwise leave `true` |
| `tickets.provider` | the answer |
| `tickets.project` | the key prefix; `""` with `none` |
| `tickets.url` | the site URL with `jira`; otherwise `""` |
| `tickets.recipe` | the recipe path with `custom` (outside the repo, the recipe is written into the project folder in the home and the path is relative to it); otherwise `""` |
| `git.provider` | from step 2 or 3 |
| `git.base` | from step 2 |
| `gates.every`, `gates.final` | one quoted command per `- "…"` line; an empty list is `[]` |

### Workspace

For several repos, from the workspace folder (not itself in a git repo), instead of the repo bullets above:

- Run `asf link --new --workspace [<id>]` (`--no-specs` when specs are off). It creates the project in the home with `workspace:` and a `repos:` entry for each git repo one level down (the repo's folder name, lower-cased), links each repo, and prints `linked <id>: <name> (<folder>), …`. The id defaults to the workspace folder's name. Write nothing into any repo or into the workspace folder. `asf where --json` gives `config`, `workspace` and `repos`.
- Ask, one batch for all repos, each repo's ticket provider and key prefix (default the repo name in capitals; distinct per repo, since two repos on one provider with one prefix make keys ambiguous). Detect each repo's git host and base branch in step 2 inside that repo, and propose each repo's gates from that repo's own files.
- Write each answer under `repos.<name>` in `config`: `tickets`, `git` (when the host or base differs from the project's) and `gates`. The project's own sections hold the defaults, so put there what every repo shares. A repo entry may override only `tickets`, `git`, `gates`, `review`, `testing`, `context` and `loop`.
- From step 3's batch, a workspace asks only the repo question, specs on or off, each repo's ticket provider and prefix, its gates, and the context-budget hook. It skips *Where the code lives*, *Where the tool's files live* (always the home), the project skeleton and *Commit the setup*. Step 6 applies. Step 7 is only the check and the save: no commit, remote or skeleton in any repo.
- Save with `asf save -m "Set up the project"`, and run `asf check` (the step 7 check). To add a repo later, or relink one that moved, run `asf link <id> --repo <name>` inside it.

## 5. Folders and ignore file

Outside the repo and for a workspace, skip this step: `asf link --new` made the folders, and the repo gets no ignore line.

- Create the `specs` and `work` folders (names from `paths`), each with an empty `.gitkeep`. With specs off, create only `work`.
- Add the line `asf.config.local.yaml` to `.gitignore` (create the file if missing; skip if the line is there).

## 6. Claude Code settings

### Context-budget hook

- If this skill's base directory contains `/plugins/`, the kit is a Claude Code plugin and its hook is already active: skip this part.
- Otherwise, if the owner said yes in step 3, take the absolute, normalized path of `<this skill's base directory>/../guide/scripts/asf.mjs`:
  - outside the repo: add it to the user settings, `~/.claude/settings.json`, with the command `node "<absolute path>" hook context-budget`; nothing goes in the repo's `.claude/`;
  - inside the repo and tracked by git (`git ls-files --error-unmatch <path>` succeeds): add the hook to `.claude/settings.json`, with the command `node "$CLAUDE_PROJECT_DIR/<path relative to the repo root>" hook context-budget`;
  - otherwise (outside the repo, for example under the home folder, or not committed): add it to `.claude/settings.local.json`, with the command `node "<absolute path>" hook context-budget`, and add `.claude/settings.local.json` to `.gitignore`. A personal path does not belong in a committed file.
- Merge into the file: keep everything in it, and skip if a command containing `hook context-budget` is already there. The entry:

  ```json
  {"hooks": {"PostToolUse": [{"hooks": [{"type": "command", "command": "<the command>"}]}]}}
  ```

- Test it once: from the repo root, with `CLAUDE_PROJECT_DIR` set to the root, pipe `{}` into the command. It must exit 0; a broken hook fires after every tool call. If it does not, remove the entry and tell the owner why.

### Reaching the home

Outside the repo only, once per machine. Sessions edit plans, questions and specs in the home, outside the working folder, so Claude Code would ask for permission on each file. Take the home as an absolute path with no `~` or variables: `ASF_HOME`, or the expanded `~/.asf`, written `<home>` here (for example `/Volumes/External/asf`). If `~/.claude/settings.json` already lists `<home>` under `permissions.additionalDirectories` and has the matching `Edit` rule, skip this. Otherwise offer to merge this entry into it, keeping everything else in the file:

```json
{"permissions": {"additionalDirectories": ["<home>"], "allow": ["Edit(/<home>/**)"]}}
```

`additionalDirectories` alone only lets sessions read the home; the `Edit` rule lets them edit it without a prompt. An absolute path in a rule starts with `//`, so with `<home>` = `/Volumes/External/asf` the rule is `Edit(//Volumes/External/asf/**)`. Declined: say each edit in the home will ask for permission.

### Unattended sign-in

Once per machine, in the repo and outside it. An unattended run fails in its first session when the command-line `claude` login has expired, and a long-lived token from `claude setup-token` avoids that. Offer it only on macOS with zsh (`uname` is `Darwin`, `$SHELL` ends in `zsh`) when both hold, else skip it silently:

- `claude auth status` reports neither `authMethod: oauth_token` nor an API key, and `ANTHROPIC_API_KEY` is not set;
- `~/.zshrc` does not contain `claude-code-oauth-token` (`grep -q`; read nothing else of the file).

By *Asking*, offer to append this block to `~/.zshrc`, and say what it does: it puts the token from the login keychain in the environment of every program the shell starts, and makes `claude` in a terminal sign in with it. If the owner said not to ask, skip it and say so in the summary: it edits a file outside the project.

```zsh
if [[ -z "$CLAUDE_CODE_OAUTH_TOKEN" ]] && command -v security >/dev/null 2>&1; then
  _asf_token="$(security find-generic-password -s claude-code-oauth-token -w 2>/dev/null)"
  [[ -n "$_asf_token" ]] && export CLAUDE_CODE_OAUTH_TOKEN="$_asf_token"
  unset _asf_token
fi
```

Append it on a yes only, after a blank line and keeping the rest of the file. Never read, print or store a token, and never ask for one in chat. Tell the owner to run these two steps themselves in a terminal: `claude setup-token`, then `security add-generic-password -s claude-code-oauth-token -a "$USER" -w`, pasting the token at the hidden prompt, and to open a new terminal afterwards. Until they do, the block does nothing. Declined: say *Unattended sign-in* in the asf repo's `docs/unattended-runs.md` has the steps.

## 7. Check, commit, remote

- Run `asf check`. It must print `ok`; fix what it reports.
- **Outside:** save the config with `asf save -m "Set up the project"`, and never commit a tool file in the repo. With no commits, work cannot start until the base branch has one: offer `Initial commit` on the base branch, of the files the owner names (`git add <paths>`), or empty (`git commit --allow-empty -m "Initial commit"`) when there is nothing yet. Then the remote, below. The two bullets after this one are for the repo setup.
- **No commits:** work cannot start until the base branch has a commit, and there is no base to open a PR against, so this commit goes straight to the base branch. Commit only the setup's own files (`git add <paths>`, never `-A`): `asf.config.yaml`, `<specs>/.gitkeep` (specs on), `<work>/.gitkeep`, `.gitignore`, and `.claude/settings.json` if step 6 wrote it. Message: `Set up asf`. Leave every other untracked file alone and list them in the summary. If the owner refuses the commit, stop and say work cannot start without it; running `asf:setup` again resumes here.
- **Existing history:** do not commit unless the owner asks, or chose *Commit the setup* (then: the same files, `Set up asf`, pushed with `git push origin <base>` when there is an `origin`).
- **Remote**, only when *Where the code lives* chose a host, after the commit so there is something to push:
  - GitHub, create: `gh repo create <name> --<private|public> --source . --remote origin --push`.
  - Link, either host: first `git ls-remote <url>`. If it lists any ref, the repository is not empty: do not link it. Tell the owner to clone it and run `asf:setup` in the clone, and stop. Otherwise `git remote add origin <url>`, then `git push -u origin <base>`.
  - Creating or linking fails (the name is taken, access is denied, the URL is wrong): say why and ask for another name or URL (*Asking*). If the owner stops there, say that running `asf:setup` again resumes at the remote.
  - A push is rejected: stop and tell the owner; never force-push.
- **`origin` existed but was empty** and the first commit was just made: `git push -u origin <base>`.

## 8. Skeleton and next step

- **Skeleton now or later, with a ticket provider** (`tickets.provider` is not `none`): show the issue and ask whether to create it (*Asking*). Title: `Set up the project skeleton`. Body: choose the stack and tooling, lay out the project so it builds and its tests run, and set `gates.every` and `gates.final` in `asf.config.yaml` (outside the repo, leave this last part out: the ticket must not mention the tool). On yes, create it with the recipe's `create` verb; the key comes from its result. If the owner said not to ask, or says no, create nothing and use the text instead of a key below: `asf:start-ticket` asks for a key or creates the ticket on the owner's word.
- **Now:** give the summary below, then continue with the `asf:start-ticket` skill for that key, or, with no ticket provider, for the text `Set up the project skeleton` (it picks the slug key). If the Skill tool cannot load it, read `<this skill's base directory>/../start-ticket/SKILL.md` and follow it.
- Tell the owner, briefly: the values chosen (and that the host defaulted to nowhere, when it did), the files written, the commit and the remote, and any files left uncommitted. When the first commit left the owner's own files out (code that was in the folder before setup), say to commit them to the base branch before starting work: work branches see only committed files. The summary always ends with one line, set apart, naming the next command:
  - skeleton later, with a ticket created: `**Next step:** asf:start-ticket <key>`;
  - skeleton later, no ticket: `**Next step:** asf:start-ticket "Set up the project skeleton"`;
  - skeleton now: `**Next step:** building the skeleton now, in this session (asf:start-ticket <key or "Set up the project skeleton">)`;
  - skeleton not needed, or not offered: `**Next step:** asf:spec to write a first spec (adopt mode for existing code), or asf:start-ticket to start work`; with specs off, `**Next step:** asf:start-ticket to start work`.
