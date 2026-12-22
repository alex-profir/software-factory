# Tickets: GitHub issues

Through `gh`, on the repository behind `origin`. If `gh auth status` fails, stop and tell the owner to run `gh auth login`.

- Key: `<tickets.project>-<n>` for issue `<n>`, e.g. `GH-42` for issue #42. The owner may give `#42`, `42` or the issue URL; turn it into the key. `<n>` below is the number after the dash.
- Status is labels: `tickets.transitions` maps an event to a label name.
- `create` runs only on the owner's word in an interactive session. Never in an unattended one.

| Verb | Command |
|---|---|
| fetch | `gh issue view <n> --json title,body,labels,comments,url`. Design links and attachments are URLs in the body and comments. |
| search | `gh issue list --state all --search '<words>' --limit 20 --json number,title,state,url`. Open and closed. Single quotes, and each `'` in the words left out, so the shell reads none of it. |
| comment | `gh issue comment <n> --body "<text>"` |
| status | Only when `tickets.transitions` maps the event the caller names (`asf config get tickets.transitions`). `gh issue edit <n> --add-label "<mapped label>"`, plus `--remove-label "<label of an earlier event>"` if the issue has one. |
| link PR | Put `Refs #<n>` in the PR body; GitHub shows the PR on the issue. (Not `Closes`: closing is a status change.) |
| create | Write the text to a temporary file outside the repo with the Write tool, so the shell reads none of it, then `gh issue create --title '<title>' --body-file <file>` (a `'` in the title is written `'\''`). Prints the URL; the new key is `<tickets.project>-<number>`. |
