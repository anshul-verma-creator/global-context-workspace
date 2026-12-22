# Claude Code Edit Hook Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude Code is stopped from editing a file another agent holds, and holds the files it edits, without calling any tool.

**Architecture:** The MCP server records which Claude Code process and session it belongs to. A short-lived `context hook pre-tool-use` process finds that session in the shared store, evaluates the edit with the existing rules, and takes the lease when nothing is in the way.

**Tech Stack:** TypeScript 5.5, Node.js >= 22, better-sqlite3, Vitest 2. No new third-party dependencies.

**Spec:** `docs/superpowers/specs/2026-12-22-claude-code-edit-hook-design.md`

## Global Constraints

- The hook never stops an edit because of its own failure: exit 0, cause on stderr and in `systemMessage`.
- The hook never answers `allow`: that would skip the user's permission prompt.
- Migrations are append-only. `apps/server`, `apps/mcp/src/http.ts`, `cloud-backend.ts` and `legacy-cloud-mcp-server.ts` are not touched.
- Existing `--max-warnings` values do not change; `apps/cli` starts at 0.
- Tests pass with `TEMP` set to a Windows short path.
- Build before testing: packages resolve each other through `dist/`.

## Review Focus

1. The hook runs before the store or the MCP session exists: no output, and no store is created (Task 3).
2. Two first edits of one file at the same moment: exactly one is let through (Task 3).
3. A lease the agent took for 60 minutes is not shortened to 15 by an edit (Task 1).
4. `settings.json` saved by Windows PowerShell 5.1 starts with a byte-order mark: still accepted (Task 4).
5. Two processes upgrade an old store at once: both succeed (Task 1).

---

### Task 1: Store support

**Files:** Modify `packages/database/src/{migrations,sessions-store,leases-store}.ts`, `packages/runtime/src/{session-manager,context-writer}.ts`. Test `packages/database/tests/{database,leases-store}.test.ts`, `packages/runtime/tests/context-writer.test.ts`.

**Produces:**
- Migration 12: `sessions.host_pid INTEGER`, `leases.source TEXT NOT NULL DEFAULT 'agent'`
- `LocalSession.hostPid?: number`; `SessionsStore.create({..., hostPid?})`; `SessionsStore.listOpen(repositoryId): LocalSession[]` (not ended, newest first); `SessionOpenParams.hostPid?`
- `LeaseSource = 'agent' | 'hook'`; `LocalLease.source`; `LeaseRequest.source?` (default `'agent'`)
- `acquire` on my own lease: from `'hook'`, extend by the lease's own `ttlMs` and keep its source; from `'agent'`, set the new `ttlMs` and make the source `'agent'`
- `touchSession` renews only `source = 'agent'`

- [ ] Failing tests: schema version is 12; two connections migrating a version-11 file both succeed; `listOpen` leaves out ended sessions and other repositories; the hook renewal does not shorten a 60-minute agent lease; an agent acquire turns a hook claim into an agent lease; `touchSession` leaves hook claims alone; two `ContextWriter`s on one session produce sequences 1, 2, 3 with no repeats.
- [ ] Implement. `runMigrations` re-reads the version inside each `.immediate()` transaction. `ContextWriter.write` takes `getCurrentSequence(sessionId) + 1` inside an `.immediate()` transaction (reading first in a deferred one can fail with `SQLITE_BUSY_SNAPSHOT`).
- [ ] Database and runtime tests pass. Commit.

### Task 2: Shared runtime pieces, and the MCP server says who it is

**Files:** Create `packages/runtime/src/{repo-store,lease-rules}.ts`. Modify `packages/runtime/src/{agent-identity,index}.ts`, `apps/mcp/src/{local-agent-context,tool-handlers,lease-watch}.ts`. Test `packages/runtime/tests/{repo-store,lease-rules}.test.ts`, `apps/mcp/tests/local-mcp-server.test.ts`.

**Produces:**
- `openRepoStore({ cwd, env }): RepoStore` and `openExistingRepoStore(repo, env): RepoStore | undefined`, where `RepoStore = { repo, dbPath, runtime }`. Neither starts the runtime; the second creates nothing.
- `stopsLease(action, confirmed): boolean`, `leaseBlockers(resource, others, confirmed): LocalLease[]`
- `identityFromSession(session, branch?): AgentIdentity`
- `nativeSessionId(clientName, env): string | undefined`, only for client `claude-code`
- `LeaseWatch` follows only `source === 'agent'`

- [ ] Failing tests: `openExistingRepoStore` returns undefined and creates no folder when there is no store; the session row holds the native ID and `process.ppid` for `claude-code`; it holds no native ID for `opencode` with the same environment; `identityFromSession` gives the label the server uses; no `LEASE LOST` for a lapsed hook claim.
- [ ] Implement; existing MCP tests stay green. Commit.

### Task 3: `context hook pre-tool-use`

**Files:** Create `apps/cli/{package.json,tsconfig.json}`, `apps/cli/src/{cli,edit-check}.ts`, `apps/cli/src/hooks/claude-code.ts`, `packages/e2e-tests/tests/edit-hook.test.ts`. Modify `packages/e2e-tests/tests/helpers/stdio-agent.ts` (optional `env`), `packages/e2e-tests/package.json`.

**Consumes:** Tasks 1 and 2.

**Produces:**
- `checkEdit({ file, projectDir, me: { nativeSessionId?, hostPid? }, env, now }): EditVerdict`, where `EditVerdict = { kind: 'pass' } | { kind: 'deny' | 'ask'; reason: string }`
- `preToolUse(rawInput, env, now): string` (stdout text, `''` for no opinion)

- [ ] Failing process tests: denied on another agent's file, with holder and expiry in the reason; silent on my own; silent after the ID changes with the same `CLAUDE_PID`, denied when both differ; `ask` for a folder lease; silent on an intent; first edit claims and the other agent is then denied; claims end with the session; a worktree path matches the main checkout; a corrupt store and unreadable input give exit 0, `systemMessage` and stderr; no store gives no output and creates nothing; a file outside the repository is ignored; two simultaneous first edits give one winner.
- [ ] Implement. Repository: walk up from the file for `.git`, else use `projectDir`. Pass `hostPid` matches before ID matches when choosing which session claims.
- [ ] Tests pass. Commit.

### Task 4: `context install-hooks` and `context status`

**Files:** Create `apps/cli/src/{install-hooks,status}.ts`, `apps/cli/tests/{install-hooks,status}.test.ts`. Modify `apps/cli/src/cli.ts`.

**Produces:** `installHooks({ rootPath, cliPath, local }): { file: string; outcome: 'added' | 'updated' | 'unchanged' }` (throws on a file it cannot safely edit); `statusText({ cwd, env, now }): string`

Entry: `{ "matcher": "Edit|Write|NotebookEdit", "hooks": [{ "type": "command", "command": "node", "args": ["<cliPath>", "hook", "pre-tool-use"], "timeout": 15 }] }`

- [ ] Failing tests: creates the file; keeps other hooks and settings; second run is `unchanged` and byte-identical; a moved checkout is `updated` with one entry left; invalid JSON throws and the file is unchanged; a byte-order mark is accepted; `--local` target; status lists running sessions, leases and intents, and says when there is no store.
- [ ] Implement. Tests pass. Commit.

### Task 5: Checks, real clients, documents

- [ ] `pnpm build`, `typecheck`, `lint`, `pnpm -r --no-bail test`; tests again with `TEMP` and `TMP` set to a short path.
- [ ] Two real Claude Code sessions in a throwaway repository, as in the spec, including `/clear`. Measure the time added to an edit.
- [ ] Update `docs/LOCAL_SETUP.md` and `docs/BUILD_STATUS.md` with what was run. Commit. Ask before pushing.
