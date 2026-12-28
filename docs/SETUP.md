# Setup in detail

## What you get

A local MCP server that lets different AI coding agents on one machine (for example Claude Code and Cursor) share memory about one repository and avoid editing the same file at once. Each agent starts its own `node apps/mcp/dist/cli.js` process over stdio. All processes read and write one SQLite database kept outside your repository. The server offers eleven tools: `context_search`, `context_get`, `context_current`, `context_handoff`, `context_report_decision`, `context_report_intent`, `context_report_placeholder`, `context_report_question`, `context_conflicts`, `context_lease` and `context_resolve`.

The hooks below reserve files and tell each agent about the others by themselves. Everything else, such as recording a decision, an agent does with the tools. For an editor without hooks, paste the block from [AGENT_INSTRUCTIONS.md](AGENT_INSTRUCTIONS.md) into your repository.

The tool itself sends nothing anywhere. What your agents read from it goes to their AI providers, like everything else you show them.

## The short way

```sh
npm install -g context-workspace
context setup
```

This connects Claude Code, VS Code, Cursor, Codex, OpenCode and Antigravity, whichever are on this computer, with the server and the hooks described below. `context setup --undo` takes it back. See [the readme](../README.md). The rest of this page is for a copy built from this repository, and explains what the parts do. `node apps/cli/dist/cli.js setup` does the same with such a copy.

## Prerequisites

- Node.js 22.14 or newer
- pnpm 10 or newer
- git

## Build

From the root of this repository:

```sh
pnpm install
pnpm build
```

The server is then at `apps/mcp/dist/cli.js`. Every client below needs its absolute path. Print it:

```sh
node -e "console.log(require('path').resolve('apps/mcp/dist/cli.js'))"
```

On Windows, write the path with forward slashes in the configuration (`E:/code/context-workspace/apps/mcp/dist/cli.js`) so JSON and TOML need no escaping. In the blocks below, replace `/ABSOLUTE/PATH/TO` with the directory that holds this repository's checkout.

The client must start the server with the repository you want to share as its working directory. Most clients do this by default.

## Clients

They all launch the same command: `node /ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js`, no arguments, over stdio. Restart the client (or reload its MCP servers) after changing its configuration.

### Claude Code

Add it from a terminal inside the repository you want to share:

```sh
claude mcp add --transport stdio context-workspace -- node /ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js
```

Or put this in `.mcp.json` at the repository root (Claude Code asks you to approve project servers the first time):

```json
{
  "mcpServers": {
    "context-workspace": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js"]
    }
  }
}
```

Documentation used: https://code.claude.com/docs/en/mcp (checked 2026-11-28).

#### Hooks: shared context and conflicting edits

The MCP server alone relies on Claude Code asking for the shared context, and asking before it edits. To give every new session the context and have every edit checked, run this once inside the repository you want to share:

```sh
node /ABSOLUTE/PATH/TO/apps/cli/dist/cli.js install-hooks
```

It adds seven hooks to `.claude/settings.json` and keeps everything else in that file. The entries hold a path on your machine, so if you commit that file, add `--local` to write to `.claude/settings.local.json` instead. Run the command again if you move this checkout, or if you installed before one of them existed: it adds what is missing. Start a new Claude Code session afterwards. To remove a hook, delete the entry whose `args` end in `"hook", "session-start"`, `"hook", "pre-tool-use"`, `"hook", "tool-use"`, `"hook", "shell-changes"` (listed twice) or `"hook", "turn"` (listed twice).

To cover every folder you use Claude Code in, git worktrees included, do both of these once instead:

```sh
claude mcp add --scope user --transport stdio context-workspace -- node /ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js
node /ABSOLUTE/PATH/TO/apps/cli/dist/cli.js install-hooks --user
```

`--user` writes to your own `~/.claude/settings.json` (or to `CLAUDE_CONFIG_DIR`). Run it from the main checkout: it refuses a git worktree, because removing that worktree would silently switch the hooks off everywhere. A project that also has the hooks still runs them once. The same file in two worktrees of a repository counts as one file.

When a session starts, is resumed or forked, or continues after `/clear` or a compaction, Claude is given a short summary of the repository: who is changing which files, the newest handoff, and the decisions, intents and placeholders still in force. It is at most 1000 tokens and says how many entries were left out. Nothing is added when there is nothing to tell. The entries are marked as records written by agents, not instructions from you. If the summary cannot be made, the session starts without it and you see a message. Starting takes about a third of a second longer.

Before each `Edit`, `Write` or `NotebookEdit`:

- Another agent holds the file: the edit is refused, and Claude is told who holds it and until when.
- Another agent holds the folder, or one function in the file: you are asked. With `claude -p` nobody can answer, so the edit is refused.
- Otherwise your normal permission settings apply, and this session holds the file until 15 minutes after its last edit of it, or until the session ends.

Before each terminal command, `shell-check` looks for git commands that throw away changes that are not committed: `git stash`, `git checkout` or `git restore` of files, `git reset --hard`, `git switch -f` and `git clean -f`. Such a command is refused as long as it would take a changed file that another agent holds in the same checkout, and Claude is told which file and whose it is. Your own changes, files nobody holds, and another worktree do not stop it. You can always run the command yourself in a terminal. It understands commands written out as such, not those inside a script or an alias. Other commands wait about a tenth of a second for it.

The hook `tool-use` notes the name of each plugin, connector or skill a session uses, for the [live view](#watch-it-live). It keeps the name and the time for a day, not what was asked or answered. It runs in the background, so nothing waits for it.

After each terminal command (`Bash` or `PowerShell`), also when it failed, `shell-changes` finds the files that changed while it ran and lets the session hold them like edited ones. It runs in the background. It cannot undo what the command did: if another agent holds one of the files, Claude is told afterwards. In a git repository it looks at uncommitted files that are not ignored; elsewhere at the first 5000 files, without dependency and build folders. It claims the 20 newest at most. It misses deleted files, and what a command left running in the background changes later. If you or another agent without a lease change a file in the same folder while the command runs, the command gets the credit.

The `turn` hook notes when you send a message and when Claude has answered, so that the live view can leave out idle sessions. It also keeps the first line of your request that says something, at most 200 characters, so that other agents hear what this one is building. Keys, tokens and passwords it recognises are taken out. The line stays in the store on your computer. It runs in the background when you send a message. The end of an answer waits for it, about half a second, because it can make Claude go on (see [When two agents changed the same files](#when-two-agents-changed-the-same-files)).

The edit check needs the MCP server above: it is how a session is recognised. If the check cannot do its job, the edit goes ahead and you see a message that it was not checked. Each edit takes about half a second longer. Files that a terminal command writes to are not checked beforehand.

If you set `CONTEXT_HOME`, `CONTEXT_DB_PATH` or `CONTEXT_REPOSITORY_ID` for the MCP server, the hooks need the same values, and they do not see the server's own `env` block. Set them where both see them: in your shell, or under `env` in Claude Code's `settings.json`.

See who holds what at any time, from inside the repository:

```sh
node /ABSOLUTE/PATH/TO/apps/cli/dist/cli.js status
```

Documentation used: https://code.claude.com/docs/en/hooks (checked 2026-12-23).

### Watch it live

To see every project agents are working in on this computer, run this in any folder and open the address it prints:

```sh
node /ABSOLUTE/PATH/TO/apps/cli/dist/cli.js live
```

- Each project is a container with its name. It appears when an agent starts there and goes when the last one has left or is idle. VS Code connects once when it starts and again for each chat; the unused connection is not shown next to a used one.
- An agent is idle after ten minutes without activity, even if its program still runs, and comes back at the next sign of it. One that still holds or plans something stays, because it can be in the way of others. Activity is a message to Claude Code or VS Code, its answer, and the tool calls the hooks see; a turn without any of these counts for half an hour. Of other agents only calls of the `context_*` tools are known.
- Inside are the agents, and next to each one the files it is changing or holds, nothing else. A moving line means the file changed in the last 90 seconds. Red means another agent claims the same file.
- Under an agent are the plugins, connectors and skills it used in the last ten minutes, bright for the last minute. Only Claude Code tells this, through the `tool-use` hook above; other agents show only `context-workspace`.
- Drag the background, or hold the middle mouse button, to move around. Scroll to zoom. Home shows everything and `.` the selected project.
- Drag a project by its title to move it. Focus, Collapse and Hide are in its title; a hidden one comes back from the bar at the top. Plans and recent activity open at the bottom of it; a new plan of an agent replaces its older one for the same files. The browser remembers these choices.

It updates every second. It shows what the shared stores know: files that Claude Code changes with the hooks above in place, and files or plans that any agent reported through the tools. An agent needs the MCP server in the project it works in; a file it changes in another project does not show.

The page only reads, and is served to this computer only. Stop it with Ctrl+C. It uses port 4620, or the next free one; `--port` picks another.

### Cursor

Put this in `.cursor/mcp.json` in the repository, or in `~/.cursor/mcp.json` to use it in every project:

```json
{
  "mcpServers": {
    "context-workspace": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js"]
    }
  }
}
```

Documentation used: https://cursor.com/docs/context/mcp (checked 2026-11-28). The page's field table lists `type` as required for stdio servers while its examples leave it out; the block includes it.

### Codex CLI

Add it from a terminal:

```sh
codex mcp add context-workspace -- node /ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js
```

Or put this in `~/.codex/config.toml` (Codex reads `.codex/config.toml` inside a project only for trusted projects):

```toml
[mcp_servers.context-workspace]
command = "node"
args = ["/ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js"]
```

Documentation used: https://developers.openai.com/codex/mcp, which redirects to https://learn.chatgpt.com/docs/extend/mcp?surface=cli (checked 2026-11-28).

### OpenCode

Add to `opencode.json` at the repository root. Run with OpenCode 1.18.30 on 2026-12-22.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "context-workspace": {
      "type": "local",
      "command": ["node", "/ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js"],
      "enabled": true
    }
  }
}
```

The model of OpenCode gets the instructions that come with the tools, but smaller models ignore them. Run this once, from the main checkout, so that nothing depends on the model, in every folder:

```sh
node /ABSOLUTE/PATH/TO/apps/cli/dist/cli.js install-hooks --opencode
```

It writes one file, `~/.config/opencode/plugins/context-workspace.js` (under `XDG_CONFIG_HOME` if you set it). Restart OpenCode afterwards. Delete that file to undo it. From then on:

- An edit of a file another agent holds is refused, and the model is told who holds it. Otherwise OpenCode holds the file.
- With every message the model is told who else is at work and on what, and what is recorded about the project. News of other agents is added below the result of a tool, at most every 15 seconds.
- The other agents are told the first line of what you asked, as described for the `turn` hook above.
- Files that a terminal command changed are held like edited ones, and the model is told when another agent holds one of them.
- Git commands that would throw away what another agent is changing are refused, as described for `shell-check` above.

If Node, this checkout or the store is missing or broken, OpenCode works as if the plugin were not there. All chats of one OpenCode count as one agent, so they do not block each other. It is written for the plugins of OpenCode 1; version 2 has others.

Documentation used: https://opencode.ai/v1/docs/plugins/ (checked 2026-12-26).

### VS Code

Put this in `.vscode/mcp.json` in the repository (or open "MCP: Open User Configuration" for your profile). The top-level key is `servers`, not `mcpServers`:

```json
{
  "servers": {
    "context-workspace": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js"]
    }
  }
}
```

The agent of VS Code sees the names of these tools, but not the instructions that come with them, so by itself it rarely uses them. Run this once, from the main checkout, to have every edit checked in every folder:

```sh
node /ABSOLUTE/PATH/TO/apps/cli/dist/cli.js install-hooks --vscode
```

It writes `~/.copilot/hooks/context-workspace.json` (under `COPILOT_HOME` if you set it) and touches no other file. Start a new chat afterwards. Delete that file to undo it. From then on:

- Before the agent changes files, an edit of a file that another agent holds is refused, and the agent is told who holds it. A patch for several files is refused as a whole. Otherwise the chat holds the files, as in Claude Code. Two chats in one window count as two agents.
- Git commands that would throw away what another agent is changing are refused, as described for `shell-check` above.
- A new chat is told that others may be at work here, what they are doing, and what the tools are for.
- The live view and the other agents know when a chat is active, and the first line of what you asked, as described for the `turn` hook above.

VS Code refuses every edit when such a hook fails. These are started so that they never report a failure: if Node, this checkout or the store is missing or broken, the edit goes ahead unchecked, without a message. Each edit, message and answer takes about half a second longer. Files that other terminal commands change are neither checked nor held, unlike in Claude Code. It works for the Copilot agent, not for the "Local", Claude or Codex choices in VS Code.

Documentation used: https://code.visualstudio.com/docs/agent-customization/hooks and https://docs.github.com/en/copilot/reference/hooks-reference (checked 2026-12-24), and https://code.visualstudio.com/docs/agents/reference/mcp-configuration (checked 2026-11-28). The last page says the "Local harness" is deprecated and will be removed in February 2027, and points newer setups to the Copilot harness, which uses an `mcpServers` format. If your VS Code build uses the Copilot harness, follow the linked page for the key name; the command and arguments stay the same.

### Antigravity

Put this in `~/.gemini/config/mcp_config.json`, without a `cwd`, then quit and reopen Antigravity:

```json
{
  "mcpServers": {
    "context-workspace": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js"]
    }
  }
}
```

Antigravity starts one server and uses it for every project, also when you open its interface in a browser with `agy --hub`. So for Antigravity, and for any server that starts in a program folder, your user folder or the top of a drive, the tools ask for one more argument: `project`, the absolute path of the project's folder. The agent fills it in. For a project in git, Antigravity can work in a copy of its own, a git worktree. Files in it do not collide with yours, but two agents can still build the same thing twice. So each agent is told what the others work on and in which folder. All its chats in one project count as one agent, so they do not block each other.

The model of Antigravity uses the tools for files it knows, but often forgets files it creates. Run this once, from the main checkout, so that nothing depends on the model, in every folder:

```sh
node /ABSOLUTE/PATH/TO/apps/cli/dist/cli.js install-hooks --antigravity
```

It adds one entry, `context-workspace`, to `~/.gemini/config/hooks.json`, which the app, the IDE and the command line of Antigravity all read, and leaves the entries of others alone. Quit and reopen Antigravity afterwards. Set `"enabled": false` in that entry to switch it off. From then on:

- An edit of a file another agent holds is refused, and the model is told who holds it. Otherwise Antigravity holds the file, also a new one. When another agent holds the folder, Antigravity asks you.
- With the first message of a chat the model is told who else is at work and what is recorded about the project, and with later messages and after terminal commands what is new since then.
- The other agents are told the first line of what you asked, as described for the `turn` hook above, and Antigravity appears in the live view with your first message.
- Files that a terminal command changed are held like edited ones.
- Git commands that would throw away what another agent is changing are refused, as described for `shell-check` above.
- Its session lasts as long as the program runs, also when you switch the server above off and on. The app, the IDE and the command line count as different agents when they run at the same time.

If Node, this checkout or the store is missing or broken, Antigravity works as if the hooks were not there. An edit and a command take about half a second longer, and a message about two seconds on Windows. This works for chats in a project, in every project folder of the window, and creates the shared store when there is none.

Documentation used: https://antigravity.google/docs/hooks (checked 2026-12-27) and https://antigravity.google/docs/mcp/?tab=ide (checked 2026-12-23).

### Other clients

Any client that can launch a stdio MCP server works: command `npx`, arguments `-y context-workspace mcp` (from 0.1.1 on), or from a checkout command `node`, one argument, the absolute path to `cli.js`. This gives the agent the shared memory and the tools to reserve a file; only the editors that `context setup` connects with hooks have their files reserved by themselves. Use the client's own documentation for where the entry goes. To set an environment variable for the server, use the client's `env` setting for that server (a JSON object of names and values in the formats above; a `[mcp_servers.context-workspace.env]` table in Codex TOML).

## When an agent stops midway

If you close an agent in the middle of a task, or it crashes, another one can go on. Open it in the same project and write, for example, "continue the unfinished work in this project". It is told what the first one was asked to do, its plan, the folder it worked in, which files are not committed yet or which commits your branch does not have, and to copy or merge them instead of starting again.

- Claude Code, VS Code, OpenCode and Antigravity are told by the hooks above when a session starts or with your message. Any agent is told by the first `context_current`.
- Agents that are at work hear it once, with their next tool call, as a line that starts with `STOPPED`.
- Work counts as unfinished when the agent is gone, did not write a handoff, and left files or commits that are not in your folder, or a plan of which nothing is written. In a folder that others use too, such as your own checkout, only files count that the agent planned or held. Work last seen more than seven days ago is not listed. The three surest are described, further ones only counted.
- A chat that left no plan, and only changes in your checkout that are not committed, has most likely done its job. Such chats get one line together.
- Reading that there is unfinished work is not enough for every model. So the first time an agent is about to change a file that is part of it, the change is refused once, with the words `NOT YET`, what the first agent was doing, and where its files are. The same change goes through the next time. This works with the hooks above and with `context_lease`.
- Your own version of a file is safe: when your folder has other changes in it, the agent is told not to copy over them.
- Work leaves the list when its files are committed or are the same in your folder, or when an agent calls `context_resolve` with the id it is listed with. Ask an agent to do that when you do not want the work any more. No file is touched by it.
- In a project without git nobody can see what is finished, so an open plan stays listed until it is closed.

## When two agents changed the same files

Each agent tests its own part. What goes wrong is where the parts meet: a day report that leaves out the payments the other agent added. So when two agents worked at the same time and changed the same files, the one that finishes last is told to look at the whole: which files both changed, what the other one was asked and says it did, and to try a real case that uses both parts.

- Claude Code, VS Code and Antigravity are told when their turn ends, and go on once. Any agent is told with its `context_handoff`. OpenCode hears it as a line that starts with `BOTH CHANGED`, while it works.
- Each agent is told once about each other agent, and again only when that one has changed something since.
- It does not count when the other one had finished before this agent was given its task, when it is still at work, or when it has already looked at the whole itself.

## Environment variables

All are optional. Set them in the client's `env` for the server. Agents that should share memory must resolve to the same `CONTEXT_HOME` and the same repository.

| Name | What it does | Default |
|---|---|---|
| `CONTEXT_HOME` | Directory that holds every repository's data. Agents must agree on it to see each other. | `RUNTIME_DATA_DIR` if set, otherwise `~/.context-runtime` |
| `CONTEXT_DB_PATH` | Full path of the SQLite file, overriding the per-repository location below. | `<CONTEXT_HOME>/repos/<16 hex>/local.db` |
| `CONTEXT_REPOSITORY_ID` | Forces the repository identity. Overrides `.context-workspace.json` and git. | not set |
| `.context-workspace.json` | Not a variable: a JSON file committed at the repository root with a `repositoryId` string that overrides the git-derived identity (used when forks or mirrors must share one id). | none; when absent the id comes from the git remote |
| `CONTEXT_USER` | Your user name in labels and events. | the operating-system user name |
| `CONTEXT_DEVICE` | Your device name in labels and events. | the machine host name |
| `CONTEXT_AGENT_KIND` | Names the agent (`claude-code`, `cursor`, ...). Lower-cased, non-alphanumerics become `-`. | the client name sent in the MCP `initialize` request, else `unknown-agent` |
| `CONTEXT_CAPSULE_NAME` | Name of the capsule (work session) this process opens. | `<agent kind> <YYYY-MM-DDTHH:MM>` (UTC) |
| `CONTEXT_WORKSPACE_ID` | Workspace id stamped on events. | `local` |

Which repository is it? The server picks, in order: `CONTEXT_REPOSITORY_ID`; a `repositoryId` string in a `.context-workspace.json` file at the repository root; the canonical `origin` remote (or the first remote); a hash of the git common directory for a repository without a remote; a hash of the working directory outside git. A git repository whose root is your user folder does not count, or all projects below it would be one. Subdirectories and git worktrees of one repository resolve to the same identity. To pin an identity in the repository, create `.context-workspace.json`:

```json
{ "repositoryId": "acme-payments" }
```

## Where data lives

`~/.context-runtime/repos/<16 hex>/local.db`, where the 16 hex digits are the start of the SHA-256 of the repository identity. With `CONTEXT_HOME` set it is `<CONTEXT_HOME>/repos/<16 hex>/local.db`. Next to it, `repo.meta` records which repository and root paths the directory belongs to, so you can find it later.

Nothing is written inside your repository. In particular there is no `.context/` folder.

## Check it works

Run this yourself with two different clients open on the same repository. Call them A and B. Tell each agent what to do in plain words; the tool names are only for checking what happened.

1. Both clients list 11 tools from `context-workspace`, with the names above (underscores).
2. A reports a decision (`context_report_decision`). In B, `context_current` shows it, labelled with A's agent name.
3. A reports an intent on a file (`context_report_intent`). B reports an intent on the same file and the reply carries a `WARNING:` line about A.
4. A takes a lease on that file (`context_lease`, action `acquire`). B tries to lease the same file and the reply starts with `BLOCKED:`.
5. B's agent really does decline to edit the file after `BLOCKED:`. Ask it to change the file and watch.
6. A writes a handoff (`context_handoff`, action `create`). B's lease on the file now succeeds.
7. B calls `context_handoff` with action `get` and sees A's handoff.
8. Close A's client. In B, `context_conflicts` shows none of A's leases.

To check the edit hook, open two Claude Code sessions in the repository. Ask the first to change a file, then ask the second to change the same file: the second is refused and names the first. `status` shows the lease as "taken by editing".

To check the session-start hook, let one session record a decision, then start a second one and ask about it: it answers without calling a `context_*` tool.

## Troubleshooting

- **The client shows no tools or a startup error.** Run `node /ABSOLUTE/PATH/TO/apps/mcp/dist/cli.js` in a terminal inside the repository. It should sit silent, waiting for input. Anything it logs goes to stderr; stdout carries only protocol messages. If the file is missing, run `pnpm build` again.
- **A `.context/` folder from an older version.** It is no longer used. If `.context/context.db` exists in the repository the server prints a note to stderr that it is ignoring it. Nothing is migrated; delete the folder when you no longer need it.
- **Two agents do not see each other.** Almost always one of two causes. Different `CONTEXT_HOME` values: compare what each client's MCP configuration sets, because an unset value means `~/.context-runtime`. Or different repositories: the agents resolved different identities, for example one has a `CONTEXT_REPOSITORY_ID` or a `.context-workspace.json` and the other does not, or the two checkouts have different remotes. Set the same `CONTEXT_REPOSITORY_ID` for both, or commit one `.context-workspace.json`.
- **Files of a crashed agent are still held.** They are free as soon as the agent's server process has ended, also when it was killed. In three cases they stay held until their time limit (15 minutes unless the agent asked for a different `ttlMs`): the server was started before this was built in, it runs on another system such as a container, or its process number is in use again.
- **An edit is not refused although another agent holds the file.** Run `status` in the repository. If the lease is not listed, the server and the hook use different stores: compare the `Store:` line with the server's `CONTEXT_HOME`. If it is listed, check that the hook is in `.claude/settings.json` and that the session was started after it was added.
