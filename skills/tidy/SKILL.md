---
name: tidy
description: Use when, in a project set up with asf, the user wants finished work cleaned up ("tidy", "clean up merged work", "remove old worktrees", "what can be deleted?", "housekeeping"). Lists work folders, worktrees and branches whose PR is merged, shows what it would remove and what it keeps and why, waits for a yes, then removes them and lands the file changes as an upkeep change. Also notes dead IDs, broken references and approved work nobody built.
---

# tidy

Remove what merged work left behind. This is the only part of the kit that deletes, so it removes less when in doubt, and only after the owner says yes.

- `asf` is the plugin's command. If `command -v asf` finds nothing, use `node "<this skill's base directory>/../guide/scripts/asf.mjs"` in its place.
- Paths: run `asf where --json` once at the start. `<work>` and `<specs>` below are its `work` and `specs` folders (`specs` is `null` when specs are off); `store` says whether the project keeps its files in the repo (`committed`) or outside it (`private`).
- Shared files are in `<this skill's base directory>/../guide/references/`: `rules.md` (follow *Asking* and *Upkeep changes*; *Private projects*, *Workspace projects*).
- Run it now and then over many finished pieces of work, not after each one.
- Never use `--force` on a worktree, and never `-D` on a branch yourself: `asf tidy --apply` uses `-D` only when the git host says this exact branch tip was merged (a squash merge hides that from git), else `-d`. If git refuses, report it and move on.

## 1. List

Run `asf tidy` from the main checkout on the base branch (`asf config get git.base`), brought up to date as in step 2 of *Upkeep changes* (else work merged on the host is not there to collapse); the tool states what it needs if that is not so. Say so if the first line is a `keep .` line and stop there, except:

- Workspace session (`repo_name` is `null`): never switch. `asf tidy` plans every repo itself; report each repo's refusal (repo, path, base) as it is, for the owner to switch that checkout to its base and run again, and carry on with the other repos.
- Not on the base branch, and `git status --porcelain --untracked-files=no` prints nothing: offer to switch to it (step 2 of *Upkeep changes*) and switch back when done. If it prints something, tell the owner to commit or stash it first.
- `the git host could not be reached`: nothing was cleaned. Say so and stop; do not try anything by hand.

Show the output grouped, one line each, in the owner's words rather than the raw dump:

- **Will remove** (`collapse`, `remove_worktree`, `delete_branch`): what, and that the work folder keeps only its report in `<work>/done/<key>.md`. Say that removing a worktree also deletes its gitignored files (`.env`, build output, `node_modules`); git only refuses for uncommitted or untracked changes.
- **Kept, and why** (`keep`): `PR not merged`, `uncommitted changes` (in a private project, `unsaved changes`: `asf save` first), `<n> unsettled items` (point to `asf:answer`).
- **Looks abandoned** (`abandoned?`, private projects only): work whose PR was closed without a merge, or that has no PR and a branch that exists nowhere. Never in the "will remove" list. Removing one deletes its work folder from the home and turns its `· planned → <key>` marks into a bare `· planned`; a requirement it reworded keeps the new text (the old one is in the home's git history).
- **Notes** (`note`): a `planned` requirement whose home has no work started (fine when that ticket is just not started), approved work not built after 30 days, and each `asf check` problem. These are only listed; offer to fix them with `asf:spec` or `asf:clarify`, never fix them here.

Nothing to remove: say so, and stop after the notes.

Workspace project: in the master session `asf tidy` covers every repo and prints `<repo>: <kind> <target> — <reason>`, with project-wide notes once and unprefixed; in a repo it covers only that repo's keys. Group the lines by repo. `--apply` takes `<repo>:<target>` in the master session (`asf tidy --apply api:PROJ-123`), the target exactly as listed after the repo's prefix.

## 2. Ask

By *Asking*. First question: remove the "will remove" list? Options: "Yes (recommended)" and "No"; "all but <item>" goes in "Other". Each `abandoned?` key is its own question in the same call (up to 4 per call), "Yes, remove it" and "No, keep it", with no recommended option: the owner decides whether that work is dead. An unattended session (`ASF_UNATTENDED=1`) asks nothing and answers no: remove nothing.

## 3. Apply

1. In a private project (`store` is `private`), skip this step and step 4: `asf tidy --apply` saves in the home by itself, and there is no `chore/` branch (*Private projects* in `rules.md`). Otherwise start the upkeep procedure of `rules.md` (steps 1 and 2): stop if the tracked tree is dirty, then update the base and create `chore/asf-tidy-<date>` or stay on the base, as `git.upkeep` says. A `chore/` branch at the base tip is fine for `asf tidy`.
2. Run `asf tidy --apply <target> ...`, passing exactly the targets of the "will remove" lines the owner approved (all of them, or all but the ones excluded), and each `abandoned?` key they said yes to, quoted. An abandoned key prints `done abandon <key>` and a `note` per demoted requirement; pass those notes on. It acts only on those, and only if a fresh plan still lists them (`refused <target> — no longer listed` otherwise, so nothing unseen is removed). It prints one `done` or `refused` line per action; report each refusal and its reason as it is, and carry on.
3. Run `asf check`; it must print `ok` apart from problems that were already listed as notes.
4. Land the file changes (steps 3 to 5 of *Upkeep changes*): for each collapsed work, `git add -A -- <work>/<key> <work>/done/<key>.md`, never `-A` on its own; message `Tidy merged work`. If nothing was collapsed, there is no commit: switch back and delete the unused `chore/` branch.
5. Tell the owner briefly: what was removed, what git refused, what remains (kept and notes). The kept lines are the next step, not a failure.
