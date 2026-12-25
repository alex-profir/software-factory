# File formats

Layout and status words are fixed so scripts can read the files. `specs/` and `work/` below stand for the folders `asf where` prints: in the repo they come from `paths` in the config (defaults: `specs`, `work`); in a project kept outside the repo they are `specs/` and `work/` in its folder in the home. Files are UTF-8; CRLF is accepted.

## Grammar

```
specs/<area>.md
  # <Area name>
  prefix: <PREFIX>
  code: <path>, <path>      optional; files and folders the area covers, from the project root
                            (workspace project: <repo>:<path>, <repo>:<path>)
  ### <PREFIX>-<NNN> <title>[ · planned[ → <KEY>]]
  ### <PREFIX>-<NNN> (removed)

work/<key>/ticket.md        only with tickets.provider: none; a tracker ticket is the same text, its title in the title field
  # <title>
  repo: <name>              workspace project only, and only in the file: the repo that holds the code
                            blank line
  Why: <one or two sentences>
                            blank line
  Done when:
  - [ ] <an outcome someone can observe, never a build step>
                            blank line, in a tracker too: without it the next line shows as part of the last checkbox
  Steps: <text>             bugs only, with Expected: and Actual:, one line or a list each
  Expected: <text>
  Actual: <text>
  Not included: <text>      this line and the next three only when there is something to say
  Open: <a point to settle when the work starts>; <another>
  Requirements: <ID>, <ID>  never in a tracker ticket of a private project
  Source: <path in the repo, or URL>
  Blocked by: <key>, <key>  or none; a tracker ticket names them the way its tracker links them (#12, PROJ-12;
                            <owner>/<name>#12 for an issue of another repo)

work/<key>/plan.md
  # <KEY> <title>
  status: <status>          header lines run from line 2 to the first blank line
  size: small|normal
  repo: <name>              workspace project only, required there: the repo that holds the code
  risk: low|medium|high     missing means medium
  surfaces: <name>, <name>  may be empty
  branch: <branch name>
  ticket: <url or none>
  design: <url>             optional
  specs: <ID>, <ID>
  approved: <name>, <YYYY-MM-DD>     absent until approved
  ## Done means / ## Tasks / ## Decisions
  <outcome>                 under ## Done means, one per line; a leading "- " is optional
  - [ ] N. <text>      - [x] N. <text>      - [ ] N. BLOCKED → Q<n>: <text>

work/<key>/questions.md
  ## Q<n> · question|assumption · open|answered|confirmed|overturned
  touches: <ID>, <ID>
  blocks: <task numbers, comma separated, may be empty>
  from: Q<n>           optional; the item in this file whose answer raised this one
  <the question, then numbered options>
  <n>. <label>[ (recommended)] — <explanation>   the label is 1-5 words, "(recommended)" comes right after it; the
                                                 explanation is optional; a line in the old form
                                                 "<n>. <text> (recommended)" is still read
  answer: <text> — <name>, <YYYY-MM-DD>      present once settled
  answer: moved → <home>[; <text>] — <name>, <YYYY-MM-DD>       part of the work moved to <home>
  answer: moved all → <home>[; <text>] — <name>, <YYYY-MM-DD>   the whole work moved; never built here

work/<key>/gates.md         written and committed by `asf gate <key>` (saved in the home outside the repo); never edited by hand
  # <KEY> gates
  result: pass|fail|none    none: gates.final is empty, so nothing was checked; the work may finish
  commit: <full hash of HEAD when the gate ran>
  base: <ref> @ <short hash>  the base branch whose gates.final ran, as resolved then
  date: <YYYY-MM-DD HH:MM>
  failures: <consecutive failed runs, 0 after a pass>
                            blank line
  ## Commands
  - pass · exit 0 · <command>
  - fail · exit 1 · <command>
  - fail · timed out after <n> min · <command>
  - fail · left files · <paths>
  None: gates.final is empty in the base config, so nothing was run.
                            the None line is the only line when gates.final is empty
work/<key>/gates.log        what each command printed, written with gates.md

work/<key>/review-<n>.md    one per review round of a key, written by asf:pickup; standalone reviews write none
  # <KEY> review round <n>
  verdict: changes requested|no blocking findings
  commit: <full hash of the HEAD that was reviewed>
  date: <YYYY-MM-DD HH:MM>
  risk: <low|medium|high>
                            blank line
  ## Reviewers
  - <name> · <model> · <effort> · <changes requested|no blocking findings|no verdict>
                            `check`, the one that looked again at findings to drop, has its own line
  ## Kept
  - <blocker|should-fix|nit> · <path:line> · <the problem>
  ## Dropped
  - <severity> · <path:line> · <the problem> — <why dropped>[ (checked)]

work/<key>/report.md        (moved to work/done/<key>.md by tidy)
  # <KEY> <title>
  status: done|partial
  specs: <ID>, <ID>
  pr: <url or none>
  ## Done / ## Not done / ## Assumed
  ## Review                 optional, last: findings still open after review.max_rounds
  - <text>                  every "Not done" bullet ends with "→ <KEY or ID>"
                            an "Assumed" bullet for an assumption still open ends with " · unconfirmed (Q<n>)"
```

- Requirement IDs are `<PREFIX>-<NNN>`: PREFIX is `[A-Z][A-Z0-9]{1,9}`, NNN at least three digits. An ID is never reused or renumbered; a removed requirement keeps its tombstone heading. `asf next-id <PREFIX>` counts tombstones.
- `·` is U+00B7 and `→` is U+2192, each with a space on both sides. `specs/_*.md` (for example `_questions.md`) holds no requirements and is skipped.
- `<key>` is the ticket key (`PROJ-123`), or a short slug with no ticket provider. A ticket key has the same shape as an ID; it is a key only in the `# <KEY>` line, the folder name and `→ <KEY>`.
- A spec's `code:` names the code and tests `asf:sync` compares it with; `asf check` reports each listed path that does not exist. Paths stay inside the project and are relative to its root. In a workspace project every entry is `<repo>:<path>` (`code: api:src/media/, web:src/services/file.service.ts`), the path relative to that repo's root, and `asf check` reports an entry with no repo name or an unknown one. A plan in a workspace project has a `repo:` line naming a repo of the project; `asf check` reports a plan without it. An empty `code:` means the area has no code yet. A spec without the line is valid; `asf:sync` asks for it once.
- On the main branch (outside the repo: in the home's one copy, where `asf tidy` clears the mark once the PR is merged), a requirement without `· planned` is built. `→ <KEY>` names the work that will build it.
- `specs:` may be empty, for work that changes no behaviour (the project skeleton). Then `## Done means` lists outcomes, one per line, and `## Done` in the report lists those delivered.
- **Specs off** (`specs.enabled: false`; `specs` is `null` in `asf where --json`): there is no `specs/` folder and there are no requirement IDs. Every plan and report has an empty `specs:` line, and every plan's `## Done means` lists its outcomes, one per line. `asf check` fails a plan with an ID on its `specs:` line or nothing under `## Done means`. A "Not done" item's home is the key of the new work it moved to. *Specs off* in `rules.md` has the rest.

A work folder with a `ticket.md` and no `plan.md` is a ticket nobody has started. `asf work` and the board do not list it; `asf:create-ticket` with no input does.

## Worked examples

`work/email-a-receipt/ticket.md`:

```markdown
# Email a receipt on payment

Why: customers ask support for proof of payment.

Done when:
- [ ] a paid invoice sends a receipt to the customer
- [ ] a failed payment sends nothing

Not included: receipts for refunds
Open: should the receipt list the VAT number?
Requirements: BILL-006, BILL-007
Blocked by: none
```

`specs/auth.md`:

```markdown
# Auth
prefix: AUTH
code: src/auth/, tests/auth/

One paragraph on what this area is for.

## Password reset

### AUTH-012 Reset by email link
A user who asks for a reset gets a single-use link by email.
- WHEN the link is older than 30 minutes THEN it is refused.

### AUTH-013 Reset by SMS · planned → PROJ-124
A user may ask for the code by SMS instead.

### AUTH-014 (removed)
```

`work/PROJ-123/plan.md`:

```markdown
# PROJ-123 Password reset
status: building
size: normal
risk: medium
surfaces: security
branch: feat/PROJ-123-reset
ticket: https://example.atlassian.net/browse/PROJ-123
specs: AUTH-012, AUTH-013
approved: Alex, 2026-11-17

## Done means
- AUTH-012 works as specified
- AUTH-013 works as specified

## Tasks
- [x] 1. Reset token model and expiry (AUTH-012)
- [ ] 2. Email link endpoint (AUTH-012)
- [ ] 3. BLOCKED → Q2: SMS sending (AUTH-013)

## Decisions
Only when there was a real choice. One or two lines each.
```

`work/PROJ-123/questions.md`:

```markdown
## Q2 · question · open
touches: AUTH-013
blocks: 3
Which SMS provider should the reset code go through?
1. Provider A (recommended) — cheapest, needs an account
2. Provider B — no account, per-message fee

## Q3 · assumption · confirmed
touches: AUTH-012
blocks:
The reset link expires after 30 minutes; the spec did not say.
answer: yes, keep 30 — Alex, 2026-11-17

## Q4 · assumption · open
touches: AUTH-012
blocks:
The reset mail is plain text; the spec did not say.
```

`work/PROJ-123/report.md`:

```markdown
# PROJ-123 Password reset
status: partial
specs: AUTH-012, AUTH-013
pr: https://github.com/example/app/pull/45

## Done
- AUTH-012 reset by email link

## Not done
- AUTH-013 reset by SMS (no SMS provider yet) → PROJ-124

## Assumed
- link expires after 30 min (spec did not say) → added to AUTH-012
- reset mail is plain text (spec did not say) · unconfirmed (Q4)
```

Every "Not done" item names where it went: another ticket, or a requirement left `planned`; with specs off, another ticket or a new draft work folder's key. A report with a "Not done" item that has no home is invalid.

A `## Review` section, last and only when needed, lists review findings still open after `review.max_rounds`, one line each (severity, `path:line`, the problem). It does not affect `done` or `partial`.

## Status words

| Status | Meaning | Set by |
|---|---|---|
| `draft` | the spec changes and plan are being written | `asf:start-ticket` |
| `approved` | the owner approved the draft; it may be built | the owner, through the skill |
| `building` | sessions are working through the tasks | the first build session |
| `parked` | every task that can be done is done; the rest wait on open questions. No review, no PR | the session that runs out of unblocked tasks |
| `review` | every task ticked; the final gates run, then the reviewers | the build session |
| `ready` | review finished; a fresh gate pass lets it finish, and the gate runs again only when a fix made the pass stale | the review session |
| `done` | gate passed on the code, report written, PR open, everything in "Done means" delivered | the finishing session |
| `partial` | as `done`, but the owner moved part of the work elsewhere | the finishing session |

- `done` and `partial` mean "PR open". Whether it is merged is asked of the git host, never written to a file.
- `partial` only happens by the owner's choice: answering a question with "move this to another ticket" takes the requirement (with specs off, the outcome) out of this work. An unattended session never opens a partial PR on its own; it parks.
- Sizes: `small` or `normal`.
- Question kinds: `question` or `assumption`. Question status: `open` (waiting), `answered`, `confirmed` (an assumption the owner kept), `overturned` (an assumption the owner reversed).
