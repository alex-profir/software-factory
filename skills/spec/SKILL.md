---
name: spec
description: Use when, in a project set up with asf, the user wants to write or extend a spec for an area of the product, ahead of any ticket ("write a spec for auth", "spec out the export feature", "add requirements for X", "extend the billing spec"), or to adopt an existing codebase ("adopt this codebase", "write specs for the existing code", "adopt mode for the payments area"). Writes requirements as behaviour in specs/<area>.md; adopt mode drafts them from what the code does today.
---

# spec

Write or extend one area's spec.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- If `specs` is `null` in `asf where --json`, say specs are off for this project and stop.
- Shared files are in `<this skill's base directory>/../guide/references/`: `formats.md` (read its spec grammar first), `rules.md` (follow *Asking* and *Upkeep changes*; *Private projects*).
- `asf where` fails (no project set up here): stop and point the owner to `asf:setup`.

## 1. Start clean

Before any read or edit, do steps 1 and 2 of *Upkeep changes* in `rules.md`: stop and ask if the tracked tree is dirty, then switch to the base or `chore/` branch as `git.upkeep` says (`asf config get git.upkeep`, `asf config get git.base`). Steps 3 to 5 come at the end.

In a private project (`store` is `private`), the specs are in the home: edit them in place, with no upkeep branch (*Private projects* in `rules.md`). Adopt mode still reads the base branch's code: when another branch is checked out, switch to the base from a clean tree, up to date, and back at the end.

Workspace project (`repos` in `asf where --json` is not empty, *Workspace projects* in `rules.md`): switch no checkout. Adopt mode reads each `code:` entry (`<repo>:<path>`) in its repo, on that repo's base, with `git -C <repos[repo]> show <base>:<path>` (`asf config get git.base --repo <name>`). A requirement cites another requirement's ID rather than restating its facts ("within the limits of MEDIA-002"), and the area's `code:` line lists each entry with its repo name.

## 2. Pick the area

- One file per area: `<specs>/<area>.md`.
- If the area has a file, read it all. If not, create it: `# <Area name>`, then `prefix: <PREFIX>`, then `code:` (empty: no code yet; adopt mode fills it), then one paragraph on what the area is for.
- A new prefix is 2 to 5 capital letters (`AUTH`, `BILL`). It must not equal `asf config get tickets.project`, and no other spec may use it; `asf check` reports a clash.

## 3. Write requirements

- Each is `### <PREFIX>-<NNN> <title>`, a plain statement of behaviour and, where useful, `- WHEN … THEN …` lines. Group them under `##` headings.
- Behaviour only, as a user or caller sees it: no module or function names, no layout or styling.
- Every requirement has an outcome someone could observe, and covers the failure and boundary cases that matter.
- New requirements end with ` · planned` (nothing builds them yet). Never edit or renumber an existing ID; to drop one, replace its heading with `### <ID> (removed)`.
- Take every ID from `asf next-id <PREFIX>`, never by counting. It returns the same ID until the heading is in the file, so write each heading into the file before asking for the next ID.

## 4. Settle unclear points

- Follow *Asking*: the questions go to the owner through the picker, everything that can be settled now in one go, each with options and a recommendation. An easy-to-undo choice is written as recommended and queued as an `assumption`.
- What cannot be settled now becomes a `question` in `<specs>/_questions.md`, in the `questions.md` format of `formats.md`, with `touches:` set to the requirement and `blocks:` empty, status `open`, options in the label form of `formats.md` (`<n>. <label> (recommended) — <explanation>`). Number it one above the highest `Q<n>` in that file (`Q1` if there is none). Create the file if it is missing.

## 5. Adopt mode

For "adopt" and "write specs for existing code". Specs for the area do not exist yet, or are being extended from the code.

- One area per run. If the request names none, ask which (*Asking*); suggest the area the owner mentions first, otherwise the largest folder of source code.
- Read the area's code and its tests. When the area is large, give that to a subagent and ask for findings only (behaviours, edge cases, error handling, what is untested), so the code itself stays out of this session.
- Write the folders and files you read as the spec's `code: <path>, <path>` line, right under `prefix:` (`formats.md`); `asf:sync` compares the spec with them.
- Draft requirements for what the code does today, with no `· planned` mark: on the base branch, an unmarked requirement means built.
- Tests show intent where code is ambiguous; where code and tests disagree, or the code looks accidental, do not choose. Write only what the code verifiably does; for the disputed point write no requirement, and queue a `question` that says what the code does and what the tests expect.
- Say plainly, in the paragraph at the top of the area and in your closing summary: these requirements describe observed behaviour, not intent.

## 6. Check and land

- Run `asf check`. It must print `ok`; fix what it reports.
- A spec passing about 400 lines is a sign the area should be split into two. Say so in the summary; do not split unasked.
- Land the change with steps 3 to 5 of *Upkeep changes*: commit only the files you changed, push and open the PR if `git.upkeep` is `pr`, switch back. The message names the area: `Add the auth spec`, `Adopt the billing spec`. In a private project, `asf save -m "<that message>"` instead.
- Tell the owner briefly: the file, how many requirements, what was queued, and the next step (`asf:clarify` to probe it, `asf:start-ticket` to build a requirement).
