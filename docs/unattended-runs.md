# Claude access and unattended runs

The factory never asks for credentials and keeps no copy of yours. Its sessions get the project's MCP servers from Claude Code's own settings, through a private file that is deleted once read. Runs use `ANTHROPIC_API_KEY` when it is set, which is the documented route for tools that run Claude for you, and otherwise the machine's Claude Code login. Plan limits assume ordinary individual use. The claude.ai connectors load only under a claude.ai login: with an API key set, they do not.

Run sessions start the installed `claude`, found on the `PATH`; `ASF_CLAUDE_BIN` names another one (a scheduler, with its short `PATH`, needs it). The model names in the config (`opus`, `sonnet`, …) are resolved by that `claude`, so an older one runs older models without saying so: keep it current (`claude update`). They deny any permission prompt, since nobody is there to answer, and use `loop.permission_mode` from the config. Status files and logs go in the `runs` and `logs` folders that `asf where --json` names: next to the worktrees for a project in the repo, in the project's folder in the home for one kept outside it.

## Unattended sign-in

The command-line `claude` login can expire, and a run that starts after it has fails in its first session. Use a long-lived token instead, one set up once per machine:

1. Run `claude setup-token` and sign in. It prints a token.
2. On macOS, keep the token in the login keychain. Run this yourself, and paste the token at its hidden prompt; never put it on a command line:

   ```sh
   security add-generic-password -s claude-code-oauth-token -a "$USER" -w
   ```

3. Have `claude` read it from `CLAUDE_CODE_OAUTH_TOKEN`. Add this to `~/.zshrc`:

   ```zsh
   if [[ -z "$CLAUDE_CODE_OAUTH_TOKEN" ]] && command -v security >/dev/null 2>&1; then
     _asf_token="$(security find-generic-password -s claude-code-oauth-token -w 2>/dev/null)"
     [[ -n "$_asf_token" ]] && export CLAUDE_CODE_OAUTH_TOKEN="$_asf_token"
     unset _asf_token
   fi
   ```

`claude auth status` then reports `authMethod: oauth_token`. `asf:setup` offers to add the block in step 3.

This puts the token in the environment of every program the shell starts, and `claude` in a terminal signs in with it too. To limit it to a run, leave the block out and set the token in the launching command only:

```sh
CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s claude-code-oauth-token -w)" asf run <key>
```

A scheduler (cron, launchd) does not read `~/.zshrc`. Put the same line in the script it launches. An `ANTHROPIC_API_KEY` in the environment works instead of the token.

## A second Atlassian and Figma account

A project on its own Atlassian or Figma account (not the one your claude.ai connectors use) needs a manual setup by you, all outside the repo. The factory writes none of it.

1. In the project's main checkout, add the servers for this project only: `claude mcp add --scope local …` (the server's own command or URL). Local scope keeps them out of the repo and to this project.
2. In the same checkout, switch the claude.ai connectors off with `/mcp`.
3. Sign in to each server once with `/mcp`.

Runs then use the same servers in their worktrees. A run refuses a key when `ANTHROPIC_API_KEY` is set, `tickets.provider` is `jira` and the project has no Atlassian server of its own (local or user scope, one whose name or config says atlassian or jira), and parks a key whose server still needs signing in, with a question that says so.
