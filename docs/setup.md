# Where the files live

## Two setups

**In the repo.** The config (`asf.config.yaml`), the specs (`specs/`) and the work folders (`work/<key>/`: plan, questions, reviews, gate record, report) are committed with the code and reviewed in the same PR. A teammate who clones the repo and has the plugin needs no setup.

**Outside the repo.** For a repo where the tool's files do not belong, such as one shared with people who do not use it. `asf:setup` runs `asf link --new`, which keeps the project in the home, `$ASF_HOME/projects/<id>/` (`config.yaml`, `specs/`, `work/`), and records the id in the repo's local git config (`asf.project`), so every worktree finds it and nothing appears in the working tree. Only code is committed in the project. Its commits, branches and PR text do not mention the tool, and the PR description is the work's report written as an ordinary description. The home is its own git repo: `asf save` commits a project's folder there, and the skills, `asf gate` and `asf tidy` save as they go.

## The home

`ASF_HOME` is where projects kept outside their repo live. It defaults to `~/.asf` and must be an absolute path. To keep it on an external disk, set it in your shell profile before running `asf:setup`:

```sh
export ASF_HOME=/Volumes/External/asf
```

`asf:setup` creates the home on first use, and offers once per machine to let Claude Code edit it without a permission prompt for each file. It merges this into `~/.claude/settings.json`, with the home's absolute path:

```json
{"permissions": {"additionalDirectories": ["/Volumes/External/asf"], "allow": ["Edit(//Volumes/External/asf/**)"]}}
```

`additionalDirectories` alone only makes the folder readable; the `Edit` rule (an absolute path in a rule starts with `//`) allows edits there.

## Specs on or off

With specs on, `specs/<area>.md` describes the product's behaviour as requirements with IDs; each piece of work cites the IDs it adds or builds, and `asf:sync` keeps the specs in line with the code. With specs off (`specs.enabled: false`, for a library, tooling or a config repo), there are no specs: each plan's `## Done means` lists the outcomes that make the work done, and reviewers check against those.

## AI credit

The factory has no setting for AI credit on commits and pull requests. Claude Code's own `attribution` setting decides, and so does any rule you write in a `CLAUDE.md`.

## Turning the plugin off in one project

Put this in that project's `.claude/settings.local.json`, which stays uncommitted (add it to `.git/info/exclude` if it is not ignored), and confirm with `/plugin`:

```json
{"enabledPlugins": {"asf@asf": false}}
```
