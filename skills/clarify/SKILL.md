---
name: clarify
description: Use when, in a project set up with asf, the user wants a spec or a plan checked for ambiguity, gaps or contradictions ("is this spec clear?", "find ambiguity in the auth spec", "review this plan for gaps", "clarify PROJ-123", "what's unclear in AUTH-012?"). Takes a spec file, a requirement ID or a work key; reports at most five issues, asks them now or queues them as questions.
---

# clarify

Find what is unclear in a spec or a plan, and get it settled or queued.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- Shared files are in `<this skill's base directory>/../guide/references/`: `formats.md` (grammar, `questions.md` format), `rules.md` (follow *Asking*, *Upkeep changes* and *Keep going*; *Specs off*, *Private projects*).
- Specs off (`specs` is `null` in `asf where --json`): plans only. A spec file, area or requirement ID as the target: say specs are off for this project and stop. For a work key, look for outcomes under `## Done means` instead of requirements, and write answers into `## Done means` and the tasks.

## 1. Start clean

Before any read or edit, do steps 1 and 2 of *Upkeep changes* in `rules.md`: stop and ask if the tracked tree is dirty, then switch to the base or `chore/` branch as `git.upkeep` says (`asf config get git.upkeep`, `asf config get git.base`). Steps 3 to 5 come at the end.

Exception: a work key not yet merged keeps its folder on its own branch. Go to the checkout or worktree that has that branch (`asf work` shows it), check its tree is clean, and stay there; edits are part of that work and step 6 commits them on that branch with no PR.

In a private project (`store` is `private`), skip both: every spec and work file is in the home, edited in place from any branch, and step 6 saves (*Private projects* in `rules.md`).

## 2. Find the target

- A spec file or area name: read `<specs>/<area>.md`.
- A requirement ID: run `asf ref <ID>`, then read its spec; if it is `· planned → <KEY>`, read that work's plan too.
- A work key: read `<work>/<key>/plan.md`, `questions.md` and every spec in its `specs:` line. `asf work` shows where it lives if the folder is not in this checkout.
- Anything else: ask which one (*Asking*).

## 3. Look for

- Two requirements that contradict.
- A requirement with no observable outcome.
- A term used but not defined.
- Missing failure or boundary behaviour (empty, too large, not allowed, already done, interrupted).
- A plan task that cites no requirement.
- A `## Done means` line that no task delivers.

Skip what an open item in `questions.md` or `<specs>/_questions.md` already covers (`asf questions` lists them). Never rewrite requirements for style or wording.

## 4. Report at most five

Keep the five that would change what gets built. Show each in one or two lines: where it is (`path:line`, the IDs), what is unclear. When more than five would, say how many you left out. If nothing matters, say the target is clear and stop; do not invent findings.

## 5. Settle or queue

- **Owner in the session:** ask them by *Asking*: one picker call per 4 issues, 2 to 4 options each, the consequence in each description. Write each answer into the spec as behaviour, into the plan for a plan finding. Added behaviour is a new `· planned` requirement, its ID from `asf next-id` (write each heading into the file before asking for the next ID). A built requirement's meaning is never changed silently: changing it makes it `· planned`, and the edit is shown to the owner. An easy-to-undo choice is not asked: write the recommendation and record it as an `assumption` item.
- **Otherwise** (unattended, or the owner is not answering): append each as a `question` item. The file is the work's `questions.md` when the target is a work key, else `<specs>/_questions.md`; create it if missing. Use the `questions.md` format of `formats.md`: `touches:` the IDs concerned, `blocks:` the task numbers it holds up (empty for specs), status `open`, then the question and numbered options in the label form of `formats.md` (`<n>. <label> (recommended) — <explanation>`), none recommended when there is no good default. Number items one above the highest `Q<n>` already in that file (`Q1` if none).

## 6. Check and land

- Run `asf check`; it must print `ok`.
- If nothing was written, switch back to the starting branch, delete the unused `chore/` branch if you made one, and stop. Otherwise land the change with steps 3 to 5 of *Upkeep changes* (commit only the files you changed; push and open the PR if `git.upkeep` is `pr`; switch back), message for example `Clarify the auth spec`. For the work-branch exception in step 1, commit on that branch only. In a private project, run `asf save -m "<that message>"` instead (for a work key, `<key>: <summary>`).
- When the answers freed a task of a work key, or settled its draft, follow *Keep going* in `rules.md` for that key.
- Tell the owner briefly: what was settled, what was queued and where, and that `asf:answer` walks the queue.
