# Tickets: custom (template)

For a tracker the kit does not know. Copy this file into the project (for example `docs/asf-tickets.md`; for a project kept outside the repo, into its folder in the home, never the repo), replace every `<…>`, and set `tickets.provider: custom` and `tickets.recipe: <path of the copy>` in the config (relative to the repo root, or to the project folder in the home). asf skills then follow the copy. Write "Nothing." for a verb the tracker cannot do. Secrets never go in this file or the config: name where the tool gets its credentials.

---

# Tickets: <tracker name>

Through <a CLI, an MCP server's tools, or an HTTP call>. Credentials: <where they come from>. If <how to tell the tool is missing or not logged in>, stop and say so.

- Key: <what a key looks like, e.g. `OPS-123`, and how to get it from a URL>.
- `create` runs only on the owner's word in an interactive session. Never in an unattended one.

| Verb | Command or tool |
|---|---|
| fetch | <command>. Returns title, body, links, attachments, design link. |
| search | <command with the words>. Returns key, title and state, closed tickets included. |
| comment | <command with `<text>`> |
| status | Only when `tickets.transitions` maps the event the caller names. <command with the mapped value> |
| link PR | <command, or what to write in the PR body> |
| create | <command>. Returns the new key. |
