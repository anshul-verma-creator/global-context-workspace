# Changes

## 0.1.1

Update with `npm install -g context-workspace@latest`, then `context setup`, and restart your editors.

- 🛟 **No agent throws away another one's work with git.** `git stash`, `git checkout .`, `git restore`, `git reset --hard`, `git switch -f` and `git clean -f` are refused while they would take a changed file that another agent holds. Until now they went through and nobody was told. In Claude Code, VS Code, OpenCode and Antigravity. Thanks to the comment on LinkedIn that found it.
- 🔌 **`npx -y context-workspace mcp`** starts the server, for editors and MCP directories that only know the name of the package.
- 🐢 **Slow Windows PCs:** Antigravity's hook waits longer for Windows to name the program it runs in. When that took more than 8 seconds, it said nothing that time.

## 0.1.0

The first release. 🎉

```sh
npm install -g context-workspace
context setup
```

Without npm: `npm install -g https://github.com/anshul-verma-creator/global-context-workspace/releases/latest/download/context-workspace.tgz`

- 🔒 **One agent per file.** Claude Code, VS Code (Copilot agent), OpenCode and Antigravity reserve every file they change, by themselves. Cursor and Codex get the tools to do it.
- 🧠 **One shared memory** for all agents of a project: tasks, plans, decisions, questions and handoffs.
- 🔁 **Unfinished work is found again.** The next agent gets the plan and the files of one that was closed midway.
- 🛑 **A stop, not only a hint**, before an agent writes a half-finished file a second time.
- 🧵 **The last one checks the whole** when two agents changed the same files.
- 📺 **`context live`** shows every project, agent and file in your browser.
- ↩️ **`context setup --undo`** takes all of it back.

You need Node.js 22.14 or newer; on Linux also a system from about 2022 on. The package was installed and tried on Windows, macOS and Linux. The editors themselves were tried on Windows only.
