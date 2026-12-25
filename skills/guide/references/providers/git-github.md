# Git host: GitHub

Through `git` and `gh`. If `gh auth status` fails, stop and tell the owner to run `gh auth login`. Never merge through `gh`: a person merges, or `asf merge <key>` does where the project's `gates.merge` is `auto`.

| Verb | Command |
|---|---|
| push | `git push -u origin <branch>` |
| open PR | First *PR state*: a PR `OPEN` for the branch already is kept (the push updated it); use its URL. Otherwise `gh pr create --base <git.base> --head <branch> --title "<title>" --body "<body>"`. Prints the PR URL. |
| PR state | `gh pr view <branch> --json state,url`. `state` is `OPEN`, `MERGED` or `CLOSED`; no PR is an error. |
| merged PRs | `gh pr list --head <branch> --state merged --json url` (`asf tidy` asks this itself). |
| PR head | `gh pr view <n> --json headRefName,baseRefName,title,body,url` (`<n>` is the PR number; from a URL, the number after `/pull/`). `headRefName` is the head branch name on the host, the same for a PR from a fork. Then `git fetch origin pull/<n>/head`: the head commit is `FETCH_HEAD`. |
