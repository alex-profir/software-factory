---
name: sync
description: Use when, in a project set up with asf, the user wants the specs checked against the code ("sync the specs", "daily sync", "does the code match the specs?", "sync the auth spec", "find drift between spec and code"). Compares every area's spec with its code in one run, or only the area named; meant to be run once a day by a person. Fixes clear drift in the specs, asks product choices in one batch, checks that every not-done item still has a home, and lands one PR with a commit per area. Never edits code.
---

# sync

Bring the specs back in line with the code they describe. The specs change; the code never does. Several features merge every day, so a run covers every area unless the person names one. A person runs it and answers its questions.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- If `specs` is `null` in `asf where --json`, say specs are off for this project and stop.
- Shared files are in `<this skill's base directory>/../guide/references/`: `formats.md` (spec, `code:` line and `questions.md` grammar), `rules.md` (follow *Asking* and *Upkeep changes*; *Private projects*), `providers/git-<git.provider>.md` (the git recipe).
- The areas: the one the request names (`sync the auth spec`), else every spec in `<specs>` (each `<area>.md` whose name does not start with `_`).
- Sync compares the base branch's specs with the base branch's code. Work not merged yet carries its own spec changes and is not compared.

## 1. No overlapping sync

With `git.upkeep: pr` and a `git.provider` other than `none`, before anything else: `git fetch origin`, list `git ls-remote --heads origin 'chore/asf-sync-*'`, and ask the recipe's *PR state* for each branch (no PR is fine). One `OPEN`: stop, give its URL, and tell the person to merge or close it first; a second sync PR would find the same drift again. With `direct` or `git.provider: none` there is no PR to wait for. In a private project (`store` is `private`) there is no sync PR: skip this step.

## 2. Start clean

Before any read or edit, do steps 1 and 2 of *Upkeep changes* in `rules.md`: stop and ask if the tracked tree is dirty, then switch to the base or `chore/asf-sync-<date>` branch as `git.upkeep` says. Steps 3 to 5 come at the end. In a private project, switch to the base branch, up to date, so the code compared is the base's (a workspace project switches nothing: step 3 reads each repo's base with `git show`); the specs are edited in the home (*Private projects* in `rules.md`).

## 3. Know each area's code

- Each spec's `code:` header line lists the files and folders it covers (`formats.md`).
- Workspace project (`repos` in `asf where --json` is not empty, *Workspace projects* in `rules.md`): each entry is `<repo>:<path>`. Read it in that repo, on that repo's base (`asf config get git.base --repo <name>`), with `git -C <repos[repo]> show <base>:<path>` (and `git -C <repos[repo]> ls-tree -r <base> -- <path>` for a folder), up to date with `git -C <repos[repo]> fetch origin <base>` and `origin/<base>`. Switch no checkout in any repo; give each area's subagent the code through those commands. Run from the master session or any repo.
- An empty `code:` means no code yet. With every requirement still `· planned`, skip the area: nothing to compare, nothing to ask. Once any requirement is built, treat it as missing.
- Specs without one: for each, read the spec and the repository's folders and propose the paths it covers. Ask about all of them by *Asking*, the proposal as the recommended option. Write each answer into the spec as `code: <path>, <path>` right under `prefix:`. Asked once; later runs read it.
- Run `asf check`. Each `code path <path> does not exist` means the code moved: propose the new paths in the same batch.

## 4. Compare

- Read every area's spec and `<specs>/_questions.md`; run `asf questions` for open items in any `questions.md`.
- Start one subagent per area, all in one message of parallel Agent calls. Give each only the area name, its `code:` paths and its requirement list (IDs, titles, text). Each reads that code and its tests, following calls into other files where the behaviour lives, and returns findings only, in three lists, each item with `path:line`:
  1. **Unspecified:** behaviour in the code with no requirement.
  2. **Unmet:** requirements not marked `· planned` that the code does not meet.
  3. **Contradictions:** where the code and a requirement say different things.
- A requirement marked `· planned` is not built yet; the code not meeting it is expected.
- Drop any finding an open item in a `questions.md` already covers.

## 5. Settle each finding

Area by area:

- **Clear case:** the code is right and the spec is silent or outdated in a detail. Fix the spec by step 3 (*Write requirements*) of `asf:spec` (behaviour only; new IDs from `asf next-id <PREFIX>`, each heading written into the file before the next ID). Show every change as a diff, under the area's name.
- **A product choice** (which side is right is not clear), and **a requirement the code does not meet** (build it, drop it as `### <ID> (removed)`, or mark it `· planned`; never mark it planned silently): collect them.
- A built requirement's meaning is never changed silently; show the edit.

Then ask every collected question, from every area, by *Asking* (up to 4 per picker call, each `header` the area's prefix), with the area named in the `question`. Write the answers into the specs. Each one the person leaves open becomes a `question` in `<specs>/_questions.md`, in the `formats.md` format: `touches:` the requirement, `blocks:` empty, status `open`, options in the label form of `formats.md` (`<n>. <label> (recommended) — <explanation>`, none recommended when there is no good default), numbered one above the highest `Q<n>` there.

## 6. Reports

Run `asf tidy` once and list each `note` line of the form `no work started for <KEY>`: a "Not done" item or `planned` requirement whose home has no work yet, normal for a ticket nobody has started and a lost home when that ticket is gone. Say so; do not fix them here. (`asf tidy` without `--apply` changes nothing; it runs on the base branch or a `chore/` branch at its tip.)

## 7. Check and land

- Run `asf check`; it must print `ok`.
- Nothing written: switch back, delete the unused `chore/` branch, and say every area is in sync.
- Otherwise commit area by area, each with only its spec (`git add <specs>/<area>.md`), message `Sync the <area> spec with the code`. Then `<specs>/_questions.md`, if changed, in `Queue sync questions`. In a private project, save once instead: `asf save -m "Sync specs with the code"`, and skip the PR below; switch back to the starting branch.
- Land with steps 4 and 5 of *Upkeep changes*: one PR for the whole run, titled `Sync specs with the code` (or the one commit's message when only one area changed). Its body lists the areas changed.
- Tell the person briefly, one line per area: findings in each list, what was fixed, what was queued as questions (`asf:answer` walks them). Then the homes that are missing, and the areas found in sync.
