---
name: inspect
description: Use when the user wants a review of code changes against the project's asf rules ("review my changes", "review PR 42", "review this branch", "review someone's work"), or when asf:pickup reaches its review step. Rates risk and surfaces when the work has no asf plan, runs the routed blind reviewers in parallel with the model and effort the config sets, triages their findings and reports them; edits, commits, pushes and posts nothing.
---

# inspect

Run one review round: pick the target and its diff, route the reviewers, start them blind, triage what they find, report it.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- Shared files are in `<this skill's base directory>/../guide/references/`: `rules.md` (*Asking*, *Rating risk*, *Unattended sessions*), `formats.md` (plan header), the `reviewer-*.md` briefs, `providers/`.
- Unattended (`echo "$ASF_UNATTENDED"` prints `1`, or the prompt says so): nothing is ever asked. Otherwise ask by *Asking*.
- **Called by `asf:pickup` with a key:** the target is the current branch and the mode is asf work for that key. Never ask, and end after triage (step 5): state the kept findings, one line each in the brief's format, then the dropped ones with their reasons, then any `skipped` or `small` surface, then the verdict. `asf:pickup` acts on the result.
- Never edit, commit, push or post anything, and never switch the person's checkout.
- `asf where` fails (no project set up here): stop and say the review needs the project's rules; `asf:setup` sets them up.

## 1. Target

- Nothing named: the current branch, reviewed in place, uncommitted changes included.
- A branch (not the current one) or a PR number or URL: a detached temporary worktree. A PR comes through the `PR head` verb of `providers/git-<git.provider>.md` (its head commit is `FETCH_HEAD`; keep the head branch name, base branch name, title, description and URL it prints). With `git.provider: none` a PR cannot be named: say so and offer to review a branch. A branch is `<branch>`, or `origin/<branch>` after `git fetch origin <branch>` when there is no local one.
- The worktree: `git worktree add --detach <loop.worktrees>/review-<n or branch>-<short hash> <ref>`, where `loop.worktrees` is `asf config get loop.worktrees` with `{repo}` set to the repo folder's name (relative to the repo root), `/` in a branch name becomes `-`, and the short hash is `git rev-parse --short <ref>`. Work there from now on.
- When the review ends, the worktree goes: `git worktree remove --force <path>`. That holds when it stops early too, for any reason.

## 2. Diff

- `<base>` is `origin/<git.base>` after `git fetch origin <git.base>` with an `origin` remote, otherwise `<git.base>`. `<mb>` is the hash `git merge-base <base> HEAD` prints, in the reviewed tree.
- Current branch: the diff command is `git diff <mb>` (the working tree, so uncommitted changes count). Untracked files (`git ls-files --others --exclude-standard`) are listed by path for the reviewers to read.
- Branch or PR: `git diff <mb> HEAD`, run in the worktree.
- **Follow-up round** (`asf:pickup` says a round of this key was done already): route with `asf route <key> --follow-up --since <mb>`. It returns one reviewer, `follow-up`, a `diff` holding only the fixes, and `previous`: the last round's `file` and reviewed `commit`. No `previous` (the branch was rebased since): a normal full round.
- The repo path the reviewers get is the reviewed tree's absolute path (the worktree's, for a branch or PR). An empty diff with no untracked files: say there is nothing to review and stop.

## 3. Mode

- The target's branch name: the current branch's name (`git branch --show-current`); the branch as named, without `origin/`; for a PR, the head branch name from the `PR head` verb (`headRefName`), never a local branch name. It is the same for a PR from a fork.
- **asf work:** a `<work>/<key>/plan.md` (`asf where <key>` gives the folder; for a committed project, look in the reviewed tree) whose `branch:` is that name. The reviewers judge against the requirement IDs in `specs:`: give each reviewer their text (ID, title, statement, WHEN/THEN lines; `asf ref <ID>` gives each file and line), not the whole spec files; or, when `specs:` is empty (always, with *Specs off* in `rules.md`), the plan's `## Done means` lines, quoted as the outcomes, and nothing else from the plan. Route with `asf route <key> --since <mb>` (step 2 for a follow-up round), run in the reviewed tree. Ask nothing.
- **Plain:** no such plan. Unattended: say the target has no asf plan and stop. Read the diff and rate it by *Rating risk*. Rate surfaces only from the base branch's `review.surfaces` (the names `asf route` would accept: the built-in `ui`, `security`, `data` and any that `git show <base>:asf.config.yaml` adds). Show the person:
  - `risk: <level>, <reason>`
  - `surfaces: <names or none>, <reason>`

  Ask the person by *Asking* whether to use these ("Use them (recommended)" or "Change them"; the change goes in "Other"). Then run `asf route --risk <level> --surfaces <a,b> --since <mb>` (no `--surfaces` for none) in the reviewed tree. The stated intent is the PR's title and description, or the commit messages `git log --format=%B <mb>..HEAD` for a branch.
- `asf route` exiting 1: say its `asf: <reason>` line and stop.

## 4. Reviewers

Start every reviewer in the route output's `reviewers` in one message of parallel Agent calls. Each Agent call passes that reviewer's `model` and `effort` from the route output. A reviewer named `fresh-eyes`, `adversarial`, `follow-up`, `security` or `data` with no `preview` starts as `subagent_type: "asf:reviewer"`, which can only read and run commands. Any other (one with a `preview`, `ui`, a project's own surface) may need tools of its own and starts as a general-purpose agent, as every reviewer does when `asf:reviewer` is not offered (a plain-skills install). Give each only:

- "Read `<brief>` and follow it";
- the route output's `diff` (a file holding the change, without work files and lockfiles), the repo path, and the `untracked` files when there are any;
- the requirements or outcomes (asf work), or the stated intent as context only (plain);
- "the testing rules are in `<rules>`" (the route output's `rules`);
- when the route output has `settled`: "The owner has settled the points in `<settled>`. Do not report a behaviour the owner chose there. Code that does not do what was settled is a finding.";
- when it has `project_rules`: "This project's own review rules are in `<project_rules>`. Where they say what is a blocker, what to check or what to skip, they come before the brief.";
- for asf work: "Report no nits." Otherwise: "Report at most five nits.";
- when the route output has `previous`, the `## Kept` lines of `previous.file`;
- "Every call re-reads all you have read so far. Read the diff once, ask for several files in one call, and keep command output short (under 100 lines).";
- for a reviewer with `preview`: the preview command and its `port`. For another branch or a PR, first ask the person once (*Asking*), before starting any preview app, whether to run one: it runs that branch's code on their machine. Declined: give no reviewer a preview command or port.
- for asf work that cites requirements, when `asf config get gates.final` lists a command, to every reviewer but `security`: "the project's gates run the whole test suite and build, so do not run either whole; run one test or a short command when you need it to confirm a finding".

No plan, hand-off, summary of the work, rating reasons, or another reviewer's output; the one exception is the kept findings a follow-up round checks.

A reviewer whose answer has no `VERDICT:` line (an error, a refusal, a cut answer) has not reviewed the change. Start it once more with the same prompt, before the clean-up below. If it returns none again, end the round without a verdict: name the reviewer and the reason, and list the findings of the others as unconfirmed.

At the end of the round, after triage and whatever the outcome, remove the folder that holds the route output's `rules` file: `rm -rf "$(dirname <rules>)"`.

## 5. Triage

Triage every finding yourself, then have the drops checked. Keep it when its scenario holds against the code and the requirement, outcome or plain correctness; drop it otherwise, with one line why. Drop too what the briefs' *Do not report* list covers, whoever reports it. Several reviewers reporting one problem make one kept finding. For asf work a nit that comes anyway is left out: neither kept nor written down. In any other review keep at most five nits over all reviewers together, the most useful ones, and leave the rest out.

**Check the drops.** You may have written this code, so a `blocker` or `should-fix` is never dropped, or regraded to `nit`, on your word alone. Start one more reviewer (`asf:reviewer`, or general-purpose when it is not offered) with the route output's `check` brief, `model` and `effort`, for all of them together. Give it what step 4 gives, without the line about nits, and the findings you want to drop as their reviewers wrote them; never your reasons. What it says `stands` is kept, and so is a finding it does not answer. What it says `falls` is dropped, with your reason and ` (checked)` after it. No such drop: start none. A finding merged into another kept one is not a drop.

The verdict is `changes requested` when a `blocker` or `should-fix` is kept, else `no blocking findings`.

## 6. Result

Standalone, tell the person:

- the kept findings grouped under `blocker`, `should-fix` and `nit`, one line each in the brief's format;
- the dropped ones, each with its reason and whether a second reviewer checked it;
- the risk, and the reviewers used with their model and effort; the surfaces in `small`, not run because the diff is small; each surface in `skipped` with a note that it is not in the base branch's `review.surfaces` (a surface added on this branch counts once merged), so it did not run;
- for a PR whose base branch differs from `git.base`, one line saying so: the diff covers everything since `git.base`;
- the verdict.

Remove the worktree (step 1). That is the end: what to send the author, or what to fix, is the person's call.
