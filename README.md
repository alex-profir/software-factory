# Alex's Software Factory

A Claude Code plugin that turns a ticket, a spec or a plain request into a reviewed pull request.

You answer the questions and approve the plan. Coding agents write the code, test it and review it. Small, clear work goes ahead without waiting for your approval, unless you ask for it every time. It works in any project, and can keep its own files out of the repo.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img alt="The board, with a ticket open on the question it is waiting for" src="docs/images/board-light.png">
</picture>

- **Plans before it codes.** You see the tasks, the risks and the open questions first.
- **Works while you're away.** Approved work can run overnight. Questions wait for you on a local board.
- **Reviews every change.** Separate agents check the code without seeing the author's reasoning.
- **Uses your own checks.** Your tests and other checks decide when work is done. A run that finishes without passing them is reported as failed.

## Why I built it

I wanted coding agents to work overnight and leave me their questions for the morning. It grew from there: now I mostly answer questions and test the results, while the runner builds on its own and comes back with feedback.

## Install

You need macOS or Linux, git, [Claude Code](https://code.claude.com/docs), Node 22.18 or later, and `gh` if the project's code is on GitHub. Without GitHub, work ends as local commits that you merge yourself; GitLab is not supported yet.

In Claude Code:

```
/plugin marketplace add alex-profir/software-factory
/plugin install asf@asf
```

Install it at user scope: unattended runs and projects kept outside their repo both need that.

Then open a project and say "init asf". `asf:setup` asks its questions in one batch and writes the setup.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/flow-dark.png">
  <img alt="The flow in five steps: ask, with a ticket, a spec or plain words; plan, which you approve unless the work is small; build, task by task in fresh sessions; review, by blind reviewers picked by risk; and a pull request, after your own checks" src="docs/images/flow-light.png">
</picture>

[The full flow](docs/flow.md) explains each step, with diagrams.

You talk to it through skills. Only `asf:start-ticket` is needed to begin: a spec or a ticket written beforehand is optional. These are the ones used most:

| Skill | What it does |
|---|---|
| `asf:start-ticket` | Plan and build a piece of work, from a ticket, a requirement in a spec, or plain words |
| `asf:spec` | Write the requirements for an area of the product, when you want them before the work |
| `asf:create-ticket` | Write a ticket for later, or split a large spec into several |
| `asf:pickup` | Continue work that an earlier session started |
| `asf:dispatch` | Build approved work unattended, for example overnight |
| `asf:answer` | Answer the questions that work is waiting on, and set it going again |
| `asf:inspect` | Review a branch or a pull request |

To see what a ticket turns into, follow this sample: the [ticket](fixtures/unit-converter/tickets/add-temperature-units.md), its [requirements](fixtures/unit-converter/eval/add-temperature-units/spec.md), the [plan](fixtures/unit-converter/eval/add-temperature-units/plan.md) and the [questions it asked](fixtures/unit-converter/eval/add-temperature-units/questions.md). It comes from the project the evals and the demo use. To watch that project being built on the board, with scripted sessions in place of Claude, clone this repo and run `pnpm install && pnpm demo`.

## In the repo, or outside it

The config, specs and plans can be committed with the code, so a teammate with the plugin needs no setup. Or they can live in a folder of their own on your machine, for a repo shared with people who do not use the tool. Then only code is committed, and its commits, branches and PR text do not mention the tool. [Where the files live](docs/setup.md) explains both.

## More detail

- [The full flow](docs/flow.md): every step from the first request to the merged PR
- [Where the files live](docs/setup.md): the two setups, the home folder, specs on or off
- [Workspaces](docs/workspaces.md): one project over several repos
- [The board](docs/board.md): what it shows, and answering from it
- [Unattended runs](docs/unattended-runs.md): how runs sign in to Claude, and separate Atlassian or Figma accounts
- [The CLI](docs/cli.md): every `asf` command
- [Developing](docs/development.md): tests, the demo and the evals
- [An eval result](docs/evals/2026-12-21-review-before-after.md): the review before and after it was made lighter

## Licence

MIT, see [LICENSE](LICENSE). The bundled CLI contains the `yaml` package, whose notice is in [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES).
