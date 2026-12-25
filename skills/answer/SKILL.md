---
name: answer
description: Use when the user wants to clear the asf question queue ("answer the open questions", "what's blocked?", "confirm the assumptions", "clear the pile", "what did the unattended session park?"). Walks every open question and unconfirmed assumption, in every worktree and branch, up to four at a time, and writes each answer into the spec or the plan, then pushes and starts the work it freed. Also the rules for writing an answer that asf:pickup and asf:start-ticket follow.
---

# answer

Walk every open question and unconfirmed assumption until none is left. Nothing an unattended run could not settle is lost; this is where it is settled.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- Shared files are in `<this skill's base directory>/../guide/references/`: `formats.md` (questions and plan grammar), `rules.md` (*Asking*, *Upkeep changes*, *Keep going*, *Specs off*, *Private projects*), `providers/` (to create a ticket).
- Needs the owner. With `ASF_UNATTENDED=1` (`echo "$ASF_UNATTENDED"`) or an unattended prompt, change nothing and say so, except applying recorded answers (*Recorded answers*).
- Commits use `{key}: answer <Qn>`, one per answer, only the files you changed (`git add <paths>`, never `-A`).

## 1. Gather

- Run `asf questions --json`. Each entry is flat: `key` (a work key, or `specs` for `<specs>/_questions.md`), `id`, `kind`, `title` (the first line of the item only), `touches`, `blocks`, `from`, `options` (`label`, `explanation`, `recommended`; empty for an item with none), `location`, `checked_out`, `running` (a run is building the key now). Every entry is open. The order is the order to walk. The rest of the item's text and the blocked tasks' text are in the key's `questions.md` and `plan.md`: `asf where <key>` gives the folder, run in the checkout `location` names (from the project itself when it is private), and for `specs` `<specs>/_questions.md` in `location`. For merged work, first bring the base up to date (steps 1 and 2 of *Upkeep changes*), then read them from it (`git show <git.base>:<path>`).
- Also run `asf work --json` for each work's `status`, `branch`, `open`, `blocked`.
- Print one line: `<n> open · <m> assumptions to confirm` (`n` counts `question`, `m` counts `assumption`). None of either: say so and stop.
- Where each item is written, in a private project (`store` is `private`): in the home, in place, whatever the work's state. There are no copies on branches, no worktrees to add, no `chore/` or upkeep branch, and no dirty-checkout check, since the home is not the repo. Each answer is saved as it is given, `asf save -m "<key>: answer <Qn>"` (`specs: answer <Qn>` for `specs` items), and step 3 does not apply. A "whole work moves" or specs-off move is written and saved in the home the same way (*Private projects* in `rules.md`).
- Where each item is written, otherwise:
  - **Not merged:** a work whose PR is not merged (see *Merged* below), at its `location`. A `location` of `branch:<name>` is not a path. If `checked_out` is false, add a worktree before showing the item, then read and write there: `git worktree add <loop.worktrees>/<key> <branch>`, where `loop.worktrees` is `asf config get loop.worktrees` with `{repo}` set to the repo folder's name (a relative path is relative to the repo root). Commit there and leave the worktree for `asf:dispatch` and `asf:tidy`.
  - **`specs`, on an unmerged `chore/` branch** (`location` is `branch:chore/…`, or a checkout whose `git -C <location> branch --show-current` is one, and its PR is not merged): there. Add a commit on that branch; pushed, it joins that upkeep PR.
  - **Merged, or any other `specs` item:** an upkeep change on the base branch, in the current checkout (below).
- **Being built now** (`running` is true): never write in its checkout, its session is working there. Ask its items like any other, and send each answer with `asf answer <key> <Qn> "<text>"` (no text for an assumption that is kept). The run records it before its next session and goes on with what it frees; the skill applies nothing for it and commits nothing. Exit 3: the run has ended, so write the answer as for work no run holds. Exit 1: tell the owner the reason. An answer that moves work elsewhere, or that the command refuses, waits for the run to end: say so and leave the item open.
- *Merged:* the plan's status is `done` or `partial` and its PR is merged (ask `providers/git-<git.provider>.md`; with `git.provider: none`, `git branch --merged <git.base>` lists its branch).
- Before asking anything, run `git -C <location> status --porcelain --untracked-files=no` for each checked-out `location` you would write to (never one that is `running`), and `git status --porcelain --untracked-files=no` in the current checkout if any item needs an upkeep change (step 1 of *Upkeep changes*) or a switch to a `chore/` branch. Anything printed: skip that work's items (or all upkeep items), say why in one line (commit or stash there first), and continue with the rest. Never write to a dirty checkout.

## 2. Walk

An answer the request already gives ("Q1 of GH-12: refuse it") is applied without asking, first. The rest by *Asking*, in groups of up to 4 items, one `AskUserQuestion` call per group, in the order of step 1. Each item is one question:

- `header`: the position and key, for example `2/7 GH-12`, at most 12 characters (truncate the key).
- `question`: the item's text (its `title` is the first line only: read the rest in the file), the IDs it `touches:`, and what it blocks (task numbers and their text).
- Options: the item's `options` from `asf questions --json` (`label`, `explanation`, `recommended`). Each option's `label` is its label, with ` (recommended)` at the end of the recommended one, which goes first; its `description` is the explanation, so the consequence shows. The owner may always answer in "Other".
- An `assumption`: "Keep it (recommended)" and "Change it". The description of "Change it" says the new value goes in "Other".
- **Skip and stop.**
  - "Skip for now" is the last option when the item has 3 or fewer options. With 4 options there is no room: the owner skips by writing `skip` in "Other".
  - An item with no options of its own (the runner's and *Building*'s queued questions often have none) is asked with "Skip for now" and "Stop here"; the owner answers it in "Other".
  - "Stop here" (wherever it is offered), or `stop` written in "Other", ends the walk: go to step 4 after landing what is answered.
  - Esc on the picker ends the turn. Nothing is lost: every answer is already written and committed, and pushed where *Land* says (next point).
- **After each group**, before asking the next, apply and commit each answer with *Writing an answer* and step 3 (one commit per answer, an upkeep item on the upkeep branch), then, for upkeep answers, run step 4 of *Upkeep changes* as *Land* says (push, and open the upkeep PR if there is none yet). A session can end after any turn with nothing written left uncommitted, and no upkeep answer left unpushed. Switching back to the starting branch waits for the end, or for the next `asf:answer`.
- An answer that raises a follow-up item adds it with `from: Q<n>` (*Writing an answer*).
- "Move this elsewhere" needs a home: the new ticket's key from the owner, or create it through the ticket recipe's `create` when the owner says so (never otherwise). With `tickets.provider: none` there is no key, except with specs off, where the home is a new draft work folder under a slug key, committed on the base branch before the work is edited, and only from a clean checkout (*Specs off* in `rules.md`).

## Writing an answer

Self-contained: `asf:pickup` and `asf:start-ticket` follow it for an answer they take themselves. Work in the checkout where the work lives. `<key>` is the work's key; `<name>` is `git config user.name`.

1. Apply the answer:

| The answer | Do |
|---|---|
| Settles behaviour | Edit the requirement in `touches:` in the spec. A built requirement whose meaning changes is marked `· planned → <key>`. New behaviour is a new requirement: take its ID from `asf next-id <PREFIX>`, write `### <ID> <title> · planned → <key>` with WHEN/THEN lines (see `asf:spec`), add the ID to `specs:` and `## Done means`, and add a task citing it. |
| A build choice | Add one or two lines to the plan's `## Decisions`. |
| Move this elsewhere | Mark each requirement in `touches:` `· planned → <KEY>` (just `· planned` with `tickets.provider: none`). Delete each unticked task that cites only those requirements; keep the other numbers. A task that cites other IDs too, or is ticked, stays, with the moved requirement noted on it. The mark is what `asf:pickup` turns into the report's `## Not done` line: its home is `<KEY>`, or, with no key, the requirement ID itself. Write the answer as `answer: moved → <home> — <name>, <YYYY-MM-DD>`. If this would delete every task, the whole work moves instead: make the marks as an upkeep change on the base branch (a requirement that exists only on the work's branch is copied into the base spec the same way, keeping its ID if free on base, else a new one from `asf next-id` run on base); leave the work's branch and folder alone except, only if that checkout is clean, to set the item `answered` with `answer: moved all → <home> — <name>, <YYYY-MM-DD>`, strip its `BLOCKED` markers, and set the plan `parked` (a `draft` stays `draft`): it is never built here, and `asf check` fails it in any other status. Then offer to delete the work's branch (and worktree), and do it only on the owner's yes. Never leave a plan with no tasks. |
| Assumption confirmed | Nothing else: set the status. |
| Assumption overturned, work not merged | Add a task, numbered next in the plan, that does what the owner chose, citing its IDs. If the spec states the assumption, correct the requirement and mark it `· planned → <key>`. A plan in `review`, `ready`, `done` or `partial` goes back to `building`; a `small` plan that now has more than 3 tasks must become `normal`, which needs approval: show the grown plan and ask the owner by *Asking* ("Approve (recommended)" or "Leave it open"); on approve set `size: normal` and add `approved: <name>, <YYYY-MM-DD>` as the last header line; otherwise leave the item open. |
| Assumption overturned, work merged | Correct the requirement in the spec and mark it `· planned` (an upkeep change). No plan edit. |
| `specs` item | As for behaviour, in the spec the item `touches:` (an upkeep change). |

Specs off (`specs` is `null`): behaviour goes into the plan's `## Done means` and its tasks; "move this elsewhere" and an assumption overturned after the merge become new work, whose key is the home; *Specs off* in `rules.md` says how.

2. Set the item's status in its `## Q<n>` line: `answered` for a `question`; `confirmed` or `overturned` for an `assumption`. Add as its last line `answer: <text> — <name>, <YYYY-MM-DD>`.
3. In `plan.md`, change each task in the item's `blocks:` from `BLOCKED → Qn: <text>` to `<text>` (a task left blocked on a settled item fails `asf check`). A plan that is `parked` and has no `BLOCKED` task left becomes `building`, unless an item's answer is `moved all → …`: then it stays `parked`.
4. `asf check` must print `ok`; fix what it reports.

An item you add while applying the answer (a follow-up `question` or `assumption`) carries `from: Q<n>` after its `blocks:` line, naming this answer's item in the same file. An easy-to-undo choice is still an `assumption`; a choice that changes what gets built is still a blocking `question`.

## Recorded answers

The owner can answer an open question or assumption of unmerged work on the board (`asf board`); the runner writes it into `questions.md` and commits `<key>: answer <Qn>`. Such an item is settled: its status and `answer: <text> — <name>, <YYYY-MM-DD>` line are written (`kept` as the text for a confirm), its tasks unblocked. Do not ask it again. What may be left is the part of *Writing an answer* step 1: the spec or plan edits the answer implies. `asf:pickup` applies those when the runner's prompt names the answer, or you can, from a session here. Unattended sessions may apply recorded answers this way; they still ask nothing and settle nothing new. An item added while applying one carries `from: Q<n>` (*Writing an answer*). Spec-level questions (`specs`) and merged work are not answered on the board: they come here.

## 3. Land

- **Not merged:** after each answer, commit in its checkout: `<key>: answer <Qn>`, only the files changed. Step 4 pushes them.
- **`specs` on a `chore/` branch:** commit there (`specs: answer <Qn>`); checked out nowhere, switch to it for the commit and back after. Push it after every group when `git.upkeep` is `pr`.
- **Upkeep:** follow *Upkeep changes* in `rules.md`. At the first upkeep answer (unless already done in step 1), steps 1 and 2: note the current branch, switch to the base or `chore/asf-answer-<date>` branch as `git.upkeep` says. Write each upkeep answer there with *Writing an answer* and commit it as it is given: same message form; `specs` items: `specs: answer <Qn>`. A later item of a work whose branch was checked out here: switch to that branch, write and commit it, and switch back. Step 4 of *Upkeep changes* (push and PR when `git.upkeep` is `pr`) runs after every group of the walk, so a walk cut short leaves nothing unpushed; only switching back (step 5) waits for the last answer or `stop`. A work's folder is on the base branch once merged.
- Run `asf check` once more at the end.

## 4. Keep going

Follow *Keep going* in `rules.md`: push the branches, take settled drafts to approval, start what can be built. When the owner stopped the walk ("Stop here"), still do it for what was answered.

Then say briefly, besides what that section tells:

- What is still open: items skipped, items of works left alone because their checkout was dirty, and why.
- Any upkeep PR.
