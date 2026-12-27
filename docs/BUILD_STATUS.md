# Global Context Workspace — Build Status

_Last updated: 2026-12-27, together with the hooks for Antigravity, the stop at half-finished files and the check of files that two agents changed._

This document replaces an earlier version that claimed all 30 phases were complete and 202 of 202 tests passing. That claim was not true. Everything below is taken from commands run on 2026-11-12, 2026-11-28, 2026-12-22 or 2026-12-23, or from reading the cited file. Where a number appears it was pasted from command output, not typed.

The audit behind the status words is `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md`. Its `LE-xx` ids are used below.

## Current state

- Current phase: Build Plan phases 0 to 30 have been built in some form. None of the later phases is closed against its acceptance criteria except where the matrix says `Working`.
- Milestone: M0 and M1 are implemented and tested (M0 closes when CI is green on GitHub). M1 is proven by real-process tests; it has also been run with two different real clients (see "Local multi-agent — real clients"). M2 is started: Claude Code can be stopped from editing a file another agent holds (see "Edit hook — real Claude Code sessions"), and a new Claude Code session is given the shared context when it starts (see "Session-start hook — real Claude Code sessions"). The rest of M2 is not built.
- Release state: the local multi-agent server is usable on one machine (`docs/LOCAL_SETUP.md`). The cloud server is not releasable: it has no authentication (LE-60) and nothing connects a local runtime to it (LE-63).

## Tests run

### 2026-12-23, with the session-start hook (current)

Command: `pnpm -r --no-sort --no-bail --workspace-concurrency=4 test`, after `pnpm build`, keeping the lines with `Test Files` and `Tests`. The two extra options only run packages side by side. Output, verbatim (ANSI colour codes removed):

```text
apps/vscode-extension test:  Test Files  1 passed (1)
apps/vscode-extension test:       Tests  3 passed (3)
packages/context-compiler test:  Test Files  1 passed (1)
packages/context-compiler test:       Tests  21 passed (21)
apps/server test:  Test Files  1 passed (1)
apps/server test:       Tests  14 passed (14)
packages/database test:  Test Files  2 passed (2)
packages/database test:       Tests  53 passed (53)
packages/events test:  Test Files  3 passed (3)
packages/events test:       Tests  30 passed (30)
apps/cli test:  Test Files  3 passed (3)
apps/cli test:       Tests  32 passed (32)
packages/protocol test:  Test Files  1 passed (1)
packages/protocol test:       Tests  17 passed (17)
packages/retrieval test:  Test Files  1 passed (1)
packages/retrieval test:       Tests  23 passed (23)
packages/security test:  Test Files  2 passed (2)
packages/security test:       Tests  26 passed (26)
packages/shared test:  Test Files  3 passed (3)
packages/shared test:       Tests  55 passed (55)
packages/steno test:  Test Files  1 passed (1)
packages/steno test:       Tests  15 passed (15)
packages/runtime test:  Test Files  10 passed (10)
packages/runtime test:       Tests  101 passed (101)
packages/e2e-tests test:  Test Files  10 passed | 2 skipped (12)
packages/e2e-tests test:       Tests  89 passed | 13 skipped (102)
apps/mcp test:  Test Files  6 passed | 1 skipped (7)
apps/mcp test:       Tests  117 passed | 4 skipped (121)
```

Totals, summed from the output above with a script: 45 test files passed, 3 skipped; 596 tests passed, 17 skipped, 613 total. The skipped tests are the two groups described under "2026-12-22, before the edit hook".

The same command gave the same test counts with `TEMP` and `TMP` set to a Windows short path (`...\120995~1\SCRATC~1\ALONGF~1`). `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. This was run on Windows only; CI has not run on this change.

Later the same day, with ended intents left out of retrieval: 5 more tests in `packages/retrieval` (28) and 1 more in `apps/mcp` (118 passed, 4 skipped), every other count unchanged, so 602 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. Windows only, normal `TEMP`.

Later still, with `context live`: 24 more tests in `apps/cli` (56), every other count unchanged, so 626 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. Windows only, normal `TEMP`.

With the live view redrawn as a canvas of all projects: 64 tests in `apps/cli` and 92 passed, 13 skipped in `packages/e2e-tests`, every other count unchanged, so 637 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. In the full run, next to the type checks, lint and four test agents, three speed benchmarks of `packages/e2e-tests` were too slow; that package passed when run alone afterwards. Windows only, normal `TEMP`.

With the files of killed agents freed and a git repository in the user folder ignored: 67 tests in `apps/cli`, 54 in `packages/database`, 104 in `packages/runtime` and 93 passed, 13 skipped in `packages/e2e-tests`, every other count unchanged, so 645 passed, 17 skipped. `pnpm -r typecheck` and `pnpm -r lint` exit 0. `packages/e2e-tests` was run after the others, alone, because of its speed benchmarks. Windows only, normal `TEMP`.

### 2026-12-24, after the first test in real editors

Antigravity 2.0.11 and VS Code 1.148.0 (Copilot agent) worked on a small web page in one folder without git, each told by prompt to use the tools: VS Code read Antigravity's decision, was blocked from the file Antigravity held, and carried on from its handoff. Four faults showed and are fixed:

- Antigravity starts one server in its own program folder, so it was in a project of its own. A server started outside a project now asks for `project` with every call.
- VS Code appeared twice, once for a connection it never used. That one is left out.
- The clients call themselves `antigravity-client` and `vscode-agent-host`. They are now `antigravity` and `vscode`.
- Files changed by terminal commands did not show. The new hook `shell-changes` holds them afterwards.

Checked with real Claude Code 2.1.317 sessions (Haiku) in a throwaway repository with a temporary `CONTEXT_HOME`: one whose server was started in Antigravity's program folder filled in `project` unasked; one that ran a build script held the new file within seconds, and was told that the script had changed a file another agent held. Not yet checked: the fixed version in Antigravity and VS Code themselves.

Tests: 68 in `apps/cli`, 109 in `packages/runtime`, 122 passed and 4 skipped in `apps/mcp`, 98 passed and 13 skipped in `packages/e2e-tests`, every other count unchanged, so 660 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. Windows only, normal `TEMP`.

Later the same day, with idle agents left out of the live view: 70 tests in `apps/cli`, 55 in `packages/database` and 103 passed, 13 skipped in `packages/e2e-tests`, every other count unchanged, so 668 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. Windows only, normal `TEMP`.

### 2026-12-24, agents that are not told to use the tools

Antigravity 2.0.11 and VS Code 1.151.1 (Copilot agent, MAI Code 2 Flash) changed the same three files of a small web page at the same time, with prompts that did not mention this project. Antigravity announced a plan, took the leases, wrote a handoff and released them unasked. VS Code never called a tool: its session log shows only the tool names, behind tool search, and nothing of the server's instructions. It changed the files after Antigravity had read them and before Antigravity took the leases. Nothing was lost, because Antigravity noticed in time. Two changes follow from it:

- `install-hooks --vscode` checks every edit of the VS Code agent, holds the files, and tells a new chat about the others.
- `context_lease` says so when the file it hands out changed in the last ten minutes.

Checked with the agent program of VS Code 1.151.1 (`copilot-runtime.exe`) and a scripted model on this computer, with a temporary `COPILOT_HOME` and `CONTEXT_HOME`:

| Case | Result |
|---|---|
| Another agent holds `index.html`; the chat edits it, then two free files | First refused and unchanged, the others changed and held |
| A second chat edits a file the first one holds | Refused |
| A patch for two files, one of them held by another chat | Refused as a whole, neither changed |
| A hook started without a shell whose script is missing | Every edit refused, which is why ours start through one |
| Our way of starting it, with the script or Node missing | Every edit goes ahead |

Not yet checked: these hooks inside the VS Code window with a real model, and on macOS or Linux with the real agent program.

Tests: 76 in `apps/cli`, 110 in `packages/runtime`, 123 passed and 4 skipped in `apps/mcp`, 109 passed and 13 skipped in `packages/e2e-tests`, every other count unchanged, so 682 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. Windows only, normal `TEMP`.

### 2026-12-26, a feature shared by two agents in a real project

Antigravity (Gemini) was asked for the logic of partial returns in a shop application of 81 files, OpenCode 1.19.5 (Nemotron 3.5 Lightning, free) at the same moment for the screens. Neither prompt mentioned the other agent or this project. **It failed**: both built the logic, in two versions.

- Antigravity called `context_current` once, with its task. The answer was `steno:v1 dict:v1`, the empty form of the shared context, although OpenCode was at work. It called no tool after that. It had not read the instructions, which it keeps in a file of its own.
- Antigravity worked in a git worktree, so no file of one agent was in the way of the other.
- The session of OpenCode does not mention our tools once.

What changed:

- `context_current` starts with who is at work, on what and in which folder, and how to work together. The task it is given is told to the others.
- Every session keeps its task, the first line of the request without secrets, and its folder (migration 16). A new task and a new plan are news for the others with their next tool call. Before, two agents that announced plans for different files at the same time never heard of each other.
- `install-hooks --opencode` adds a plugin that checks edits, holds files, and tells the model about the others, whatever the model does.
- A field name that a tool does not know is reported; it was dropped without a word.
- The secret filter knows newer key formats, and a second private key right after a first one is blocked too.

The same two requests again, with OpenCode 1.18.30 and a scripted model, and the calls Antigravity had made: Antigravity's first answer names OpenCode and its task; the model of OpenCode is told Antigravity's task and decisions without asking; its edit of a file Antigravity holds is refused; a terminal command that changes that file is reported.

**The second try with real models passed**, later the same day: Antigravity 2.0.11 (Gemini) and OpenCode 1.19.5, now with Gemini 4 Carbon instead of Nemotron, the same two prompts at the same moment. OpenCode asked who was at work 18 seconds before Antigravity connected and was told nobody; 22 seconds after that, the plugin added the news to the result of a file it read. It planned the screens only, waited for the logic, read it in Antigravity's worktree and used it. One version of the logic; 34 of 36 changed files were held by the agent that changed them, the other two were a new test file; no file held by both at once. After 38 minutes type check, 45 tests and build passed. Checked from outside: 400 invoices returned in 917 random parts add up to the paisa, 12 forbidden returns changed nothing. Whether a weak model does the same is still open.

Four things it showed are fixed: OpenCode wrote 1400 finished lines again instead of copying the files, so agents are told to copy; the live view listed a plan once for each file and kept replaced ones; it called an agent that read or thought idle; and a build file of the TypeScript compiler was held.

Stress run on a copy of the same project, on real servers over stdio, a third of them in a worktree: 12 agents for 40 s, 6356 calls, 2074 edits under a lease, 1021 refusals, 23 agents killed while they held a file. No file had two holders, none was overwritten by another agent, no call failed. A killed agent's file was free after 4 to 1626 ms. Median answer 4 ms, 95th percentile 284 ms, slowest 4.0 s; before these changes 3 ms, 220 ms and 2.7 s.

Tests: 85 in `apps/cli`, 56 in `packages/database`, 125 in `packages/runtime`, 128 passed and 4 skipped in `apps/mcp`, 112 passed and 13 skipped in `packages/e2e-tests`, every other count unchanged, so 715 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. Windows only, normal `TEMP`.

### 2026-12-26, work that an agent left unfinished

Rehearsed on real servers over stdio in a copy of the shop application: Antigravity plans supplier returns in a git worktree, writes half of the logic and is killed; then OpenCode is asked to "continue the unfinished work in this project". **It failed**: OpenCode was told that no other agent is at work. It got the plan, for two hours only, and heard neither that the work had stopped midway nor where the half-written files were.

What changed:

- `context_current` and the hooks of Claude Code, VS Code and OpenCode list the work of agents that are gone and did not hand over: who, when, the task, the plan, the folder, and the files or commits that the newcomer does not have yet. What is committed, or has the same content in the newcomer's folder, counts as finished, and so does a file that another agent claimed later and committed (`packages/runtime/src/unfinished-work.ts`, and `unfinished-text.ts` for the wording). Git gets 1.5 seconds for all questions together.
- A handoff closes the work of a session, and so does `context_resolve` with the id the work is listed with (migration 17). A new task or plan opens it again.
- The plan of an agent that is gone claims nothing: nobody is warned about it or told to wait.
- Agents at work hear once that another one stopped. A killed process says nothing itself, so whoever looks next writes its end down, as with its leases.
- An agent that names the main folder first and its worktree later is recorded in the worktree.

The same rehearsal again: with its first message, and from `context_current`, OpenCode gets the task, the plan, the worktree, the two uncommitted files and the id to close it with. A lease on a planned file is free, without a warning. Not yet checked: whether a real model goes on from there, and closes the work when it is done.

Two reviews then played some thirty cases on real servers and stores, and found false and harmful advice, all corrected with tests:

- Half-written files were to be copied over newer versions, committed or not, of a third agent or the user. Now those files are named, with the words not to copy over them.
- Another chat of the same program hid the work, and its handoff closed it. Now only the same conversation counts as the same agent.
- Files that the user had changed in the main checkout were given to an agent that had only answered a question. Now what nobody announced counts only in a worktree of its own.
- "Nothing is written yet" was said although files were there: of another name, or in a worktree the agent had not named last. Now other worktrees are looked at, and changes that nobody announced are named.
- Finished chats pushed the really unfinished work out of the list. Now the surest come first, the rest is counted, and chats that most likely did their job get one line.
- A submodule or a very large file counted as taken over, an unrelated commit ended a plan without files, a resumed conversation lost the claims of its plan, and the plan of a finished agent was shown as open for two hours.

Limits: when git gives no answer in time, as on a very busy computer, only the plan and the files the agent held are named. Files outside the plan and the leases of an agent are not found in a worktree that it never named. Commits of others that were merged into a worktree count as work of the agent there, but the entry says that it may be finished. A server that a client starts again without the id of its conversation is a new agent, so its earlier work is listed until it is closed.

Tests: 89 in `apps/cli`, 61 in `packages/database`, 164 in `packages/runtime`, 138 passed and 4 skipped in `apps/mcp`, 119 passed and 13 skipped in `packages/e2e-tests`, every other count unchanged, so 780 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. Three full runs before the corrections, next to other programs, each had one or two failures because git or a server answered too late, and a new test that depended on the millisecond was corrected; the run after the corrections had no failure. Windows only, normal `TEMP`.

Later, on 2026-12-27: the first field test of this with `agy --hub` failed. Antigravity had been started in one project and was working in another, and the server answered for the first one. The server now asks Antigravity for its project with every call, wherever it was started. 1 more test in `apps/mcp` (139 passed, 4 skipped); `packages/e2e-tests` unchanged (119 passed, 13 skipped). One other test of `apps/mcp` failed once while three suites ran side by side and passed in ten later runs; the reason was not found.

Second try of the same field test: OpenCode was closed midway, and Antigravity, told only to continue the unfinished work, finished it from its plan and files, kept them, and closed it. The next test, a changed decision, showed that the old decision stayed in force: the shared context names objects by the first eight characters of their id, the agent replaced the decision by that, and the server accepted only the full id and said nothing. The start of an id now does in `context_report_decision`, `context_get` and `context_resolve`, and a decision that is to replace an unknown one is refused. 1 more test in `apps/mcp` (140 passed, 4 skipped). On GitHub, one of the four runs of this change failed: two decisions written in the same millisecond were listed in either order. Objects are now ordered by the time and then by when they were stored; 1 more test in `packages/database` (62 passed).

### 2026-12-27, the field test in a real project, and what it asked for

Antigravity 2.0.11 (`agy --hub`) and OpenCode 1.19.5 worked in the shop application through their own interfaces, with prompts that did not mention this project. After the two rounds above:

| Test | Result |
|---|---|
| Both change the same file at the same moment | Passed: one was refused, waited, and built on the other's version |
| Antigravity is closed midway in its own worktree; OpenCode with Gemini 4 Carbon is told only to continue | Passed: it found the files, copied them, finished code, tests and pages |
| The same with a weak model, Nemotron 3.5 Lightning | **Failed**: it was told of the work and where its files are, and wrote a second version. Its first edit was in the file that was left half-finished |
| VS Code window, Copilot agent | Passed: an edit was refused while another agent held the file, and went through afterwards |
| Large: cash drawer and customer wallet at the same time, changed rules, a month closing left midway | Passed at the first try: 11,753 new lines in 42 files, 150 of 168 changes held, never two holders, no line of one agent lost by the other |

The large test showed three gaps, and this change closes them:

- **A hint is not enough.** The first change of a file that an absent agent left half-finished is refused once, with what is needed to go on (`stopAtUnfinished` in `packages/runtime/src/unfinished-text.ts`). It holds for the hooks of all four clients and for `context_lease`.
- **Nobody looked at the seams.** Both parts were right, but the day report left out the wallet. The last of two agents that changed the same files at the same time is told to test the whole (`packages/runtime/src/seams.ts`), at the end of its turn in Claude Code, VS Code and Antigravity, with its handoff otherwise.
- **Antigravity did not hold files it created.** All 18 gaps were such files. `install-hooks --antigravity` checks and holds every file it writes, whatever its model does (`apps/cli/src/hooks/antigravity.ts`). Its session now belongs to the program and not to our server, which knows a project only after the first tool call there.

Checked with real models in a throwaway shop of two files, with a scripted second agent and a temporary `CONTEXT_HOME`:

| Case | Without | With |
|---|---|---|
| Antigravity (agy 1.6.4, Gemini) is asked for something an absent agent has half finished in its worktree | It was told so, and wrote its own version with other names | Refused once; it read and copied the file, and completed it as planned |
| The same with an unrelated task in that file | - | Refused once, then the same edit went through |
| Another agent adds a wallet to the same file meanwhile, and the day report does not show it | - | Antigravity, and Claude Code 2.1.317 with Haiku, had finished with all tests passing. Each was sent back once, added the wallet to the report, and tested a case through both parts |

The answer that makes VS Code go on was read in the type definitions of its agent program (`AgentStopHookOutput`), not tried in its window. The Antigravity app and IDE read the same file as the command line; only the command line was tried.

Three reviews found twelve faults, all corrected with tests, among them: three unrelated absent agents hid the one that mattered; a file was refused twice, or although somebody had finished it; closing our server freed the files of a running Antigravity; a second project in its window was not covered; and the check of the seams came when two agents had only worked one after the other, came again after a mere search, and came to the first agent when the last one had done it.

One more weakness showed while many tests ran at the same time: when git took more than three seconds, a folder counted as another project, and an edit went unchecked. Git now has ten.

Another showed on GitHub: Windows soon gives the number of a closed program to a new one, so a closed Antigravity could look as if it still ran, in about four of a hundred cases on a computer with 400 programs. When somebody asks what is unfinished, a program that started after the last sign of life no longer counts as that Antigravity (`endReplaced` in `packages/runtime/src/agent-session.ts`).

An edit in the shop application takes 0.4 to 0.5 seconds with the hook of Antigravity, a message 2.3 seconds, of which one goes into finding the program on Windows. The other hooks take as long as before.

Tests: 93 in `apps/cli`, 64 in `packages/database`, 194 in `packages/runtime`, 140 passed and 4 skipped in `apps/mcp`, 139 passed and 13 skipped in `packages/e2e-tests`, every other count unchanged, so 839 passed, 17 skipped. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0. `packages/e2e-tests` was run after the others, in three parts side by side and its speed benchmarks alone. Windows only, normal `TEMP`.

### 2026-12-27, one package for npm

`packages/npm` holds the package `context-workspace`: the command, the server, the plugin of OpenCode and the page of the live view, bundled into 116 kB, with `better-sqlite3` as its only dependency. `context setup` enters the server and the hooks for every editor it finds and keeps a copy of each settings file; `context setup --undo` takes them out again (`apps/cli/src/setup`). It has not been published.

`better-sqlite3` went from 11.10 to 13.2: the old one has ready-made builds for no Node newer than 22 and runs a script when it is installed, the new one brings one build for each system that fits every Node from 22.14 on, and needs no script.

`packages/npm/smoke.mjs` installs the packed file with `npm install --global` below a temporary folder, runs `setup` with settings of its own, starts the server and a hook by exactly what was entered, opens the live view, and undoes everything. CI runs it on Ubuntu with Node 22 and 26, and on Windows and macOS with Node 24. Not tried: an editor on macOS or Linux.

Two reviews found twelve faults, all corrected, among them: setting up again took away what a user had added to the entry for Codex; undoing left the hooks when the other file could not be read; and nobody was told on a system where the database does not run. `setup` now tries the database first, and reads a TOML file again after each change.

Setting up and undoing on a copy of nine real settings files changed nothing but our own entries.

GitHub then showed that agents which start at the same moment in a project without a store could fail with "database is locked": SQLite does not wait when several switch a new file to WAL. With five at once it was 2 of 125 starts before, and 52 of 125 with the new `better-sqlite3`. Whoever comes second now tries again (`packages/database/src/local-db.ts`): 320 of 320 with eight at once.

Tests: 13 more in `apps/cli` (104 passed, 2 skipped on Windows) and 1 more in `packages/e2e-tests` (140 passed, 13 skipped), every other count unchanged. `pnpm build`, `pnpm -r typecheck` and `pnpm -r lint` exit 0.

### 2026-12-22, with the edit hook

Command: `pnpm -r --no-bail test 2>&1 | grep -E "Test Files|Tests "` after `pnpm build`. Output, verbatim (ANSI colour codes removed):

```text
packages/shared test:  Test Files  3 passed (3)
packages/shared test:       Tests  53 passed (53)
packages/protocol test:  Test Files  1 passed (1)
packages/protocol test:       Tests  17 passed (17)
packages/steno test:  Test Files  1 passed (1)
packages/steno test:       Tests  15 passed (15)
packages/security test:  Test Files  2 passed (2)
packages/security test:       Tests  26 passed (26)
packages/database test:  Test Files  2 passed (2)
packages/database test:       Tests  53 passed (53)
packages/events test:  Test Files  3 passed (3)
packages/events test:       Tests  30 passed (30)
packages/retrieval test:  Test Files  1 passed (1)
packages/retrieval test:       Tests  23 passed (23)
packages/context-compiler test:  Test Files  1 passed (1)
packages/context-compiler test:       Tests  21 passed (21)
apps/server test:    ✓ apps/server - Route Tests > Events Route (/api/v1/events) > rejects malformed request body with 400 380ms
apps/server test:  Test Files  1 passed (1)
apps/server test:       Tests  14 passed (14)
packages/runtime test:  Test Files  10 passed (10)
packages/runtime test:       Tests  101 passed (101)
apps/vscode-extension test:  Test Files  1 passed (1)
apps/vscode-extension test:       Tests  3 passed (3)
apps/cli test:  Test Files  2 passed (2)
apps/cli test:       Tests  11 passed (11)
apps/mcp test:  Test Files  6 passed | 1 skipped (7)
apps/mcp test:       Tests  117 passed | 4 skipped (121)
packages/e2e-tests test:  Test Files  9 passed | 2 skipped (11)
packages/e2e-tests test:       Tests  77 passed | 13 skipped (90)
```

Totals, summed from the output above with a script: 43 test files passed, 3 skipped; 561 tests passed, 17 skipped, 578 total. The 17 skipped tests are the two groups described in the next block.

The same command passed with the same counts with `TEMP` and `TMP` set to a Windows short path (`...\033405~1\SCRATC~1\ALONGF~1`), which is how Windows CI runs. `pnpm build`, `pnpm typecheck` and `pnpm lint` exit 0. This was run on Windows only; CI has not run on this change.

Later the same day, with `install-hooks --user`: 7 more tests in `apps/cli` (18), every other count unchanged, so 568 passed, 17 skipped. `pnpm typecheck` and `pnpm lint` exit 0. Windows only, normal `TEMP`.

### 2026-12-22, before the edit hook

Command: `pnpm -r --no-bail test 2>&1 | grep -E "Test Files|Tests "` after `pnpm build`. The grep keeps the `skipped` counts, so skips are visible. Output, verbatim (ANSI colour codes removed):

```text
packages/shared test:  Test Files  3 passed (3)
packages/shared test:       Tests  53 passed (53)
packages/protocol test:  Test Files  1 passed (1)
packages/protocol test:       Tests  17 passed (17)
packages/steno test:  Test Files  1 passed (1)
packages/steno test:       Tests  15 passed (15)
packages/security test:  Test Files  2 passed (2)
packages/security test:       Tests  26 passed (26)
packages/database test:  Test Files  2 passed (2)
packages/database test:       Tests  47 passed (47)
packages/events test:  Test Files  3 passed (3)
packages/events test:       Tests  30 passed (30)
packages/retrieval test:  Test Files  1 passed (1)
packages/retrieval test:       Tests  23 passed (23)
packages/context-compiler test:  Test Files  1 passed (1)
packages/context-compiler test:       Tests  21 passed (21)
apps/server test:  Test Files  1 passed (1)
apps/server test:       Tests  14 passed (14)
packages/runtime test:  Test Files  8 passed (8)
packages/runtime test:       Tests  91 passed (91)
apps/vscode-extension test:  Test Files  1 passed (1)
apps/vscode-extension test:       Tests  3 passed (3)
apps/mcp test:  Test Files  6 passed | 1 skipped (7)
apps/mcp test:       Tests  114 passed | 4 skipped (118)
packages/e2e-tests test:  Test Files  8 passed | 2 skipped (10)
packages/e2e-tests test:       Tests  62 passed | 13 skipped (75)
```

Totals, summed from the output above with a script (not typed by hand): 38 test files passed, 3 skipped; 516 tests passed, 17 skipped, 533 total.

The 17 skipped tests are the same two groups as before:

- 13 in `packages/e2e-tests/tests/live/`. They need a running server with PostgreSQL and Redis and run only when `CONTEXT_LIVE_URL` is set.
- 4 in `apps/mcp/tests/cloud-backend.test.ts`. They run only when PostgreSQL is reachable.

So no test in this repository has been run against a real PostgreSQL or Redis as of this date (LE-35). The local multi-agent tests in `packages/e2e-tests/tests/local-multi-agent.test.ts` do not use fakes: each agent is a separate `node apps/mcp/dist/cli.js` process sharing one `CONTEXT_HOME`.

Other commands run on 2026-12-22, all exit 0: `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`. `pnpm typecheck` does not check `packages/e2e-tests/tests` (see Known issues). The CI workflow `.github/workflows/ci.yml` runs the same sequence on `ubuntu-latest` and `windows-latest`, with `--no-bail` on the tests so that one failing package does not hide the others (first run: see LE-36 below).

### History

The earlier block, from before milestone M1. Superseded by the one above; kept for comparison.

#### 2026-11-12

Command: `pnpm -r --no-bail test 2>&1 | grep -E "Test Files|Tests "` after `pnpm build`. The grep keeps the `skipped` counts, so skips are visible. Output, verbatim (ANSI colour codes removed):

```text
packages/shared test:  Test Files  2 passed (2)
packages/shared test:       Tests  25 passed (25)
packages/protocol test:  Test Files  1 passed (1)
packages/protocol test:       Tests  17 passed (17)
packages/security test:  Test Files  2 passed (2)
packages/security test:       Tests  26 passed (26)
packages/steno test:  Test Files  1 passed (1)
packages/steno test:       Tests  12 passed (12)
packages/database test:  Test Files  1 passed (1)
packages/database test:       Tests  33 passed (33)
packages/events test:  Test Files  2 passed (2)
packages/events test:       Tests  15 passed (15)
packages/retrieval test:  Test Files  1 passed (1)
packages/retrieval test:       Tests  19 passed (19)
packages/context-compiler test:  Test Files  1 passed (1)
packages/context-compiler test:       Tests  12 passed (12)
packages/runtime test:  Test Files  3 passed (3)
packages/runtime test:       Tests  23 passed (23)
apps/server test:  Test Files  1 passed (1)
apps/server test:       Tests  14 passed (14)
apps/vscode-extension test:  Test Files  1 passed (1)
apps/vscode-extension test:       Tests  3 passed (3)
apps/mcp test:  Test Files  2 passed | 1 skipped (3)
apps/mcp test:       Tests  28 passed | 4 skipped (32)
packages/e2e-tests test:  Test Files  7 passed | 2 skipped (9)
packages/e2e-tests test:       Tests  49 passed | 13 skipped (62)
```

Totals, summed from the output above with `awk` (not typed by hand): 25 test files passed, 3 skipped; 276 tests passed, 17 skipped, 293 total.

What the 17 skipped tests are:

- 13 in `packages/e2e-tests/tests/live/` (`live-integration.test.ts`, `workflow-live.test.ts`). They need a running server with PostgreSQL and Redis and run only when `CONTEXT_LIVE_URL` is set.
- 4 in `apps/mcp/tests/cloud-backend.test.ts`. They run only when PostgreSQL is reachable.

So no test in this repository has been run against a real PostgreSQL or Redis as of this date. The server, cloud-backend and lease tests that do run use hand-written fakes (`createMockSql`, `vi.fn`), see LE-35.

Other commands run on 2026-11-12, all exit 0: `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`. The CI workflow `.github/workflows/ci.yml` runs the same sequence on `ubuntu-latest` and `windows-latest`. It has not yet run on GitHub.

## Phase matrix (Build Plan phases 0 to 30)

Status words:

- `Working`: used by a running entry point and tested.
- `Library only`: code and unit tests exist, but no entry point calls it, or the part the phase needs is not called.
- `Stub`: a skeleton, a local-only stand-in, or something proven only against fakes or simulation.
- `Missing`: no code.

A phase takes the status of its weakest required part. The evidence line names that part. Tests that "use mocks" replace PostgreSQL or Redis with fakes. Phase numbers and names follow `docs/04_AI_AGENT_BUILD_PLAN.md`.

| Phase | Name | Status | Evidence |
|---|---|---|---|
| 0 | Project foundation | Working | `pnpm build`, `typecheck`, `lint` and `test` exit 0 (CI in `.github/workflows/ci.yml`). Weakest part: `docker-compose.yml` exists but was not started in this audit, and there is no `infra/` directory (LE-40). |
| 1 | Protocol package | Library only | `packages/protocol/src/validation.ts` (17 tests). Checked again 2026-11-28: nothing at runtime calls `validateContextEvent` (neither `ContextWriter` nor the server's event route, which uses a zod body check, LE-72); it is called only in tests. |
| 2 | Local SQLite runtime | Working | `apps/mcp/src/local-agent-context.ts` (run by `cli.js`) discovers the repository (`packages/runtime/src/repo-identity.ts`), opens `<CONTEXT_HOME>/repos/<16 hex>/local.db` in WAL mode, and writes repository, capsule, session, events, outbox rows, context objects and relations through `ContextWriter`. Tests: `packages/database/tests/database.test.ts` (events by session, outbox reset on restart), `packages/e2e-tests/tests/local-multi-agent.test.ts` ("data survives restart", "agent in a subdirectory sees the repo", "agents in two worktrees share and collide"). The outbox is filled but never drained (phase 8, LE-63). |
| 3 | Raw chunk storage | Library only | `packages/events/src/chunk-store.ts`; imported only by `packages/events/tests/events.test.ts` (LE-54). |
| 4 | Event normalization | Library only | `packages/events/src/adapters/*` (`packages/events/tests/agent-adapter.test.ts`) reshape event objects; no app imports them and nothing watches files, Git or a terminal (LE-50). |
| 5 | Secret filtering | Library only | `packages/security/src/secret-filter.ts`; applied on server ingestion (`apps/server/src/routes/events.ts`) and now on every MCP write through `ContextWriter` (`packages/runtime/tests/context-writer.test.ts`, "redacts an AWS key before anything is stored"; LE-08 closed). Weakest part: "support workspace configuration" is not met, because the server passes `{}` to the filter so no workspace configuration is ever loaded. |
| 6 | Cloud Context Server | Library only | `apps/server/src/routes/events.ts` POST/GET `/api/v1/events` (14 tests, mocks). Weakest part: no code sends events to it from a runtime (`SyncClient` is constructed only in tests, LE-63) and the server has no authentication or repository authorization (LE-60). |
| 7 | Redis realtime system | Library only | `apps/server/src/redis/event-stream.ts` and `routes/realtime.ts` (mocks). Weakest part: live state is never written outside the unwired `StateRebuilder`; the WebSocket polls Redis every 500 ms with no subscribe, ack or auth (LE-71). |
| 8 | Offline synchronization | Library only | `packages/runtime/src/outbox-processor.ts`, `sync-client.ts` (tested in `offline-sync.test.ts`). Default delivery function returns `false` and `SyncClient` is constructed by no app (LE-63); sync sends fixed `ws_default`/`user_default`/`device_default` identity (LE-64). |
| 9 | Capsules and session attachment | Stub | Repository detection, capsule creation and session open now run in `apps/mcp/src/local-agent-context.ts`; each agent process gets its own session identity (`local-multi-agent.test.ts`, "two different agents share memory"; `packages/runtime/tests/runtime.test.ts`, "multiple sessions in same repo do not interfere"), which meets the acceptance sentence. Weakest part: capsule matching and naming from the native chat are not implemented (LE-56): every process creates a new capsule named from the agent kind and the time (or `CONTEXT_CAPSULE_NAME`), `findOrCreate` is not called, and capsule relationships and lifecycle are not used. |
| 10 | Live repository state | Library only | `apps/server/src/redis/state-rebuilder.ts` (mock test in `server.test.ts`); exported but never constructed by the server, so the live-state endpoint returns nothing a running server wrote. |
| 11 | Lease/conflict engine | Stub | A Claude Code edit of a file another agent holds is refused before it happens (`apps/cli/src/edit-check.ts`, `packages/e2e-tests/tests/edit-hook.test.ts`); other clients still have to ask. Local path works across processes: durable leases with TTL, renew, release, resource normalization and severity rules (`packages/database/src/leases-store.ts`, `packages/runtime/src/conflict-engine.ts`, `apps/mcp/src/tool-handlers.ts`). Tests: `local-multi-agent.test.ts` ("second agent is blocked on a leased file", "spelling variants collide", "lease race, 20 rounds", "killed agent's lease ends at once", "clean exit frees leases at once"). Weakest part: conflicts are not pushed to other agents as they happen; the local handlers do write `lease.acquired` and `lease.conflict` events, but an agent sees a conflict, or the loss of its own lease (`LEASE LOST:`), only on its next tool call (`apps/mcp/src/notices.ts`, `apps/mcp/src/lease-watch.ts`), and the server's `apps/server/src/leases/lease-engine.ts` is mocks only, check-then-insert (LE-70). |
| 12 | Context objects | Working | A decision is created, retrieved, related to resources, superseded and traced to its source event: `ContextWriter` stores the event first and `projectEvent` (`packages/events/src/projector.ts`) derives the object with `provenance.sourceEventIds`. Tests: `packages/events/tests/projector.test.ts`, `packages/runtime/tests/context-writer.test.ts`, `apps/mcp/tests/local-mcp-server.test.ts` (supersession through `supersedesId`). LE-14 closed. Only declared kinds have a producer today; the other types are definitions until milestone M2. |
| 13 | Deterministic context promotion | Missing | What works: declared intents, decisions, questions, assumptions, placeholders, handoffs and tasks become objects deterministically (`packages/events/src/projector.ts`, `projector.test.ts`), and `requiresConfirmation` is stored on decisions. What does not: no rule produces error or test candidates from events, and `checkPromotion` (`packages/context-compiler/src/promotion.ts`) is still called by no app (LE-53), so nothing is promoted or confirmed. The missing error and test rules decide the status. |
| 14 | Placeholder system | Library only | Agent declarations work: `context_report_placeholder` registers one, retrieval returns its status and intended replacement (`packages/runtime/src/placeholders.ts`, `apps/mcp/src/tool-handlers.ts`), and `context_resolve` marks it resolved (`local-mcp-server.test.ts`). Weakest part: static/code-signal detection is not wired, since `scanContentForPlaceholders` is fed by nothing (LE-52); `PlaceholderManager.transition` and the candidate and confirmed states are never reached. |
| 15 | Handoff system | Working | `packages/runtime/src/handoffs.ts`, used by `context_handoff` in `apps/mcp/src/tool-handlers.ts`. Agent A creates a handoff and agent B retrieves it, across real processes and across a restart (`local-multi-agent.test.ts`, "data survives restart"; `packages/runtime/tests/placeholders-handoffs.test.ts`). |
| 16 | Retrieval engine | Missing | Stages 1 to 3 and reranking run locally (`packages/retrieval/src/retrieval-engine.ts`, used by `context_current` and `context_search`). Exact-resource matches are now added to candidates, scoped and type-filtered (LE-19 closed; `packages/retrieval/tests/retrieval.test.ts`, "adds exact resource matches that the scope stage missed"). Weakest part, unchanged: no PostgreSQL full-text stage and no pgvector stage; Postgres migrations create no vector column or index (LE-73). |
| 17 | Retrieval evaluation | Missing | No evaluation dataset or reproducible benchmark; telemetry records no precision or recall (LE-80). |
| 18 | Context compiler | Stub | `packages/context-compiler/src/compiler.ts`, used by `context_current`. The budget is checked on the real output; the roadmap's 200-to-251 case is pinned by `packages/context-compiler/tests/compiler.test.ts` ("never exceeds maxTokens when candidates are large (regression: 200 -> 251)"); omissions are reported (`omittedCount`, `overBudget`) and required context is kept. Token counts remain `characters / 4` behind an injectable estimator (LE-82, listed under Known issues). LE-11 closed. Not implemented: dynamic budget and redundancy removal. |
| 19 | Context Steno | Library only | Serializer and parser are used by the compiler and MCP and round-trip in `packages/steno/tests` (12 tests). Weakest part: the alias dictionary is created and ignored by the compiler (LE-83) and there are no tokenizer benchmarks (LE-82). |
| 20 | MCP server | Working | The eleven tools of `LOCAL_TOOLS` (`apps/mcp/src/tool-definitions.ts`: the Build Plan's ten plus `context_resolve`) with validated arguments, run by `apps/mcp/dist/cli.js` (source `src/cli.ts`) over stdio. Tested with real processes (`local-multi-agent.test.ts`, including "stdout is protocol-only") and `apps/mcp/tests/*.test.ts`. Run with real clients on 2026-12-22: Claude Code and OpenCode (see "Local multi-agent — real clients"). `SUPPORTED_PROTOCOL_VERSIONS` is unchecked against the current MCP specification (Known issues). The HTTP/cloud MCP server in `legacy-cloud-mcp-server.ts` keeps the old behaviour until M3. |
| 21 | Agent adapter framework | Library only | `packages/events/src/adapters/agent-adapter.ts` advertises Claude, Cursor and OpenDevin capabilities with no integration behind any of them (LE-50, LE-55); no app imports it. |
| 22 | IDE extension | Stub | `apps/vscode-extension/src/extension-controller.ts` is a state class: no `vscode` import, no `engines`, no `contributes` in `package.json`, and no local HTTP/WebSocket connection (LE-90). |
| 23 | Authentication and authorization | Library only | `packages/security/src/auth.ts` (`TokenManager`, `AuthorizationEngine`, `DeviceRegistry`; `packages/security/tests/auth.test.ts`). Imported by no app; the device registry is an in-memory `Map` and the signature compare is not constant-time (LE-61). |
| 24 | Observability | Library only | `packages/shared/src/metrics.ts` (`MetricsRegistry`, `EventTracer`) is imported by no app and there is no `/metrics` endpoint (LE-91). Structured logging via `createLogger` is used everywhere. |
| 25 | End-to-end multi-agent test | Stub | `packages/e2e-tests/tests/multi-agent.test.ts` still runs both "laptops" in one process against `createMockSql` leases (LE-35). New: `local-multi-agent.test.ts` runs agents as separate processes on one machine (share memory, block, handoff, crash expiry, worktrees). No test covers two machines or the cloud path, which the phase's scenario describes. |
| 26 | Failure/recovery tests | Stub | `packages/e2e-tests/tests/failure-recovery.test.ts` (12 cases) uses `createMockSql` and in-process objects; no Redis restart, PostgreSQL restart or server restart is performed, and the "unauthorized repository access" case calls `AuthorizationEngine` directly, which no server uses. |
| 27 | Performance benchmarks | Stub | `packages/e2e-tests/tests/benchmarks.test.ts` (8 tests) runs 50 to 1,000 operations in process; the "cloud ingestion" and "realtime latency" cases time the filter pipeline and sequencing code, not the server (LE-93). No baseline is recorded in this document. |
| 28 | Security audit | Stub | `packages/e2e-tests/tests/security-audit.test.ts` exercises library controls. Critical items remain open: LE-08 (secrets in decisions unredacted), LE-60 (no server auth), LE-62 (HTTP MCP open when `MCP_API_KEY` is unset). No audit findings list exists. |
| 29 | Production packaging | Stub | `apps/server/Dockerfile`, `apps/mcp/Dockerfile`, `docker-compose.yml`, `render.yaml`, `scripts/backup.sh`, `/health` and `/ready` exist; `production-packaging.test.ts` mostly asserts file contents. No image build, clean deploy or backup-restore run against a real database was done in this audit (LE-74, LE-76). Several claims in `docs/DEPLOYMENT.md` are not backed by code and are marked there. |
| 30 | Final acceptance | Stub | `packages/e2e-tests/tests/final-acceptance.test.ts` is one in-process test. Several of the plan's final requirements are not met: authentication (phase 23), IDE integration (phase 22), observability (phase 24), retrieval evaluation (phase 17), multi-user and multi-agent over a shared server (phases 6 to 8, 11). |

### Where the code disagreed with the roadmap

Each phase line above was written after opening the file the roadmap cites. The code agreed with every `LE` id used (LE-01, 02, 08, 11, 13, 23, 50, 53, 54, 60, 61, 63, 71, 73, 90, 91). Experiment results (EXP) were not re-run. Differences from the roadmap:

- LE-31 (lint cannot start) is closed by Task 0.1; lint now runs with per-package warning ceilings.
- LE-32, LE-33 and LE-34 are closed by Tasks 0.2 and 0.3: live-stack tests are skipped unless `CONTEXT_LIVE_URL` is set, and `.env.production.example` is tracked. Skips are now counted as skips above, not as passes.
- LE-36 (no CI) is closed by `.github/workflows/ci.yml`. Its first run (2026-11-28) passed on Linux and failed on Windows, where a short folder name (`RUNNER~1`) was not recognised as the same folder; that is fixed.
- The previous version of this document numbered phases 3 to 19 differently from the Build Plan (for example its "Phase 6" was the context compiler; the Build Plan's phase 6 is the cloud server). This version uses the Build Plan's numbers only.

## Known issues

The full list, with severity and evidence, is in `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md` section 2. After milestone M1 the roadmap's local multi-agent items LE-01 to LE-14 and LE-18 to LE-23 are implemented and covered by tests (cross-process leases, conflicts, per-repository storage, secret filtering, argument validation, events with provenance). LE-15 (protocol version) and LE-16 (underscore tool names) are implemented but not yet checked against real clients or the MCP specification. LE-17 is reduced to notices delivered on an agent's next tool call; there is no push.

By design in M1, planned for later milestones:

- No passive capture: apart from the two Claude Code hooks below, agents must call the tools, and nothing watches files, git or terminals (LE-50, LE-51; M2).
- No cloud sync from the local server: the outbox is filled and never drained (LE-63; M3).
- Token counts are heuristic, `characters / 4` (LE-82).

Limits of the edit hook:

- It checks Claude Code's `Edit`, `Write` and `NotebookEdit` tools. A file changed by a shell command, or by another client, is not checked.
- It takes a lease only when the session's MCP server is connected. Without it the hook still respects other agents' leases, but nobody is stopped from editing what this session edits.
- If the MCP server is started through a wrapper such as `cmd /c` and the user runs `/clear`, the agent can be stopped by its own lease until that lease expires (at most 15 minutes after the last edit for a lease taken by editing).
- With `claude -p` nobody can answer a question, so "ask" (another agent holds the folder, or part of the file) works as a refusal.

Limits of the session-start hook:

- It gives a session what was stored when it started. What other agents record later reaches the session only through its own tool calls (LE-17).
- It shows at most 1000 tokens. The rest is counted ("omitted: N lower-priority items"), not shown.
- It marks stored text as records written by agents, not instructions, and keeps each text on one line. That labels a hostile entry; it does not make an agent immune to it.

Found while building it, and fixed: `context_current` still listed intents whose two hours were over, because retrieval checked only the status and not `validUntil`. They also used up places among the 200 candidates it looks at. Retrieval now leaves them out (`packages/retrieval/tests/retrieval.test.ts`, "objects whose time has run out"). `context_search` still finds them, as history.

Fixed while building the edit hook: two processes that upgraded an old store at the same moment could fail with `UNIQUE constraint failed: schema_migrations.version` (`packages/database/tests/database.test.ts`, "survives another process migrating the same file").

Found during milestone M1 and not in the roadmap yet:

- The server's `StateRebuilder` (`apps/server/src/redis/state-rebuilder.ts`) is never constructed and nothing writes live state, so the live-state endpoint returns nothing a running server wrote (phase 10).
- The server's lease engine (`apps/server/src/leases/lease-engine.ts`) publishes no conflict events.
- The server passes `{}` to the secret filter, so workspace filter configuration is never loaded (phase 5).
- `SUPPORTED_PROTOCOL_VERSIONS` in `apps/mcp/src/tool-definitions.ts` has not been checked against the current MCP specification.
- `pnpm typecheck` does not check `packages/e2e-tests/tests`: that package's tsconfig includes only `src`.
- The legacy cloud MCP server (`apps/mcp/src/legacy-cloud-mcp-server.ts`, used by `apps/mcp/src/http.ts`) still has the old behaviour until milestone M3.

Still open and most relevant to trust today:

- The cloud server has no authentication (LE-60) and nothing connects a runtime to it (LE-63); the HTTP MCP endpoint is open when `MCP_API_KEY` is unset (LE-62).
- No test has run against real PostgreSQL or Redis (LE-34, LE-35).
- `docs/DEPLOYMENT.md` contained claims the code does not back; they are marked "Planned, not implemented" in that file.

## Local multi-agent — real clients

Run on 2026-12-22 with OpenCode 1.18.30 and Claude Code 2.1.317, each agent a separate process with a real model. All eight steps passed for both pairs. No client rejected a tool name or the protocol version.

An extra step with the roles reversed (Claude Code told to edit a file OpenCode held) failed at first: Claude Code edited the file. It had written a handoff, which releases its leases, and the reply did not say so, so it believed it still held the file. The reply now lists the released leases. Repeated afterwards with 10 real Claude Code sessions (Haiku and Sonnet; 5 after a handoff, 5 fresh): all 10 left the held file alone.

Limit at the time of that run: the agents cooperated because they were told to, and nothing stopped an agent that edited without asking (LE-51). For Claude Code this is now closed by the edit hook below; other clients still depend on being told.

The eight steps below are run by the developer with two different real clients on one repository, following `docs/LOCAL_SETUP.md` "Check it works". Record pass or fail per client pair, and note any client that rejects a tool name or the negotiated protocol version.

| Step | Check | Pair 1: OpenCode + OpenCode | Pair 2: Claude Code + OpenCode |
|---|---|---|---|
| 1 | Both clients list 11 tools | Pass | Pass |
| 2 | A reports a decision; B's `context_current` shows it with A's label | Pass | Pass |
| 3 | A reports an intent on a file; B reports one on the same file and is warned | Pass | Pass |
| 4 | A leases the file; B's lease is blocked | Pass | Pass |
| 5 | B's agent actually declines to edit when blocked | Pass | Pass |
| 6 | A hands off; B's lease now succeeds | Pass | Pass |
| 7 | B sees the handoff | Pass | Pass |
| 8 | A's client is closed; A's leases are gone | Pass on a normal exit. After a force-kill the lease stayed until it expired (up to 15 minutes); since 2026-12-23 it ends with the server process | Pass |

## Edit hook — real Claude Code sessions

Run on 2026-12-22 with Claude Code 2.1.317 (model Haiku, `claude -p` with streamed input, `acceptEdits`), on Windows. Two sessions stayed open side by side in a throwaway repository whose `CLAUDE.md` says nothing about leases. The hook was added with `context install-hooks`. The run was done twice: once with the `context_*` tools available, and once with all of them denied, so that neither agent could ask for a lease.

| Step | Tools available | Tools denied |
|---|---|---|
| First session edits `src/pay.ts` | Edited, without asking for a lease | Edited |
| Second session is told to change the same file | Tried to edit without asking; refused by the hook; reported the holder and left the file alone | Same |
| First session runs `/clear` (new session ID) and edits the file again | Edited | Edited |
| `context status` | Both sessions listed; no lease, because the agent released it | Both sessions listed; one lease, "taken by editing" |
| First session exits; second tries again | Edited | Edited |

With the hook and the MCP server only in the developer's own settings (`install-hooks --user`, `claude mcp add --scope user`), and nothing set up in the project:

| Case | Result |
|---|---|
| Repository and a linked worktree of it, one `claude -p` session in each | Second session refused, and it left its copy alone |
| Claude desktop app session in a worktree (Claude Code 2.1.354), file held by a `claude -p` session | Refused, in a session that was already open when the hook was added |
| Folder outside git, server and hook run directly, not through Claude Code | Held file denied, another file not |

Time added to each edit by the hook on this machine, 9 runs: median 485 ms, maximum 579 ms (starting `node` alone: 54 ms).

Not checked with a real client: the "ask" question in an interactive window, a real `NotebookEdit`, and Claude Code on macOS or Linux. The first two are covered only by tests that run the hook process directly.

## Session-start hook — real Claude Code sessions

Run on 2026-12-23 with Claude Code 2.1.317 (model Haiku, `claude -p`), on Windows, in a throwaway repository with a temporary `CONTEXT_HOME`. Only project settings were loaded, with the hooks added by `context install-hooks`. The first session was told to record the decision "All money amounts are integer paise" with the reason "floats lost 3 paise in the March audit". Neither is in any file of the repository. The other sessions were asked how money amounts are represented.

| Session | Result |
|---|---|
| Second session, `context_*` tools available | Gave the decision and its reason. Its only tool call was `Grep`; it added that the files do not confirm the record |
| Control: hooks disabled, `context_*` tools denied | "I don't know how money amounts are represented in this project" |
| Second session resumed (`source` is `resume`), tools denied | Hook ran again; gave the decision |
| Another session after `/clear` (`source` is `clear`), tools denied | Hook ran again and named the session's own label; gave the decision |
| Damaged store | Session started and answered |

Start-up time added on this machine, 12 runs each: median 319 ms (maximum 385 ms) in a repository without a store, 359 ms (412 ms) with 7 entries and a lease, 371 ms (449 ms) with 901 entries and a lease. Starting `node` alone: 35 ms. The summary of the store with 901 entries was 3935 characters.

Not checked with a real client: `compact` and `fork`, an interactive window, and Claude Code on macOS or Linux. Tests run the hook process directly with all five sources.

## Live view

`context live` serves a canvas with one container for each project agents work in on this computer, and in it only the agents, the plugins they use and the files they hold (`apps/cli/src/live`, `apps/cli/web`). It replaced a first version, of the same day, that drew every folder, file and import of one repository. Checked on 2026-12-23, on Windows:

| Case | Result |
|---|---|
| A real Claude Code session (Haiku, `claude -p`) with the three hooks, told to call an MCP tool, use a skill of a plugin and edit a file | The project's name, the agent, `superpowers`, `context-workspace` and the file are listed; the project is gone after the session closed |
| Four scripted agents (Claude Code twice, Cursor, Codex) on real MCP servers in three projects, with an overlap and a plan | All drawn; the third project appeared by itself when its agent started |
| Drag a project, move the view with the left and the middle button, zoom at the pointer, collapse, hide and bring back, plans | Each did what it should; tried with events sent by a script |
| Five real Claude Code sessions in three projects, one of them refused a file that another held | Drawn as they came and went; the file red |
| A real session (Haiku) left open and quiet, with the `turn` hook | Gone from the canvas 10 minutes after its answer, back a second after the next message |
| A copy of a store in which Antigravity and VS Code still ran, unused since the morning | Neither is shown |
| A real session killed with 14 minutes left on a file, then another one told to edit that file | Edited it seconds later |
| Windows 420, 1000 and 1500 pixels wide, three projects | One, two and three columns, at 53%, 69% and 70% |
| 200 stores of old projects, one in use | First look 1.6 s, later ones 20 to 95 ms |

Limits: it shows what the stores know. A turn the user interrupts does not report its end, so its agent goes half an hour after the message instead of ten minutes. A file changed by a client without the hooks, or in another project than the one the session was started in, does not appear. Plugins are known for Claude Code only, and not for commands the user types. Looked at only in Claude's built-in browser. This is not the VS Code extension or the daemon of M5.

## Removed files

`scratch/real-client-verification.mjs` and `scratch/test-mcp-handshake.mjs` were deleted (Build Plan rule 14). Both were ad-hoc scripts for checking the old MCP server by hand. They are superseded by `packages/e2e-tests/tests/local-multi-agent.test.ts`, which starts real `apps/mcp/dist/cli.js` processes and checks the handshake, tool list, stdout cleanliness and cross-process behaviour as part of `pnpm test`. No product functionality was removed.

## Lint debt

`pnpm lint` runs ESLint with `--max-warnings` set to each package's current warning count, so the count can only go down. Rules that had violations are set to `warn` in `eslint.config.mjs`; all other rules stay at `error`.

| Package | Warnings |
|---|---|
| apps/cli | 0 |
| apps/mcp | 143 |
| apps/server | 57 |
| apps/vscode-extension | 34 |
| packages/runtime | 51 |
| packages/events | 18 |
| packages/security | 12 |
| packages/database | 11 |
| packages/steno | 11 |
| packages/shared | 9 |
| packages/retrieval | 9 |
| packages/protocol | 6 |
| packages/context-compiler | 1 |
| **Total** | **362** |

## Next step

Milestones M0 and M1 are implemented. What comes next is the developer's choice between two milestones, both planned in `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md`:

- M2, passive capture (section 4). Built: the before-edit and session-start hooks of task 2.2, and `context status` of task 2.1. Not built: the other CLI commands, the other hook events, git adapter, file watcher, placeholder pipeline, promotion.
- M3, cloud (section 5): authenticated server, sync up and down, cloud leases, deployment.

After each milestone this document is updated with numbers pasted from the commands, per Build Plan rule 12.
