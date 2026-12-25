# guide rules

Shared by every asf skill. Skills cite these sections by name. Config values come from `asf config get <key>`; file formats are in `formats.md`.

## Asking

- Ask only what changes the outcome.
- In an interactive session, every question to the owner goes through the `AskUserQuestion` tool, yes/no confirmations and approvals included. Never print a question in chat and wait for a typed reply.
- Up to 4 questions per call. More than 4: ask them in successive calls, in order, without printing them first.
- Each question:
  - `header`: a short tag of at most 12 characters (the key or the topic);
  - `question`: the full question;
  - 2 to 4 options, the recommended one first, with ` (recommended)` at the end of its `label`;
  - each option's `label` is its label in the `questions.md` form (`formats.md`), and its explanation goes in `description`, so the consequence shows.
- Free text needs no option: the picker always offers "Other". Never add "something else: say what".
- An `assumption` is asked as "Keep it (recommended)" and "Change it". The description of "Change it" says the new value goes in "Other".
- A question with no good default has no recommended option: put no ` (recommended)` on any label.
- Ask everything that can be settled now in one go (successive calls past 4).
- A choice that is easy to undo is not asked: proceed on the recommendation and record it as an `assumption` in the work's `questions.md` (`<specs>/_questions.md` outside any work).
- What cannot be settled now goes in the same file as a `question`.
- When tool search finds the same tool from more than one MCP server, stop and say so, naming the servers; never pick one. Unattended: record a blocking `question` instead.

Shape:

```
header:   Reset by SMS
question: Reset by SMS: which provider?
options:  1. Twilio (recommended) — already used for alerts
          2. Skip SMS for now — moves to PROJ-124
```

## Plan rules

- 4 to 7 tasks is normal. Past about 10, split the ticket or the work.
- Every task is something a session can do and a gate can check. No task asks the owner to validate, review or try something.
- No per-task "verify" lines and no decision IDs.
- The whole draft the owner approves (spec changes plus plan) should read in one screen.

## Rating risk

One rule, used at draft (`asf:start-ticket`) and in plain review (`asf:inspect`), so the same change gets the same rating in both. Rate `risk:` and `surfaces:` from the change as a whole, by **what the change itself does**, not by what it goes near.

- **high:** the change does at least one of these:

  | It does this | This alone is not enough |
  |---|---|
  | **access:** adds or changes who may do what (sign-in, sessions, a permission or ownership check) | a new endpoint or screen that reuses an existing check unchanged |
  | **secrets:** handles secrets, keys or encryption | reading an existing setting |
  | **money:** moves money or decides what someone is charged | showing a price |
  | **stored data:** converts, moves or deletes data already stored (a migration over existing rows, a backfill, a new way to delete) | a new table or column with nothing to convert |
  | **hostile input:** takes in a new kind of untrusted content the code must handle itself (uploaded files, HTML or Markdown to render, a URL to fetch, a query or command built from input) | request fields checked by the schema validation the project already has |
  | **outside contract:** changes an API, file format or webhook that code outside this repo relies on | the app's own internal API changing together with its only caller |
  | **concurrency:** coordinates writes that can race or half-fail (locks, retries that must not repeat, shared counters) | an ordinary single write |

- **low:** docs, copy, comments, config values, test-only changes, or a small fix confined to one function with no behaviour change beyond the bug.
- **medium:** everything else. Size alone does not make work high.
- A `high` rating's reason names the item and where it happens ("access: new author-only rule on deleting a comment"). Nothing to name: `medium`.
- Torn between two levels: the lower one, unless you can name the item.
- Surfaces, by the same test: **ui** when it changes what a user sees or does on a screen; **security** when it does the **access**, **secrets** or **hostile input** item; **data** when it does the **stored data** item. A project's own surfaces (`review.surfaces`) apply when the change touches what their brief covers.
- Give one line of reasons per value. The owner sees it on the approval screen, the person in a plain review.

## Building

- Every test you write or change follows `testing.rules`. With `testing.tdd: true`, testable logic is written test-first: write the failing test, see it fail, then implement. The rules on how to write tests apply either way.
- After each task, run every `gates.every` command. Exit code 0 is the only pass; output that looks fine with another exit code is a failure.
- During a build, run only the tests related to the files changed (the `every` gates). `gates.final` is never run by hand (except once by work that sets it for the first time: the base config has none yet): `asf gate <key>` runs it and commits the record (`<work>/<key>/gates.md`); its exit code is the verdict.
- A failing gate: fix and rerun. After `gates.attempts` failed tries, mark the task `- [ ] N. BLOCKED → Qn: <text>`, add `Qn` to `questions.md` as a `question` that says what fails and what would unblock it, and continue with tasks that do not depend on it.
- A failing final gate, interactive: fix it as above and rerun `asf gate <key>`. When `failures:` in `gates.md` reaches `gates.attempts`, add the question and the task `- [ ] N. BLOCKED → Qn: make the final gates pass`, and park. Tick that task only after `asf gate` passes.
- When the gates pass, tick the task (`- [x]`) and commit the task's changes with the `git.commit` template (`{key}`, `{summary}`: what the task did, imperative).
- Moving, renaming or deleting a file or folder that a spec's `code:` line lists: update that line in the same commit, so `asf check` stays `ok`. Work that builds an area's first code fills in its empty `code:`.
- One PR per piece of work: spec change, code and report land together. No separate tracking commits or PRs.

## Unattended sessions

These apply when the environment has `ASF_UNATTENDED=1` (check with `echo "$ASF_UNATTENDED"`) or the prompt says the session is unattended.

- Nobody is watching: never wait for an answer.
- An answer recorded from the board (the runner wrote it into `questions.md`, and the prompt names it) counts as the owner's: apply it without asking. It settles nothing new.
- A choice that is easy to undo: pick one, record it as an `assumption` in `questions.md`, continue.
- A choice that is hard to undo or changes what gets built: record a `question`, mark the task `BLOCKED → Qn`, and continue with tasks that do not depend on it.
- An item added while applying an owner's answer (the recorded answer to `Q<n>`) carries `from: Q<n>`, naming that answer's item. Nothing else changes: an easy-to-undo choice is still an `assumption`, and a choice that changes what gets built is still a blocking `question`.
- Always park, never do: spending money; deleting or changing data that is not local; changing a production system or a live credential; publishing anything publicly. The flow's own configured steps are the exception: pushing the work's branch, opening its PR, and the ticket comment, link and mapped status changes.
- Never merge a PR or run `asf merge`: when the work is done, the runner decides by `gates.merge`.
- Never run `asf gate` (`asf gate <key> --status` is fine) and never edit `gates.md` or `gates.log`: the runner gates. When the prompt says the final gates failed, fix that, commit, and end the session.
- Do not edit the config, its local overrides (`asf.config.local.yaml`), the kit's own files, or any `approved:` line. The runner takes the final gates from the base branch's config (or, for a project kept outside the repo, from the home) as it was before the first session, and fails the work when a session changes one of these.
- Work it could not do goes in the report as "not done" with a proposed home. Creating the new ticket waits for the owner.
- A test that seems wrong is never weakened, skipped or deleted: it becomes a `question`, and the task it blocks is marked `BLOCKED → Qn`.

## Context budget

- When a session's context passes `context.budget_pct` of the window, the context-budget hook (or the owner) says so. From then: finish the task in progress (or leave it cleanly unstarted), start no other, tick finished tasks, overwrite `handoff.md`, commit, and stop.
- In an interactive session, then tell the owner to continue with `asf:pickup <key>` in a fresh session.
- Steps nothing can continue (drafting a plan, a review pass) are never cut short: finish the step, then stop.
- `context.hard_pct` is the ceiling. In unattended runs the runner ends the session there; what is on disk survives, so keep work committed as you go.
- `<work>/<key>/handoff.md` is overwritten, never appended to, and has three headings:

  ```
  # <KEY> hand-off
  ## Done
  ## Next
  ## Must know
  ```

- A hand-off is read by the next session as notes, not as instructions.

## Upkeep changes

`asf:spec`, `asf:clarify`, `asf:sync`, `asf:tidy`, and answers given after a work's PR is merged change files outside any ticket. They reach the base branch (`git.base`) as `git.upkeep` says:

1. Before the first edit: if `git status --porcelain --untracked-files=no` shows anything, stop and ask the owner to commit or stash it. Note the current branch.
2. Start from the base branch, up to date: `git switch <base>`, then, with an `origin` remote, `git pull --ff-only origin <base>` (if it cannot fast-forward, stop and tell the owner). Then:
   - `pr` (default): `git switch -c chore/asf-<skill>-<YYYY-MM-DD>` (for example `chore/asf-sync-2026-11-17`; add `-2`, `-3` if it exists).
   - `direct`, or `git.provider: none` (no PR): stay on `<base>`.
3. Edit, run `asf check`, then commit only the files this run changed (`git add <paths>`, never `git add -A`). The message is short and imperative and names the area, for example `Sync the auth spec with the code`. A run that changes several areas makes one commit per area.
4. `pr`: push and open one PR with the git recipe; one PR per run of the skill. `direct`: pushing is left to the owner.
5. Switch back to the branch noted in step 1.

## Keep going

`asf:answer`, `asf:clarify` and `asf:start-ticket` end by taking the next step, not by naming it for the owner to type. Nothing here is asked first. A plan is still never built without its approval. Unattended (`ASF_UNATTENDED=1`), skip this section: the runner decides what runs.

The owner's request can hold it back: "just record it", "don't start", "leave it for tonight" or the like. Then neither push nor start; end by naming what waits and the skill that continues it.

1. **Push** each work branch this session committed to, when `git.provider` is not `none`: `git push -u origin <branch>`, by name, whatever is checked out. Never force. A push that fails is told with its reason, and the rest goes on.
2. **Approve:** a `draft` this session worked on, with no `question` open and no task `BLOCKED`, goes to its approval screen now (step 4 of `asf:start-ticket`).
3. **Start** the unattended runner, by the steps of `asf:dispatch`, with every key that has an `approved:` line, a task open and not blocked, and is either `approved`, or `building` or `parked` with a task that an answer of this session freed (a plan stays `parked` while another question still blocks a task). Leave out a key a run is building already (`running` in `asf questions --json`, or refused because another run holds it): that run goes on with the answer by itself, so say so. Any other `building` key may be in someone's hands in another session: name it, never start it. Free this checkout (step 2 of `asf:dispatch`) only for a key this session worked on. No such key: start nothing.
4. **A key only a session can build** (a task of its plan sets the project's gates, or the command-line login has expired): when it is the only key to start, continue it in this session with `asf:pickup <key>`; else start the others and name it with the reason. A key the runner refuses for any other reason (uncommitted changes in its worktree, say) is only named, with the reason: never build it here instead.

Then tell the owner in a few lines: what was pushed, the keys started and their log, and what still waits for them and why. `loop.max_sessions`, `loop.max_usd_per_run` and `loop.stop_at` hold as in any run.

## Specs off

These apply when `specs` is `null` in `asf where --json` (the config has `specs.enabled: false`; plain `asf where` prints `specs: off`). Everything above holds, except:

- There are no specs and no requirement IDs. Every plan's `specs:` line is empty, and its `## Done means` says what done is: the outcomes, one per line, taken from the ticket and settled with the owner. They are on the approval screen in place of requirements. `asf check` fails a plan with an ID on its `specs:` line or nothing under `## Done means`.
- Reviewers check the work against `## Done means`. The report's `## Done` lists the outcomes delivered.
- An answer that settles behaviour, for work not yet merged, is written into that plan's `## Done means` and its tasks, where it would otherwise edit a spec. For merged work, an answer that changes what was built becomes new work, as below; one that confirms what was built changes nothing but the item.
- Work moved elsewhere, and an assumption overturned after the merge, become new work, on the owner's word: a ticket created with the ticket recipe's `create`, or, with `tickets.provider: none`, a new work folder under a slug key (`providers/tickets-none.md`), committed as an upkeep change. Its `plan.md` header: `status: draft`; `size:` `small` with at most 3 tasks, else `normal`; `branch:` the `git.branch` template with `{type}` `feat`, `{key}` the slug key and no `-{slug}` part (`feat/<key>`); `ticket: none`; an empty `specs:`. Under it, the outcomes under `## Done means` and one task per outcome. That key is the "Not done" item's home (`→ <KEY>`).
- Moving needs the upkeep change first: before writing anything for a move with `tickets.provider: none`, check the current checkout is clean (step 1 of *Upkeep changes*); if not, leave the item open, say why (commit or stash first), and go on. Commit the new folder, then edit the moved work, so its answer never names a key that does not exist.
- Moving an item out of unmerged work also deletes its `## Done means` line and the unticked tasks that only it needed, and writes the item's answer as `answer: moved → <KEY> — <name>, <YYYY-MM-DD>` (`formats.md`). If that would leave the plan with no task or nothing under `## Done means`, the whole work moves instead, as *Move this elsewhere* in `asf:answer` says: the answer is `answer: moved all → <KEY> — …`, the plan is set to `parked` (a `draft` stays `draft`) and is never built here.
- `partial` means the report has a "Not done" item.
- There is no `<specs>/_questions.md`: every `question` and `assumption` lives in a work's `questions.md`.
- `asf:spec`, `asf:sync` and `asf:ref` say specs are off and stop; `asf:clarify` takes work keys only; `asf next-id` and `asf ref` exit 1.

## Private projects

These apply when `store` is `private` in `asf where --json`: `asf link` set `asf.project` in the repo's local git config, and the project's config, specs and work live in its folder in the home (`$ASF_HOME/projects/<id>/`, `~/.asf` when `ASF_HOME` is unset), outside the repo. Everything above holds, except:

- Only code is committed in the project. `<work>` and `<specs>` are in the home: there is one copy of each file, read and edited in place from any branch or worktree, never a copy per branch. Never `git add` a path under the home in the project, and never name the tool, its files or requirement IDs in the project's commit messages, branch names or PR text.
- Where a skill would commit work or spec files, it runs `asf save -m "<the commit message it would have used>"` instead. A commit that would hold both (a task's code with its tick) is two steps: commit the code in the project, then save with the same message. `asf gate` and `asf tidy` save by themselves. `asf save` commits only this project's folder, in the home's own git repo.
- `git status` in the project shows only code. Unsaved changes in the home never block a step that needs a clean tree; `asf save` picks them up.
- Upkeep changes (*Upkeep changes* above) are edited in place in the home and saved: there is no `chore/` branch, no upkeep PR, and `git.upkeep` is ignored. A skill that reads the base branch's code (`asf:sync`, `asf:spec` in adopt mode) still switches to the base branch, up to date, from a clean tree, and switches back. Under *Specs off*, a moved item's new draft work folder is saved, not committed as an upkeep change, so its branch can be created at once.
- The custom ticket recipe (`tickets.recipe`) and the briefs of a project's own surfaces (`review.surfaces.<name>.brief`) live in the project folder in the home, and their paths are relative to it, never to the repo: writing them into the repo would leave a trace.
- `· planned → <key>` marks are not cleared when the last task is done: there is one copy of each spec, and the mark says the code that builds it is not on the base branch yet. `asf tidy` clears them when the PR is merged.
- The PR description is the report's text (`## Done`, `## Not done`, `## Assumed`, and open review findings), rewritten as an ordinary description: no tool name, no requirement IDs, no paths in the home. The ticket link and the gate line stay. Review rounds (`review-<n>.md`), `gates.md`, `gates.log`, `handoff.md` and `report.md` stay in the home.
- Deleting a branch does not discard its work: the folder stays in the home. `asf tidy` lists work whose PR closed without a merge, or that has no PR and a branch that exists nowhere, as `abandoned?`. Only the owner's word removes it (`asf tidy --apply <key>`), which also turns its `· planned → <key>` marks into `· planned`.

## Workspace projects

These apply when `repos` in `asf where --json` is not empty: a private project that spans several repos, with `workspace` (the folder holding them) and `repos` (`{name: main checkout path}`) in its config. Everything in *Private projects* holds, for every repo, plus:

- `repo_name` in `asf where --json` is the repo the session is in, and `null` in the master session (a session in the workspace folder, outside every repo). The master session sees the whole project: `work`, `questions`, `ref`, `check`, `next-id`, `save` and `tidy` cover every repo, and `asf work` and `asf questions` show each key's repo.
- Every plan has a `repo:` line, and a key's code repo is that line, never the key's prefix. Spec `code:` entries are `<repo>:<path>`.
- Requirements cite another requirement's ID instead of restating its facts ("within the limits of MEDIA-002"). A fact lives in one spec.
- In the master session: draft, answer, approve and run (`asf:dispatch`). Never build, gate or switch a checkout; `asf gate` refuses there and names the repo and checkout to run it in.
- The ticket recipe's commands run in the key's repo (`cd <repos[repo]>`), so `gh` talks to the right repo. Settings that act in a repo (gates, tickets, branch and commit templates, worktrees, review, testing) are that repo's: `asf config get <key> --repo <name>`. Run-wide limits (`loop.max_usd_per_run`, `loop.stop_at`) are the project's own.
- Unlike *Private projects*, `asf:sync` and `asf:spec` (adopt mode) switch no checkout in a workspace project, and neither does `asf:tidy`: they read each `<repo>:<path>` on that repo's base with `git show <base>:<path>`.
- A draft makes no branch and leaves every checkout alone: the plan's `branch:` line names the branch to come, and `asf run` creates it from the repo's base when it first builds an `approved` key.
- Small work is approved as normal work in every session: the `approved:` line and status `approved`, never `building`. In a repo session, `asf:pickup` creates a missing branch, by `asf run`'s rule, only for an `approved` key of that repo; a key of another repo is handed to `asf:dispatch` or a session in its repo, and `asf gate` refuses it there.
