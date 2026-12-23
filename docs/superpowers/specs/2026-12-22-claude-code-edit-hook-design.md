# Claude Code edit hook: design

Status: **approved by the developer on 2026-12-22, with option A (an allowed edit takes the lease).** Points marked "added while planning" came after the approval.
Covers the first slice of milestone M2: tasks 2.1 and 2.2 of `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md`, reduced.

## Why

Leases work only when an agent chooses to ask for one. An agent that edits without asking is not stopped (LE-51). Claude Code can run a program before every edit and obey its answer, so the check no longer depends on the agent.

## What is built

1. `apps/cli`, a `context` command with `status`, `hook <event>` and `install-hooks`.
2. `context hook pre-tool-use`, run by Claude Code before `Edit`, `Write` and `NotebookEdit`.
3. `context install-hooks`, which adds that hook to a repository's `.claude/settings.json`.

Not in this slice: other clients, git hooks, file watching, prompt capture, cloud, any other hook event.

## What was measured

Claude Code 2.1.317 on Windows, 2026-12-22, using a throwaway MCP server and hook that logged what they received.

| Question | Result |
|---|---|
| Session ID in the hook | `session_id` on stdin, the same value as `CLAUDE_CODE_SESSION_ID` |
| Session ID in the MCP server | `CLAUDE_CODE_SESSION_ID`, fixed when the server starts |
| After `/clear` | The hook gets a **new** ID. The MCP server is the same process and keeps the **old** one |
| After `--resume` | Both get the original ID |
| Process ID | The hook's `CLAUDE_PID` equals the MCP server's parent process ID, before and after `/clear`. The MCP server is not given `CLAUDE_PID` |
| `deny` | The edit is not made, even in `bypassPermissions` mode. Claude is shown the reason |
| `ask` with `claude -p` | The edit is refused, because nobody can answer. Also in `bypassPermissions` mode |

From the documentation (https://code.claude.com/docs/en/hooks and `/env-vars`, read 2026-12-22): no output with exit code 0 means the normal permission flow continues, while an explicit `allow` **skips the user's permission prompt**. A hook that fails or times out does not block the edit. Hooks run for subagents too.

## Decision: how a hook knows which session is "me"

The MCP server records two values on its `sessions` row when it starts: `CLAUDE_CODE_SESSION_ID`, in the existing `native_session_id` column that nothing fills today, and its parent process ID, in a new `host_pid` column.

The hook treats as "me" every session that has not ended and matches **either** its `session_id` **or** its `CLAUDE_PID`. Claims by those sessions are never conflicts.

Why both:

- Session ID alone fails after `/clear`: the agent would be blocked by its own lease.
- Process ID alone fails if the server is started through a wrapper such as `cmd /c`, because the parent is then the wrapper.

Added while planning: the server records the session ID only when its client is Claude Code. Another client started from a Claude Code shell inherits `CLAUDE_CODE_SESSION_ID`, and would otherwise be taken for that Claude session.

Known limits:

- With a wrapper **and** `/clear`, an agent can still be blocked by its own lease until it expires. `docs/LOCAL_SETUP.md` starts the server with `node` directly, so its setup is not affected.
- The same conversation resumed in two terminals counts as one agent.
- If no session matches, every lease counts as someone else's.

## Decision: an allowed edit takes the lease

Checking alone only helps when somebody holds a lease. If neither agent ever calls a tool, no lease exists and the hook stops nothing.

- **A. Check and claim (chosen by the developer).** When an edit is allowed, the hook also takes the lease on that file for the agent's session, or renews it. Two agents that never call a tool are then protected from each other. This is what the roadmap asks for in 2.2 ("with no tool call by either agent"). Cost: a file stays held for 15 minutes after the last edit, or until the session ends, so a second agent may wait for a file the first has finished with.
- **B. Check only.** The hook never writes a lease. Nothing is held longer than an agent asked for, but protection still depends on the first agent choosing to take a lease.

The rest of this document describes A.

Added while planning: every MCP tool call renews all leases of its session, so a claimed file would stay held for as long as the agent keeps calling tools. Leases therefore record who took them (`source`: `agent` or `hook`). A hook claim is renewed only by another edit of that file. If the agent asks for the same lease itself, it becomes an ordinary one. A hook claim that runs out is not reported as `LEASE LOST`, because the next edit simply takes it again.

## How an edit is handled

1. Read the JSON from stdin. Take `tool_input.file_path`, or `notebook_path` for a notebook.
2. Find the repository. If the file is in a git checkout, use that checkout, so a file in a worktree is named the same as in the main checkout. Otherwise use `CLAUDE_PROJECT_DIR`, the folder the MCP server was started in.
3. If the repository has no store yet, stop: there is nothing to conflict with, and none is created.
4. Added while planning: ignore a file outside the repository, such as a note in the home folder. Name the file with `resolveResource` and run `ConflictEngine.evaluate`, leaving out my own sessions.
5. Answer:

| Worst conflict | Example | Answer |
|---|---|---|
| `critical` | Another agent holds this file | `deny` |
| `high` | Another agent holds the folder, or one function in the file | `ask` |
| `medium`, `low`, none | Another agent only declared an intent | No output, so the user's normal permission prompts still apply |

6. Claim: when there was no `critical` or `high` conflict and my session is known, take or renew the lease in the same transaction that re-checks for blockers. If another agent got there first, answer `deny`.

The denial names the holder, the file and the expiry time, and tells the agent not to change the file another way, for example through a shell command.

**If the hook itself fails** (store cannot be opened, unreadable input, missing native module), it exits 0 without a decision, so the edit goes ahead. It writes the cause to stderr and also returns it as `systemMessage`, because Claude Code does not show stderr from a hook that exits 0. The configured timeout is 15 seconds.

## Changes to existing code

- `packages/runtime`: a new `openRepoStore` takes over the first half of `openLocalAgentContext` (identity, database path, repository row). The hook uses it without creating a capsule or a session for each edit. The rule for what stops a lease moves here from `apps/mcp/src/tool-handlers.ts`, so the tool and the hook share one rule.
- `packages/database`: migration 12 adds `sessions.host_pid` and `leases.source`. `runMigrations` re-checks the version inside an immediate transaction, because hooks make it more likely that two processes upgrade a store at the same moment.
- `packages/runtime/src/context-writer.ts`: the event sequence number comes from the database instead of a per-process counter, because a session can now have two writers.
- `apps/mcp`: records the two identifiers. The cloud files are not touched.

No new third-party dependencies. `apps/cli` starts with a lint ceiling of 0; existing ceilings do not change.

## `context install-hooks`

Adds one `PreToolUse` entry that runs `node <absolute path>/apps/cli/dist/cli.js hook pre-tool-use`, without a shell. Every other setting and hook is kept. Running it again changes nothing, or updates the path if the checkout moved. If the file is not valid JSON, the command stops and leaves it alone.

The path is specific to one machine, and `.claude/settings.json` is normally committed. `--local` writes to `.claude/settings.local.json` instead. `--user` writes to the developer's own settings, so that every folder is covered; it refuses to run from a linked worktree.

## `context status`

Prints the repository ID, the store path, sessions whose client process is still running, active leases and live intents. The store path shows whether the hook and the server use the same store: a `CONTEXT_HOME` set only in the MCP configuration does not reach the hook.

## Approaches considered

1. **A command hook that opens the store itself (chosen).** Works without a background process. Cost: a new process and a few git calls for each edit. Starting `node` or `git` takes 100 to 125 ms here, so about half a second was expected. Measured afterwards: median 485 ms.
2. **A hook that calls the running MCP server** (Claude Code's `mcp_tool` hook type). No identity problem and no process start. Rejected: the MCP tool list would need an extra tool that agents can see, there is no protection if the server is not connected, and answering `ask` or `deny` this way has not been tested.
3. **Session ID only.** Simpler, with no migration. Rejected because of the `/clear` result above.

## Limits that remain

- Only Claude Code's own edit tools are checked. A file changed by a shell command (`sed`, `git checkout`, a formatter) is not.
- Other clients are not stopped by this hook, although their leases are respected.

## Tests

Written before the code. They must also pass with `TEMP` set to a Windows short path.

- Hook process tests against the built CLI: denied on another agent's file; allowed on my own file; still allowed after the session ID changes with the same process ID; `ask` for a folder lease; silent on an intent; a broken store allows the edit and says so; a worktree path matches the main checkout; two simultaneous first edits give exactly one winner.
- Installer: keeps existing hooks and settings, is safe to run twice, refuses invalid JSON.
- Real check: two Claude Code sessions in a throwaway repository whose `CLAUDE.md` says nothing about leases. The second is stopped; the first can still edit, including after `/clear`.
