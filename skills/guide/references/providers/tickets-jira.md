# Tickets: Jira

Through the Atlassian MCP server the user has connected. Its tools carry a client prefix (for example `mcp__<server>__getJiraIssue`): before the first use, find each tool with tool search (`ToolSearch` with the bare name). If it finds the same tool from more than one server, stop and say so, naming the servers (a project on its own Atlassian account must switch the claude.ai connectors off). If tool search finds none of them, the server is not connected: stop and say "The Atlassian MCP server is not connected. Connect it, or change tickets.provider in asf.config.yaml." Do not fall back to anything else.

- `cloudId`: the value of `tickets.url` (the site URL is accepted).
- Key: the Jira issue key, e.g. `PROJ-123`; `tickets.project` is its prefix. From a URL, the key is the last path segment (`…/browse/PROJ-123`).
- `create` runs only on the owner's word in an interactive session. Never in an unattended one.

| Verb | Tool and arguments |
|---|---|
| fetch | `getJiraIssue` with `issueIdOrKey: <key>`, `fields: ["summary", "description", "status", "issuetype", "labels", "attachment", "comment"]`, `responseContentFormat: "markdown"`. Then `getJiraIssueRemoteIssueLinks` with `issueIdOrKey: <key>` for linked pages and designs. Title is `summary`; a design link is a Figma (or similar) URL in the description, comments or remote links. |
| search | `searchJiraIssuesUsingJql` with `cloudId` and `jql: project = <tickets.project> AND text ~ "<words>"`. When tool search does not find that name, look for the same server's JQL search tool. Open and closed. |
| comment | `addCommentToJiraIssue` with `issueIdOrKey: <key>`, `commentBody: <text>`, `contentFormat: "markdown"`. |
| status | Only when `tickets.transitions` maps the event the caller names (`asf config get tickets.transitions`, e.g. `{"start": "In Progress", "pr": "In Review"}`). `getTransitionsForJiraIssue` with `issueIdOrKey: <key>`; take the transition whose name or target status equals the mapped value; `transitionJiraIssue` with `transition: {"id": "<its id>"}`. No match: say so and leave the status alone. |
| link PR | The comment that carries the PR URL is the link. Branch and PR title start with the key, so Jira's development panel shows the PR when the git integration is installed. |
| create | `createJiraIssue` with `projectKey: <tickets.project>`, `issueTypeName` (`Task`, `Bug` or `Story`), `summary`, `description`, `contentFormat: "markdown"`. Returns the new key. |
