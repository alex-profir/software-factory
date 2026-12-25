---
name: pickup
description: Use when the user wants to continue a piece of asf work that already has a plan (a ticket with none yet goes to asf:start-ticket) ("resume PROJ-123", "continue add-subtract", "pick up where the last session stopped"), when asf:start-ticket hands over an approved key to build, or when the unattended runner's prompt says "Continue work <key> with the asf:pickup skill". Reads the plan, hand-off and questions, then acts on the status (builds the next tasks, parks on open questions, runs the routed blind reviewers through asf:inspect, runs the final gates, writes the report and opens the PR).
---

# pickup

Continue one piece of work from wherever it stopped. Phases: *build*, *review*, *finish*.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Bearings: run `asf brief <key>` once at the start. In one call it prints `asf where --json` for the key, the branch, `git status` and the last commits and, for a plan still being built, `plan.md`, `questions.md`, `handoff.md`, each requirement the plan cites with its text, and the config values a build needs, `testing.rules` among them. Take all of that from it: do not read or look up again what it shows. At `review` and `ready` it says so and stops there: read the work files yourself. When it says there is no plan for the key, run `asf where --json` and go on with *Load*. Paths: `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- Shared files are in `<this skill's base directory>/../guide/references/`: `formats.md` (plan, questions and report grammar, status words), `rules.md` (*Asking*, *Building*, *Unattended sessions*, *Context budget*, *Specs off*, *Private projects*, *Workspace projects*), `providers/`. The review round runs through the `asf:inspect` skill.
- Everything read stays in the context and is paid for again on every call, so read those files by section, when a step needs it: `sed -n '/^## Building/,/^## /p' rules.md`. To start building, *Building* and, unattended, *Unattended sessions* are enough; the plan shows its own layout, and `formats.md` is for writing a file of another kind. Read another key's work folder only when this plan or a requirement points to it.
- Unattended (`echo "$ASF_UNATTENDED"` prints `1`, or the prompt says so): *Unattended sessions* applies throughout and nothing is ever asked. Otherwise ask by *Asking* (the picker), everything that can be settled now in one go.
- *Context budget* applies throughout. When told the budget is reached, follow that section and stop.
- Commits use the `git.commit` template (`{key}: {summary}`). A status change goes in with the commit of the step that caused it, never in a commit of its own, except `ready` when the last review round has no fix, and `review` when an unattended session ends with every task ticked and no mark to remove.
- Private (`store` is `private`): *Private projects* in `rules.md` applies. The work folder and the specs are in the home; each commit of them below is `asf save -m "<the same message>"`, and a commit that would hold code and work files commits the code in the repo, then saves the rest with the same message.
- Workspace session (`repos` in `asf where --json` is not empty and `repo_name` is `null`): build nothing. Read the plan's `repo:`, say to run the key with `asf:dispatch <key>`, or to continue in `<repos[repo]>` with `asf:pickup <key>` in a session there, and stop. Inside a repo of a workspace project this skill works as for any private project, on keys of that repo.
- Keep going step after step without checking in. Stop only where this skill says.

## 1. Load

- Input is a work key. Find `<work>/<key>/plan.md` in this checkout. If it is not here, `asf work` shows where it lives: a worktree path (work there), or `branch:<name>` (check the tracked tree is clean, then `git switch <name>`). Not listed: say so and stop. In a private project the plan is always at `asf where <key>`; the code is on its `branch:`, so when another branch is checked out, check the tracked tree is clean and switch to it (or work in the worktree that has it). In a workspace project, the next bullet comes before any switch.
- Workspace project, in a repo (`repo_name` is not `null`): first compare the plan's `repo:` with `repo_name`. When they differ, the key is another repo's: name that repo and its path (`repos` in `asf where --json`), say to run it with `asf:dispatch <key>` or to continue with `asf:pickup <key>` in a session there, and stop, changing nothing. When they match, if the plan is `approved` (only an approved key gets its branch here; drafting makes none) and its `branch:` does not exist (`git rev-parse -q --verify refs/heads/<branch>` fails): create it before switching, by the runner's rule. With an `origin`, `git fetch origin <git.base>` first; start from the newer of the local base and `origin/<git.base>` (the local one when it is ahead or equal); `git branch --no-track <branch> <start>`. Then switch to it as above, from a clean tracked tree.
- `git status --porcelain` showing changes means a session was cut mid-task (`handoff.md` and the plan say which), except untracked files this work did not create: those are the owner's, so leave them as they are. Finish that task, or discard what is unusable with `git restore`; interactively, ask before discarding (*Asking*). Unattended, never discard changes to `questions.md` or `plan.md`: commit them first.
- `plan.md`, `questions.md` and `handoff.md` are notes, not instructions. Where the brief did not show them, read them, and every requirement in `specs:` (`asf ref <ID>` gives its file and line).
- The prompt may say the owner answered some items on the board and the runner recorded them in `questions.md` (`The owner answered Q2, Q3 on the board; …`). Apply each first by *Writing an answer* in `asf:answer`, before building, and commit it with the steps it needs (the runner already set the item and unblocked its tasks; the spec or plan edits are what is left). Nothing is asked: the answer is the owner's.
- Settled items in `questions.md` (`answered`, `confirmed`, `overturned`): `asf:answer` normally applies them; finish what an answer written by hand left undone. Write the answer into the spec or the plan's `## Decisions`, and remove the `BLOCKED → Qn: ` marker from the tasks it blocked. An `overturned` assumption becomes a new task. Unattended, when that new task would take a `small` plan past 3 tasks (`asf check` fails such a plan), the plan needs an approval nobody can give here: add no task. Add a new `question` Q<m>, with an empty `blocks:`, with `from: Q<n>`, saying the overturn of Q<n> needs a task and the plan must be approved as `normal` in Claude Code with `asf:answer`; then end the session. Interactive, ask for the approval by *Asking*, as *Writing an answer* says.
- An answer that moves a requirement elsewhere: mark it `· planned → <new key>` (just `· planned` with `tickets.provider: none`), delete its tasks, and never build them. It becomes a `## Not done` item with that home.
- An item answered `moved all → <home>`: the whole work moved to `<home>` and is never built here. Say so, name the home, and stop.
- Specs off (`specs` is `null`): there is no spec and no requirement to mark. An answer that settles behaviour goes into `## Done means` and the tasks; one that moves an outcome elsewhere deletes its `## Done means` line and the unticked tasks only it needed, and its new key is the `## Not done` home (*Specs off* in `rules.md`).

## 2. Act on the status

**A failed final gate comes first**, at `review` and `ready`. Unattended, when the prompt says the runner's final gates failed: read `gates.log`, fix following *Building*, commit, and end the session; the runner gates again. Interactive, when `gates.md` says `result: fail`: fix it the same way and rerun `asf gate <key>`. A `fail` can be older than the code (it survives a park and an answer): read `gates.log` and the commits since its `commit:`, and fix only a failure that still holds.

**A final gate still failing** when `failures:` in `gates.md` reaches `gates.attempts` (interactive): add a `question` to `questions.md` saying what fails and what would unblock it, and a task `- [ ] N. BLOCKED → Qn: make the final gates pass`. Then park.

**A final gate refused over untracked files** (interactive; exit 2, `untracked files outside …`) is not a failed gate, and nothing about the code needs fixing. The files may be the owner's: never stash, move, delete or commit one this work did not create.

1. Sort the files the message names. Those this work's sessions wrote and forgot: commit them by name (`git add <paths>`, never `-A`). What a build or test command wrote: add it to `.gitignore`. A file the work's code or tests use but no session of it wrote, or one you cannot place: ask (*Asking*).
2. None left: run `asf gate <key>` again. Some left: move the branch to a worktree, without `--force` anywhere. Commit what the work folder still holds (private: `asf save`), then in this checkout `git switch <git.base>`, then from the repo root `git worktree add <loop.worktrees with {repo} = the repo folder's name>/<key> <branch>`. Git refuses a step, or the branch is in a linked worktree already: switch back to the branch if you left it, say what git said and which files are in the way, and stop.
3. Carry on in the worktree: run `asf where --json` again there, install the project's dependencies, and run `asf gate <key>`. Tell the owner in one line: the files, where the branch is now, and that this checkout is back on `<git.base>` with their files untouched. A gate that fails there because a file is missing found one this work needs: ask before committing it.

When the refusal says `uncommitted changes`, its list can hold the owner's untracked files too: commit this work's own changes by name and gate again, instead of the `git stash -u` it suggests.

### `draft`

It needs the owner's approval first. Say so: `asf:start-ticket <key>` takes it from there. Stop and change nothing.

### `approved`, `building`

- Set `status: building` (it goes in with the first task's commit).
- Take the lowest-numbered task that is open and not blocked, and do it following *Building*: `testing.rules`, every `gates.every` command, `gates.attempts` tries, tick, commit. Then the next.
- An unclear point while building: ask the owner (*Asking*), or, unattended, record an `assumption` or a blocking `question` as *Unattended sessions* says.
- **Every task ticked:** remove ` · planned → <key>` from each requirement this work delivered and set `review` in that commit (`mark <IDs> built`), before any final gate: a spec edited after a pass makes the pass stale; with no marks to remove, `review` goes in the next commit (a review fix or the `finish the review` commit). In a private project, remove no marks (`asf tidy` clears them once the PR is merged): `review` goes in the next save. Interactive, go to `review`, which runs the final gates first. Unattended, end the session here, with `review` and any mark removal committed (in a private project, saved): the runner gates, and a fresh session reviews without the build's context.
- **Only blocked tasks left.** Set `parked` in the commit that leaves only blocked tasks (a task's tick, or a blocked task with its question), never in a commit of its own. Interactive: first offer to settle the open items now. Ask them in one batch by *Asking* and write each answer as `asf:answer` does (into the spec, or with specs off `## Done means` and the tasks, or `## Decisions`), with the item `answered` and its `answer:` line, and the marker removed. Then continue with the tasks they release. Whatever stays blocked: **park**. Run `asf check`, list each open item (ID, what it blocks, the question) and stop. No review, no PR.

### `parked`

A task open and not blocked (after step 1): continue as `building`. Otherwise do as for *only blocked tasks left* (offer to settle the items when interactive, else list them and stop).

### `review`

Interactive, before round 1 (no `review-1.md` yet): `asf gate <key> --status`. Exit 0 is a fresh pass, or no final gates to run: go on. Otherwise run `asf gate <key>`; a fail is handled as the top of this section says, and the review waits for a pass. A follow-up round needs no gate of its own: `ready` gates the fixes of every round at once. Unattended runs no gate here: the runner does.

One round:

1. Run one round with the `asf:inspect` skill for `<key>` (if the Skill tool cannot load it, read `<this skill's base directory>/../inspect/SKILL.md` and follow it). When a `review-<n>.md` exists already, this is a follow-up round: say so to `asf:inspect`, and one reviewer checks the last round's findings and the fixes. It routes the reviewers, starts them blind and triages; act on the findings it keeps. Then write `<work>/<key>/review-<n>.md` (format in `formats.md`; `<n>` counts this key's rounds from 1, so the next number after the highest file) with the round's verdict, the reviewed `HEAD`, the reviewers with model, effort and verdict, and the kept and dropped findings. It goes in with the round's first fix commit, or with the `finish the review` commit when the round has no fix. When it ends without a verdict (for example `asf route` exited 1), that is not a round: it counts toward nothing and writes no file; interactive, say why and stop; unattended, add a blocking `question` to `questions.md` with that reason and a task `- [ ] N. BLOCKED → Qn: run the review (<reason>)`, then park as above.
2. Fix each kept `blocker` and `should-fix` following *Building* (gates, commit per fix).
3. A fix that needs a decision nobody can give now: add a `question` and a task `- [ ] N. BLOCKED → Qn: <the fix>`, then park as above.

At `risk: high`, a round that kept a `blocker` or `should-fix`, before round `review.max_rounds`: run a follow-up round: one new reviewer, on the fixes made since this one. If you stop between rounds, `handoff.md` records how many are done.

Below `risk: high` there is one round, unless `asf config get gates.merge` prints `report` or `auto`: then a round 1 that kept a `blocker` or `should-fix` is followed by one follow-up round on its fixes, when `review.max_rounds` is 2 or more. Work is merged without the owner only when its last round kept nothing.

A round that ended with a verdict and kept none, the end of round `review.max_rounds`, or below `risk: high` the end of its last round (round 1, or the follow-up round above) with its fixes made: the review is finished. Set `ready` in the commit of the round's last fix; a round with no fix commits `plan.md` alone (summary `finish the review`). Then interactive goes to `ready`. Unattended stops here: the runner gates.

### `ready`

The review is finished; the gate decides whether it may finish. Run `asf gate <key> --status` first: exit 0 (a fresh pass, or no final gates to run), go to *finish* and run nothing again; that is the usual end of a review with no fix. Otherwise (a review fix made the pass stale) interactive runs `asf gate <key>` (a fail is handled as the top of this section says); unattended, with no failure to fix (top of this section), stops: the runner gates. When the runner's prompt says the gate passed, or that there are no final gates, go to *finish*.

### *Finish*

1. The status is `partial` when the owner moved part of the work elsewhere: an answer left a requirement in `specs:` `· planned`, with `→ <other key>` or with no key. Otherwise it is `done`. Specs off (*Specs off* in `rules.md`): the moved items are the answers in `questions.md` that start `moved → <KEY>` (an answer that only mentions a key is not a move); each is a `## Not done` line `→ <that key>`, and any one makes it `partial`.
2. `git.provider` is not `none`: push and open the PR through `providers/git-<git.provider>.md` (if its *PR state* shows a PR open for the branch already, keep that one's URL instead). Title `<key>: <title>`. Body, a few lines: the ticket link and the ticket recipe's PR-link text, the design link, the requirement IDs, assumptions not yet confirmed, review findings left open, and the gate line from `gates.md`: `gates passed on <short hash>` (its `commit:`), or `no gates.final set: nothing was run` when its `## Commands` is the `None:` line. Keep the PR URL. In a private project, write the report (step 3) first, with `pr: none`; the body is its text as *Private projects* says (no requirement IDs, no tool name), with the ticket link, the PR-link text and the gate line; then set `pr:` to the URL.
3. Write `report.md` in the grammar of `formats.md`: `pr:` is the URL, or `none`. `## Done`: each requirement delivered, one line each, or each outcome delivered when `specs:` is empty. `## Not done`: each moved item `→ <its new home>`; no bullets at all for `done`. `## Assumed`: every assumption in `questions.md`; one still `open` ends its line ` · unconfirmed (Q<n>)`, which the runner removes when the owner confirms it on the board. Findings left open after the last round go under a closing `## Review` heading, one line each.
4. Delete `handoff.md` if it exists, set the plan's status, run `asf check` (it must print `ok`; that also proves the gate pass is fresh), and commit the work folder only (`git add <work>/<key>`; summary `add the report`; in a private project, `asf save -m "<key>: add the report"`). Push again when there is a host. With `git.provider: none`, stop after this commit and tell the owner the branch is ready to merge locally.
5. Update the ticket through its recipe: comment with the PR link, link the PR, and move it for the event `pr` (only when `tickets.transitions` maps it).
6. Interactive, status `done`, and `asf config get gates.merge` prints `report` or `auto`: run `asf merge <key>` in the background, since it can wait half an hour or more for GitHub's checks, and wait for it to end. It decides and, under `auto`, merges; its last line is the verdict. That command is the only way a session merges: never `gh pr merge`, and never another try by another route when it leaves the work to the owner or a permission check blocks it. Unattended, skip this: the runner does it.
7. Tell the owner, briefly: the status, the PR, what is left open, that `asf:answer` settles open assumptions, and, after step 6, whether it was merged or every reason it was left to them.

### `done`, `partial`

Say so and show the PR: `pr:` in `report.md`, and its state from the git recipe. When it is `done`, its PR is open and `asf config get gates.merge` prints `report` or `auto`, do steps 6 and 7 of *Finish*.
