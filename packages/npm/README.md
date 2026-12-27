# Context Workspace

Several AI coding agents in one project, without stepping on each other. Claude Code, VS Code (Copilot), Cursor, Codex, OpenCode and Antigravity share what they know about a project, and never change the same file at once.

- **No collisions.** The file an agent is changing is reserved. An edit by another agent is refused, with the reason and who holds it.
- **No double work.** Each agent hears what the others are asked to do, what they plan and what they decided.
- **Nothing gets lost.** When you close an agent midway, the next one finds its plan and its half-finished files, and goes on from there.
- **Somebody checks the whole.** When two agents changed the same files, the last one is told to test how both parts work together.
- **See it live.** `context live` shows every project, agent and file in your browser.

Everything stays on your computer. Nothing is sent anywhere.

## Install

You need [Node.js](https://nodejs.org) 22.14 or newer. On Linux, a system from about 2022 on (glibc 2.34, such as Ubuntu 22.04 or Debian 12).

```sh
npm install -g context-workspace
context setup
```

`setup` finds the editors on this computer and connects each of them. It adds only its own entries and keeps a copy of every settings file it changes. Restart the editors afterwards, and work as always: you do not have to mention it in your prompts.

| Editor | Every edit is checked by itself |
|---|---|
| Claude Code, VS Code (Copilot agent), OpenCode, Antigravity | yes |
| Cursor, Codex | no: their agents get the tools and are told to reserve files themselves |

## Commands

| | |
|---|---|
| `context live` | show all projects and agents, live, in your browser |
| `context status` | who holds which file in this project |
| `context setup` | connect the editors; run it again after you installed another one |
| `context setup --undo` | take all of it back |

## Update and remove

```sh
npm install -g context-workspace@latest
context setup
```

Restart your editors afterwards. Run `context setup` again too after you changed the version of Node with a tool such as nvm or fnm. To remove it, run `context setup --undo` first, then `npm uninstall -g context-workspace`. What your agents noted is in the folder `.context-runtime` in your user folder.

## Good to know

- An edit takes up to half a second longer, because it is checked first.
- If anything is missing or broken, your editors work as if it were not there: an edit then goes ahead unchecked.
- A file that a terminal command changes cannot be protected beforehand. In Claude Code, OpenCode and Antigravity it is reserved right afterwards, and the agent is told when another one holds it.
- It keeps the first line of what you ask an agent, so that the others know what it is doing. Passwords and keys it recognises are taken out.

More: [setup in detail](https://github.com/anshul-verma-creator/global-context-workspace/blob/main/docs/LOCAL_SETUP.md) · [problems and ideas](https://github.com/anshul-verma-creator/global-context-workspace/issues)

MIT licence
