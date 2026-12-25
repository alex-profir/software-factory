---
name: start-ticket
description: Use when the user wants to start a piece of work with asf from a ticket key or URL ("start PROJ-123", "pick up GH-42", "work on this ticket"), from pasted text ("add subtract to the calculator"), or from requirement IDs ("build AUTH-013"). Fetches the ticket, drafts the spec change and plan on a new branch, settles questions in one batch, gets the owner's approval, then builds, reviews and opens the PR through asf:pickup.
---

# start-ticket

Take one piece of work from a ticket to an approved draft, then build it. Phases: *fetch*, *draft*, *approve*, then *build*, *review*, *finish* as `asf:pickup` describes.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- Shared files are in `<this skill's base directory>/../guide/references/`: `formats.md` (read its spec, plan and questions grammar before writing), `rules.md` (*Asking*, *Plan rules*, *Rating risk*, *Unattended sessions*, *Context budget*, *Keep going*, *Specs off*, *Private projects*, *Workspace projects*), `providers/`.
- `asf where` fails (no project set up here): stop and say the project needs `asf:setup` first.
- Workspace project (`repos` in `asf where --json` is not empty): *Workspace projects* in `rules.md` applies. `repo_name` is `null` in the master session, which is not a git repo. Drafting touches no checkout, so the two checks below (no commits, dirty tree) do not apply.
- No commits (`git rev-parse -q --verify HEAD` fails): stop and say to run `asf:setup`, which makes the first commit. Do not commit anything yourself.
- Tracked tree dirty (`git status --porcelain --untracked-files=no` prints anything): stop and ask the owner to commit or stash it.
- Unattended (`echo "$ASF_UNATTENDED"` prints `1`, or the prompt says so): *Unattended sessions* applies. Nothing is asked and nothing is approved; the skill ends in step 4 with `status: draft`.
- Commits use the `git.commit` template (`{key}: {summary}`).
- Private (`store` is `private`): *Private projects* in `rules.md` applies. Spec and work files are edited in the home, from whichever branch is checked out, and each commit of them below is `asf save -m "<the same message>"`; only code is committed in the repo.

## 1. Fetch

- Input is a ticket key or URL, pasted text, or requirement IDs. A name with a file `<work>/<name>/ticket.md` is a ticket key too (`asf:create-ticket` wrote it; `tickets.provider: none`), never pasted text: the recipe's `fetch` reads it, and the plan's `ticket:` is `none`. Look for the file on the refs of *Is it on the base yet* below too, before calling the input pasted text. A `<PREFIX>-<n>` is a ticket key when PREFIX is `tickets.project`, a requirement ID when it is a spec prefix. In a workspace project it is a ticket key when PREFIX is any repo's `tickets.project`: for each name in `repos` of `asf where --json`, `asf config get tickets.project --repo <name>`.
- If `asf work` already lists the key, do not draft again. If an item in its `questions.md` is answered `moved all → <home>`, the work moved: say so, name the home, and stop. Workspace session (`repo_name` is `null`): never switch or create a branch; tell the owner to run the key with `asf:dispatch <key>` or to continue in its repo (`<repos[repo]>`, from its plan's `repo:`) with `asf:pickup <key>`, and stop, except that a `draft` goes to step 4 as below. In a repo of a workspace project (`repo_name` is not `null`), first compare the plan's `repo:` with `repo_name`: when they differ, the key is another repo's, so do the same as in the workspace session: switch and create nothing, name the key's repo and its path (`<repos[repo]>`), say to run it with `asf:dispatch <key>` or to continue with `asf:pickup <key>` in a session there, and stop, except that a `draft` goes to step 4. Otherwise go to where it lives (its worktree, or switch to its branch; a `draft` whose branch does not exist yet, the home of work moved elsewhere under *Specs off*, gets the branch its `branch:` line names, created as step 2 says, once the upkeep change that added its folder is on the base branch, or at once in a private project, where that folder was saved in the home; in a workspace project a `draft` gets no branch and nothing is switched, since its branch is made when it is first built), then continue with `asf:pickup <key>` unless its status is `draft`. For a `draft` in an interactive session, first ask its open items as step 3 does: mark each settled one `answered` with its `answer:` line and remove its `BLOCKED` markers. Then go to step 4.
- Workspace project: pick the key's repo first. The key decides: the repo whose `tickets.project` is the key's prefix (`asf config get tickets.project --repo <name>`), the repo of an issue URL, or the `repo:` line of its `ticket.md`. Only when none of them says, take the session's own repo (a session inside a repo); in the master session, ask which repo (*Asking*). The key's repo may differ from the session's: the draft is still written here, since drafting touches no checkout, and step 4 hands it over. The fetch below runs in that repo: `cd <repos[repo]>` (`repos` in `asf where --json`) for the recipe's commands and for `asf config get ... --repo <name>`, so `gh` talks to the right repo.
- **Is it on the base yet?** Only in a project that keeps its files in the repo and has an `origin` remote; do this for every ticket key, before any branch or draft. `asf:create-ticket` leaves the ticket's file or its marks in a commit that may not have reached the base. Run `git fetch origin`, then for each ref of `origin/<git.base>`, `<git.base>` and `git branch -a --format='%(refname:short)' --list '*chore/asf-create-ticket-*'`: `git grep -l '· planned → <key>$' <ref> -- <specs>` and `git cat-file -e <ref>:<work>/<key>/ticket.md`.
  - Found on `origin/<git.base>`, or on no ref: go on.
  - Found only on the local base: stop, and say to push the base first.
  - Found only on a `chore/` branch: stop, and say to merge its PR first. A work branch made without the marks would conflict with that PR.
- Read `asf config get tickets.provider` and follow `providers/tickets-<provider>.md` (`custom`: the file at `tickets.recipe`). It says how to fetch and what the key is.
- Requirement IDs: read each with `asf ref <ID>`; the title summarizes them.
- Pasted text or IDs while a ticket provider is configured: ask (*Asking*) for the ticket's key, or create the ticket with the recipe's `create` on the owner's word; if they want no ticket, use a slug key as `providers/tickets-none.md` describes, with `ticket: none`. Unattended: the slug key.
- A long ticket body, attachments or design files: have a subagent (Agent tool) fetch and read them and return only the title, the kind (bug, technical task, feature), what is asked, acceptance points, design links and open points. Keep the raw body out of this session.
- **Blockers:** when the ticket has a `Blocked by:` line that names keys (`#12` is `<tickets.project>-12` of the ticket's own repo; in a workspace project, `<owner>/<name>#12` is `-12` with the `tickets.project` of the repo whose `origin` that is), check each one. It is finished when `<work>/done/<key>.md` exists, when its PR is merged (the git recipe), or, in a project that keeps its files in the repo, when `<work>/<key>/report.md` is on the base branch. Whether its issue is closed says nothing: asf's PRs do not close issues. One is not finished: name it and ask (*Asking*) *Wait for it (recommended)*, which stops here, or *Start anyway*. Unattended: draft, and name it in what waits for the owner.

## 2. Draft

- Workspace project: no branch is created and no checkout is touched, whatever is checked out. Still compute the branch name below with the repo's `git.branch` and write it in the plan's `branch:` line; the runner creates the branch from the repo's base when it first builds the key. Skip the `git switch` and worktree lines below. Spec and work files are edited in the home as in any private project.
- Branch name: the `git.branch` template with `{type}` = `fix` for a bug, `chore` for a technical task, else `feat`; `{key}`; `{slug}` = the title as lowercase words joined by hyphens, at most 30 characters. When the key is itself a slug (`tickets.provider: none`), drop the `-{slug}` part: `feat/add-subtract`.
- Create it from the base: `git switch -c <branch> <git.base>`. With an `origin` remote, `git fetch origin <git.base>` first and start from `origin/<git.base>` with `--no-track`.
- Work in the current checkout, except in these two cases, which get a worktree:
  - the owner asks for one;
  - `store` is `committed` and the checkout holds untracked files that are not this work's: `git -C <repo root> ls-files --others --exclude-standard -- . ':(exclude)<work>/<key>'` prints anything. The final gates refuse to run beside them, and they are the owner's: never stash, move, delete or commit them. Say why in one line, naming the files.
- The worktree: from the repo root, `git worktree add <loop.worktrees with {repo} = the repo folder's name>/<key> --no-track -b <branch> <start point>` in place of `git switch -c`. Then work there for the rest of the flow: run `asf where --json` again in it, since `<work>` and `<specs>` are now its own folders, and install the project's dependencies before the first task. `asf.config.local.yaml` is read from the main checkout, so copy nothing.

**Specs off** (`specs` is `null`): skip **Specs.** below and edit no spec; the branch is still created as above, except in a workspace project, where no branch is made at draft. The plan is written as for *Work with no requirements* below, every answer that settles behaviour goes into `## Done means` and the tasks, and the approval screen shows the `## Done means` lines in place of requirements (*Specs off* in `rules.md`).

**Specs.** First the requirements that are already this ticket's: those marked for it (`grep -n '· planned → <key>$' <specs>/*.md`) and the IDs on its `Requirements:` line. Build them as they stand, and write a new requirement only for an outcome of the ticket that none of them covers. Then find what else the ticket touches: `grep -n '^### ' <specs>/*.md` for its words, then read each matching area file whole. Edit them on the branch:

- New behaviour: `### <ID> <title> · planned → <key>`, a plain statement of behaviour as a user or caller sees it, and `- WHEN … THEN …` lines for the failure and boundary cases that matter. No module or function names, no layout or styling.
- Take every ID from `asf next-id <PREFIX>`. It returns the same ID until the heading is in the file, so write each heading before asking for the next.
- A built requirement whose meaning changes: edit it and mark it `· planned → <key>`; it goes on the approval screen. Never renumber; a dropped requirement becomes `### <ID> (removed)`.
- A `· planned` requirement this work builds (for example one given as input): set its mark to `· planned → <key>`. A bug against a built requirement leaves its heading alone unless the spec was wrong or silent; then fix the spec as above.
- An area with no file: create `<area>.md` with `# <Area name>`, `prefix: <PREFIX>` (2 to 5 capitals, not `tickets.project`, unused by other specs) and one paragraph on what the area is for.
- Where the ticket and the spec disagree, the spec stands until the owner decides: that is a question for step 3.

**Plan.** Write `<work>/<key>/plan.md` in the grammar of `formats.md`:

- `# <KEY> <title>`, then the header lines: `status: draft`, `size:`, `repo:` (workspace project only: the key's repo name), `risk:`, `surfaces:` (both rated by *Rating risk*), `branch:`, `ticket:` (URL or `none`), `design:` (only with a design link), `specs:` (every ID this work adds, changes or builds). A blank line ends the header.
- `## Done means`: one line per requirement, `<ID> works as specified`.
- `## Tasks`: by *Plan rules*, each task citing its IDs in parentheses. As many as the work needs; never split work to reach a count.
- **Gates task:** when `gates.every` and `gates.final` are both empty and this work adds a way to check the project (a test runner, linter, type checker or build), the last task sets those commands in the config (`config` in `asf where --json`). Such work is built in a session, never by `asf:dispatch` (step 4).
- **Work with no requirements**, such as the project skeleton (stack, layout, tooling, gates): it changes no behaviour a user sees, so `specs:` is empty and no spec is edited. `## Done means` lists outcomes, one per line, for example `the project builds with one command`, `the tests run with one command`, `gates.every and gates.final are set and pass`. The base config has no `gates.final` yet, so `asf gate` passes with nothing run: work that sets `gates.final` for the first time runs the new commands once by hand in its session and records the result in the report; `asf gate` takes over once it is merged.
- `## Decisions`: only when there was a real choice; one or two lines each.
- Size is `small` only when there are at most 3 tasks, no open question, and no new requirement beyond a correction to an existing one. Otherwise `normal`. An owner's "treat it as normal" wins.

## 3. Questions

- Unclear points are the ticket-spec disagreements, missing failure or boundary behaviour, and choices that change what gets built. Ask only what changes the outcome.
- Owner in the session: ask everything that can be settled now in one batch, by *Asking*. Skip what the request already answers. Write each answer into the spec when it settles behaviour, otherwise into the plan's `## Decisions`.
- An easy-to-undo choice is not asked: write the recommendation and record it as an `assumption` in `<work>/<key>/questions.md`.
- What cannot be settled now (the owner does not know yet, or unattended): a `question` in that file with `touches:`, `blocks:` and status `open`, options in the label form of `formats.md` (`<n>. <label> (recommended) — <explanation>`, none recommended when there is no good default); mark each task it blocks `- [ ] N. BLOCKED → Qn: <text>`. Number items one above the highest `Q<n>` in the file (`Q1` if none). A queued question makes the size `normal`.
- Run `asf check`. It must print `ok`; fix what it reports.

## 4. Approve

Show one screen: requirements added or changed (ID and title; for a changed built one, old and new meaning in one line), the task list, `risk` and `surfaces` each with its one-line reason, assumptions made, questions queued. The owner may change the risk or the surfaces with the rest of the draft; update the plan header to match.

- **Normal work, or `gates.approval: always`:** after showing the screen as text, ask "Approve the draft?" by *Asking*, with *Approve (recommended)* and *Change something* (the change goes in "Other"). An approval already in the request (as in "I approve the draft") counts. Changes asked for: make them, run `asf check`, show the screen again and ask again. On Approve, set `status: approved`, add `approved: <git config user.name>, <YYYY-MM-DD>` as the last header line, and commit only the spec files and the work folder (`git add <paths>`, never `-A`): `<key>: draft spec and plan` (`<key>: draft plan` with specs off). In a private project, nothing is committed: `asf save -m "<key>: draft spec and plan"` (or `draft plan`) instead.
- **Small work** skips the wait, except in a workspace project, in every session: there it is approved as normal work, with the `approved:` line and status `approved`, never `building`, because the key's branch is made only for an approved key. Then, in the master session or a session in another repo than the key's, it is handed over as the *Workspace project, master session* paragraph below says (`asf:dispatch <key>`, or a session in its repo); in a session in its own repo, it goes to step 5, where `asf:pickup` creates the branch by the runner's rule. Elsewhere: show the screen (risk and surfaces included), set `status: building`, commit the same way, and go to step 5. If the owner wants it left for `asf:dispatch`, approve it as normal work first: the runner takes only approved work.
- **Owner puts it off:** commit the same way with `status: draft` and stop. `asf:start-ticket <key>` resumes here.
- **Unattended:** never approve. Commit the same way with `status: draft`, say what waits for the owner (the approval, any queued questions, and the risk and surfaces rating written in the draft, which the owner sees at approval), and stop.

After an approved or small commit, move the ticket for the event `start` with the recipe's `status` verb (only when `tickets.transitions` maps it).

Workspace project, master session or a session in another repo than the key's: start it with the runner, by *Keep going* in `rules.md` (built unattended in a worktree of the key's repo, from the workspace folder), and stop: the master session builds nothing, and a session in another repo builds none of this key. When the request holds it back, or the runner cannot take it, stop with the pointer to continue in the repo: `asf:pickup <key>` in a session in `<repos[repo]>`, which creates the branch from the repo's base first, as its step 1 says.

Otherwise the approval starts the build: go to step 5 at once, and do not ask whether to build now. Only when the request holds it back (*Keep going* in `rules.md`), or asks for it to be built unattended, stop here instead: with the pointer to `asf:dispatch <key>` (which also switches this checkout back to the base) or `asf:pickup <key>`, or by starting `asf:dispatch` when they asked for that.

A plan with a gates task (step 2) is never offered to `asf:dispatch`, small or normal: unattended sessions may not edit the config, and the runner fails a run that changes it. Say it is built in a session because it sets the project's checks, and continue to build. In a workspace project's master session, or a session in another repo than the key's, nothing is built here: say it is built in a session in its repo (`asf:pickup <key>` in `<repos[repo]>`) and stop. If the owner puts it off, stop with `asf:pickup <key>` as the pointer.

*Context budget*: drafting is never cut short. If the budget has been reached by now, do not build; tell the owner to continue with `asf:pickup <key>` in a fresh session.

## 5. Build, review, finish

Continue with the `asf:pickup` skill for `<key>` (if the Skill tool cannot load it, read `<this skill's base directory>/../pickup/SKILL.md` and follow it). It builds the tasks, runs the routed reviewers (`asf:inspect`), writes the report and opens the PR.
