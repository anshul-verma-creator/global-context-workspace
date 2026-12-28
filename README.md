<p align="center">
  <img src="docs/images/banner.png" alt="Context Workspace: your AI coding agents, working as one team" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/context-workspace"><img src="https://img.shields.io/npm/v/context-workspace?logo=npm&logoColor=white&color=CB3837" alt="npm"></a>
  <a href="https://github.com/anshul-verma-creator/global-context-workspace/releases/latest"><img src="https://img.shields.io/github/v/release/anshul-verma-creator/global-context-workspace?label=release&color=2f8fbf" alt="Latest release"></a>
  <a href="https://github.com/anshul-verma-creator/global-context-workspace/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/anshul-verma-creator/global-context-workspace/ci.yml?branch=main&label=tests" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f8fbf" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/Node.js-22.14%2B-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 22.14 or newer">
  <img src="https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-444444" alt="Windows, macOS and Linux">
  <a href="https://www.tensorblock.co/mcp/servers/github-anshul-verma-creator-global-context-workspace-3f68d4d5"><img src="https://mcp-index.tensorblock.co/v1/servers/github-anshul-verma-creator-global-context-workspace-3f68d4d5/badge.svg" alt="Indexed on TensorBlock MCP Index" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Claude_Code-D97757?style=for-the-badge&logo=claude&logoColor=white" alt="Claude Code">
  <img src="https://img.shields.io/badge/VS_Code_Copilot-0078D4?style=for-the-badge&logo=githubcopilot&logoColor=white" alt="VS Code with Copilot">
  <img src="https://img.shields.io/badge/Cursor-111111?style=for-the-badge&logo=cursor&logoColor=white" alt="Cursor">
  <img src="https://img.shields.io/badge/Codex-412991?style=for-the-badge" alt="Codex">
  <img src="https://img.shields.io/badge/OpenCode-444444?style=for-the-badge&logo=opencode&logoColor=white" alt="OpenCode">
  <img src="https://img.shields.io/badge/Antigravity-4285F4?style=for-the-badge&logo=google&logoColor=white" alt="Antigravity">
</p>

<p align="center">
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-what-you-get">What you get</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-tested-in-a-real-project">Tests</a> ·
  <a href="#-questions">Questions</a>
</p>

**You run Claude Code in one window and Antigravity in the other. Neither knows the other exists.** They overwrite each other's files, build the same thing twice, and forget everything when you close them.

Context Workspace gives all your AI coding agents one shared memory, and reserves each file for the agent that is changing it. It runs on your computer, works by itself, and you never have to mention it in a prompt.

<p align="center">
  <img src="docs/images/live.gif" alt="Agents join a project, two of them want the same file, and one waits until it is free" width="92%">
  <br><sub>The live view: agents join, two want <code>cart.ts</code>, one waits until it is free. Recorded from the real tool with a demo project.</sub>
</p>

## ⚡ Before and after

| 😖 Without | 😌 With Context Workspace |
|---|---|
| Two agents edit the same file. The last one to save wins. | The second one is refused, hears who holds the file, and works on something else until it is free. |
| Both build the same function, in two versions. | Each one knows what the others are asked to do and what they plan. |
| You close an agent midway. Its half-finished work is forgotten. | The next one finds its plan and its files. "Continue the unfinished work" is enough. |
| Each part works, but not together. | The last one to finish is told to test the whole. |
| You explain every decision again in every window. | Decisions are written down once, and every agent follows them. |

## 🚀 Quick start

You need [Node.js](https://nodejs.org) 22.14 or newer. Then two commands:

```sh
npm install -g context-workspace
context setup
```

`setup` finds the editors on your computer and connects each of them:

```text
  Claude Code  connected
  VS Code      connected
  Cursor       connected (its agent has to reserve files itself)
  Codex        not found
  OpenCode     connected
  Antigravity  connected
```

Restart your editors and work as always. To watch your agents, run:

```sh
context live
```

It adds only its own entries, keeps a copy of every settings file it changes, and `context setup --undo` takes all of it back.

## 🧩 What you get

| | |
|---|---|
| 🔒 **One agent per file** | The file an agent is changing is reserved for it, without the agent asking. It is free again when the agent hands over, closes or crashes, and at the latest 15 minutes after its last edit. |
| 🧠 **One shared memory** | Tasks, plans, decisions, open questions and handoffs, for every agent in the project, also tomorrow. |
| 🔁 **Nothing left behind** | Work that an agent left midway is found again, with its plan, its folder and its files, also in a git worktree. |
| 🧵 **Somebody checks the seams** | When two agents changed the same files, the last one is told to try both parts together before it finishes. |
| 🛑 **A stop, not only a hint** | An agent that is about to write a half-finished file a second time is stopped once and told whose work it is. |
| 📺 **A live view** | Every project, agent and file on one canvas in your browser. Drag, zoom, and see at once who is in whose way. |

<p align="center">
  <img src="docs/images/live.png" alt="The live view with two projects and five agents" width="92%">
</p>

## 🔍 How it works

```mermaid
flowchart LR
  A[Claude Code, Antigravity,<br>VS Code, OpenCode] -->|before every edit| H{Is the file free?}
  H -->|yes| R[Reserved for this agent.<br>The edit goes through]
  H -->|no| X[Refused, with who holds it<br>and until when]
  A <-->|tasks, plans, decisions,<br>unfinished work| S[(One small database<br>per project,<br>on your computer)]
  C[Cursor, Codex] <-->|the same, and their agents<br>ask for a file themselves| S
  S --> L[Live view<br>in your browser]
```

1. **Hooks** ask before every edit whether the file is free. The agent does not have to think of it, and cannot forget it. (Cursor and Codex have no such hooks here yet; see the table below.)
2. **Eleven small tools** ([MCP](https://modelcontextprotocol.io)) let agents write down and look up what matters: plans, decisions, handoffs.
3. **One SQLite file per project**, outside your repository, holds it all. Nothing in your project changes.

What an agent reads in those moments, word for word:

```text
BLOCKED: antigravity (you) #3cfa holds a lease on src/cart.ts … Work on something else, or tell the developer.
```

```text
NOT YET: src/engine.ts is part of work that another agent left half-finished. Nothing was changed. …
  Its plan: Supplier returns: 1) the engine, 2) its tests, 3) the dialog
  Its code is in its own copy of the project … Not committed: src/engine.ts.
```

```text
BEFORE YOU FINISH: you are the last one, so nobody else will test how these parts work together with yours …
```

### Editors

| Editor | Files are reserved by themselves | Shared memory |
|---|:---:|:---:|
| Claude Code | ✅ | ✅ |
| VS Code (Copilot agent) | ✅ | ✅ |
| OpenCode | ✅ | ✅ |
| Antigravity (app, IDE, `agy`) | ✅ | ✅ |
| Cursor | the agent is told to do it | ✅ |
| Codex | the agent is told to do it | ✅ |

Cursor and Codex are told to ask before they edit, but their agents can forget it. To make that less likely, paste [these few lines](docs/AGENT_INSTRUCTIONS.md) into the rules of your project. Any other editor that can use an MCP server gets the shared memory too: see [the setup guide](docs/SETUP.md#other-clients).

## 🧪 Tested in a real project

Not only with unit tests: real agents worked in a real shop application, and no prompt mentioned this tool.

| Test | Result |
|---|---|
| Antigravity built a cash drawer and OpenCode a customer wallet, started in the same second, both needing the same three core files | 11,753 new lines in 42 files, never two agents in one file, no line lost |
| Each agent changed a rule in the other one's half, then new chats took over | They used the new rules without being told |
| An agent was closed with 5 of 25 places done | Another one finished it from "continue the unfinished work in this project" |
| In a small demo shop, Claude Code and Antigravity each finished with all tests passing, but the report left out the other agent's part | Each was sent back once, found the gap, and closed it |

A very small model can still ignore good advice, but it cannot get past a refusal. Every change to this repository is tested on Windows and Linux, and the package is installed and tried on Windows, macOS and Linux.

## 🔐 Your data

- **The tool itself sends nothing anywhere.** There is no account, no server and no tracking; everything is stored on your computer. What your agents read from it goes to their AI providers, like everything else you show them.
- It keeps the first line of what you ask an agent, so that the others know what it is doing. Passwords and keys that it recognises are taken out before anything is stored.
- The live view is served to your own computer only.
- Your data is in the folder `.context-runtime` in your user folder. Delete it whenever you like.

## 🛠 Commands

| Command | What it does |
|---|---|
| `context setup` | Connects your editors. Run it again after you installed another one, updated this package or changed your Node version |
| `context setup --undo` | Takes all of it back |
| `context live` | Opens the live view of all projects |
| `context status` | Who holds which file in this project |

**Update:** `npm install -g context-workspace@latest`, then `context setup`, and restart your editors.<br>
**Remove:** `context setup --undo`, then `npm uninstall -g context-workspace`.

## 💬 Questions

<details>
<summary><b>Do I have to change my prompts?</b></summary>
<br>No. Agents are told by themselves who else is at work. To pick up what another agent left, write "continue the unfinished work in this project".
</details>

<details>
<summary><b>Does it slow my agents down?</b></summary>
<br>An edit takes up to half a second longer, because it is checked first. An agent takes many seconds to write one.
</details>

<details>
<summary><b>What happens when it breaks?</b></summary>
<br>Your editors go on as if it were not there. An edit then goes through unchecked, and nothing is blocked.
</details>

<details>
<summary><b>Two chats of the same program?</b></summary>
<br>In Claude Code and VS Code each chat counts as an agent of its own. In OpenCode and Antigravity all chats of one project count as one agent, so they do not block each other.
</details>

<details>
<summary><b>What can it not do?</b></summary>
<br>A file that a terminal command changes cannot be protected beforehand. In Claude Code, OpenCode and Antigravity it is reserved right afterwards, and the agent is told when somebody else holds it. And it works on one computer: agents on two computers do not see each other.
</details>

<details>
<summary><b>It says that the database does not run here</b></summary>
<br>You need Node.js 22.14 or newer. On Linux it also needs a system from about 2022 on (glibc 2.34, such as Ubuntu 22.04 or Debian 12).
</details>

## 🤝 Help and contribute

Something does not work, or you have an idea? [Open an issue](https://github.com/anshul-verma-creator/global-context-workspace/issues). To build it yourself, see [CONTRIBUTING.md](CONTRIBUTING.md). Every setting and every editor in detail: [the setup guide](docs/SETUP.md).

If it saves your day, a ⭐ helps others to find it.

## 📄 Licence

[MIT](LICENSE). The names and logos of the editors belong to their owners; this project is not affiliated with them.
