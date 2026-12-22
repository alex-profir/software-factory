---
name: ref
description: Use when, in a project set up with asf, the user asks what a requirement ID such as AUTH-012 says or where it is used (its definition and every spec, plan, report, line of code and commit that cites it), or which requirement covers some behaviour ("ref AUTH-012", "find the requirement about password reset").
---

# ref

`asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place. Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`). Requirement IDs are `<PREFIX>-<NNN>`, e.g. `AUTH-012`.

If `specs` is `null` in `asf where --json`, say specs are off for this project and stop.

## Given an ID

1. Run `asf ref <ID>`.
   - First line: `path:line: ### <ID> <title>`, the definition.
   - Then one line per citation (`path:line: text`) and per commit that mentions it (`commit <hash> <subject>`).
2. Show the definition: read the spec from that line to the next heading and show the heading and its text. Say if it is `· planned` (and for which key) or a `(removed)` tombstone.
3. Show the citations grouped: specs, work (plans, questions, reports), code and tests, commits. Say "no citations" if there are none.
4. If it exits 1 with `is not defined in any spec`, say the ID does not exist, and list any citations it printed as broken references.

## Given free text

1. List the spec headings: `grep -n '^### ' <specs>/*.md`.
2. Pick the headings whose title matches the words, ignoring case and word endings.
3. Show at most ten, one per line: `<ID> <title> (<spec file>)`. If exactly one fits, go on with "Given an ID" for it. If none does, say so.
