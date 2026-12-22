# Workspaces

A product in several repos (a web app and its API, say) can be one asf project outside the repos: one config, one set of specs, one work list and one question queue in the home. Each piece of work still belongs to one repo, with its own ticket, branch, gates, review and PR; its plan names the repo (`repo:`), and a spec's `code:` entries are `<repo>:<path>`.

- `asf:setup`, run in the folder that holds the repos (itself not a git repo), asks one repo or several. For several it runs `asf link --new --workspace`, which creates the project, records the folder as `workspace:` and links each repo, then asks each repo's ticket provider and prefix and proposes its gates under `repos.<name>`. `asf link <id> --repo <name>`, run inside a repo, adds or relinks one.
- A session in the workspace folder is the master session: it sees every repo (`asf work`, `questions`, `ref`, `check`, `tidy`), drafts and approves work for any repo, and hands building to `asf:dispatch`. It builds, gates and switches nothing. Drafting makes no branch; the runner creates it from the repo's base when it first builds an approved key. A session inside a repo works as it does for any private project, on that repo's keys.
- Only code goes in the repo: its commits, branches and PR text do not mention the tool, and nothing is written into the workspace folder.
- Specs live in the home. A specs repo, for specs other people push to, is not built yet.
