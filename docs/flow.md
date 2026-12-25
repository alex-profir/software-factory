# The full flow

One piece of work goes from a request to one merged pull request in four phases. The [README](../README.md#how-it-works) has the short version.

## 1. Start and plan

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/flow-start-dark.png">
  <img alt="A spec, a ticket or plain words lead to a plan, then questions, then the approval of the owner" src="images/flow-start-light.png">
</picture>

Work starts with `asf:start-ticket`, from any one of these:

- **A spec.** `asf:spec` writes the requirements for an area of the product, each with an ID. Say "build AUTH-013" to build one.
- **A ticket** from GitHub or Jira, or one written with `asf:create-ticket`. That skill also splits a large spec into several tickets, each the size of one PR.
- **Plain words,** such as "add a dark mode".

Neither a spec nor a ticket is needed first. If the project has a ticket tracker and you start without a ticket, it asks whether you want one.

**Plan.** On a new branch, it writes the change to the spec and a `plan.md` with the tasks, the risk and the reasons for it. With [specs off](setup.md#specs-on-or-off), the plan's *Done means* list takes the place of the spec.

**Questions.** What is unclear is asked in one batch. A choice that is easy to undo is not asked: it is recorded as an assumption for you to confirm. What cannot be settled yet waits on [the board](board.md), or for `asf:answer`, also while the work is being built. Once you have answered, `asf:answer` pushes and starts the work it freed; say "just record it" to hold that back.

**Approval.** You see the spec change, the tasks, the risk and the assumptions on one screen, and nothing is built until you approve. Your approval starts the build. Small work skips this by default: at most 3 tasks, no open questions and no new requirements. Set `gates.approval: always` to approve that too.

## 2. Build

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/flow-build-dark.png">
  <img alt="The build goes task by task, and hands off to a fresh session when the context budget is reached" src="images/flow-build-light.png">
</picture>

The tasks are built one at a time, and the project's own quick checks (`gates.every` in the config) run after each.

When a session has used its context budget, it writes what the next one needs to know in `handoff.md` and stops. A fresh session continues from the files, not from a long conversation.

You can drive this yourself and resume with `asf:pickup`, or hand approved work to `asf:dispatch`, which [builds it unattended](unattended-runs.md). A question that comes up during an unattended run stops the tasks that depend on it until you answer.

## 3. Review

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/flow-review-dark.png">
  <img alt="The review loop: rate the risk, route the reviewers, a blind round 1, triage and fixes, and at high risk a round 2 that checks the fixes" src="images/flow-review-light.png">
</picture>

`asf:inspect` runs the review. The reviewers are blind: they see the change, the requirements and what you already settled, never the plan or the author's reasoning. A project can add its own rules for them, in a file named by `review.rules`: what is a blocker there, what to always check and what to skip. They read the base branch's copy, so a change cannot loosen its own review.

1. **Rate the risk.** It is high only when the change itself does something on a fixed list: access, secrets, money, stored data, hostile input, a contract with outside code, or concurrency.
2. **Route.** The risk, and what the change touches, decide which reviewers run, and with which model and effort.
3. **Round 1.** One general reviewer: *fresh-eyes*, or *adversarial* at high risk. The *ui*, *security* and *data* reviewers join when the change touches their area; a small change gets no *ui* reviewer.
4. **Triage and fix.** Real findings are fixed. The others are dropped, each with a reason on record. The session that fixes may have written the code, so it cannot drop a blocker or a should-fix alone: a fresh reviewer has to agree.
5. **Round 2, at high risk, or in a project that lets work [merge by itself](#merging).** If round 1 led to fixes, one reviewer checks those fixes.

Whatever is still open at the end goes in the report.

## 4. Ship

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/flow-ship-dark.png">
  <img alt="The final gates, then the report and pull request, the merge, tidy and the daily sync" src="images/flow-ship-light.png">
</picture>

**Final gates.** `asf gate` runs the project's full checks (`gates.final`). Their exit codes decide, not an agent's opinion. They run when the last task is done, before the review, and again only if the review led to a fix: a pass counts as long as nothing outside the work folder has changed since. An unattended run uses the list of checks as it was on the base branch when the run began, so an agent cannot swap it. The checks run the branch's own scripts and tests, though, so a weakened test is for the review to catch, and for you. A command that runs longer than `gates.timeout_min` (30 minutes by default) is stopped and counts as failed. If one fails, the problem is fixed and they run again. After a set number of tries (`gates.attempts`), it becomes a question for you. With `gates.final` empty, nothing is checked: the work can still finish, and the gate record says `none`, not `pass`.

**Report and PR.** It writes a report of what was done, what was not and what was assumed, then pushes and opens the PR, linked to the ticket if there is one. The agent does this step, and its instructions are to wait for a gate that passed. The runner checks afterwards: work that ends without a fresh pass is reported as failed, even if its PR is open.

<a id="merging"></a>**The merge.** You merge, unless the project says otherwise in `gates.merge`:

- `person` (the default): nothing is looked at, and you merge.
- `report`: finished work gets a verdict, *would merge* or *left to the owner* with every reason, and you merge. Use it to see how the check does before you trust it.
- `auto`: work with a *merge* verdict is merged. The rest is left to you.

The verdict is *merge* only when all of these hold:

- The risk is low or medium. The plan's rating and a new one both count, and the higher wins. The new one comes from a fresh session that can only read, sees the finished diff, is not shown the plan and does not take instructions from the branch's `CLAUDE.md`. High-risk work is always yours to merge.
- The last review round kept no blocker or should-fix, and no code changed after it.
- The final gates passed on this code, with at least one command run.
- The PR goes into `git.base`, holds exactly the commit that was checked, has no conflict, and has at least one GitHub check. All of them passed, within 30 minutes.
- The branch has the newest base. If the base moved, it is brought in, and the gates and GitHub's checks run again, at most twice.
- The base's own checks are not failing or still running, so one bad merge stops the next. A base with a merge queue is left to you.
- No question or assumption is open.
- The change touches no CI definition, `CODEOWNERS`, factory config or `.claude/` folder, no SQL file, nothing in a folder named `migrations`, `migration`, `migrate` or `alembic`, and none of the project's own `gates.owner_paths`. If your migrations live elsewhere, list them there.

Whatever cannot be read counts as a reason to leave it to you. The merge names the commit that was checked, so a commit pushed in between stops it. It squashes when the repo allows that, and never bypasses GitHub's rules. The setting counts only as it stands on the base branch, so a change cannot switch it on for itself.

`asf merge <key>` decides on one piece of work, `asf merge <key> --dry-run` tells you the verdict without changing anything, and `asf merge --summary` lists past verdicts beside what became of each PR.

Know these limits before you set `auto`:

- If merging to your base branch deploys, `auto` deploys.
- The review record is written by the session that ran the review, and the check trusts it. When you drive the work yourself, it also trusts the gate record in the work folder; an unattended run uses the runner's own gate result instead.
- The gates and GitHub's checks run the branch's own tests, so they prove no more than those tests do. A check that runs only after the merge is seen only by the next piece of work.
- Where nothing in the repo requires checks, GitHub would merge without them; the factory waits for the ones it can see on the PR.

**After the merge.** `asf:tidy` lists the branches, worktrees and work folders that are no longer needed, and removes them once you agree. `asf:sync`, meant to be run daily, compares the specs with the code and corrects the specs. It never edits code.
