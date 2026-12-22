# Global Context Workspace — Loose Ends Roadmap

**Written:** 2026-11-12, against commit `193c840`.
**Purpose:** one complete inventory of everything that is unfinished, wrong, or only claimed, and the order to close it in. Local multi-agent work comes first. Cloud work is deliberately later.

**Specs this argues from:** `docs/01_ARCHITECTURE.md`, `docs/02_WORKFLOW.md`, `docs/03_TECHNICAL_SPECIFICATION.md`, `docs/04_AI_AGENT_BUILD_PLAN.md`.

**How this is split.** Each milestone ships working, testable software on its own, so each gets its own implementation plan:

| Milestone | What it delivers | Plan |
|---|---|---|
| M0 | Tests, lint and the status doc tell the truth | `2026-11-12-m0-m1-local-multi-agent.md` (step-level detail) |
| M1 | Different agents on one machine share memory and cannot collide silently | same file (step-level detail) |
| M2 | Passive capture, so agents do not have to remember to report | task-level detail below; step-level plan written when M1 lands |
| M3 | Cloud: laptops share through a server, with auth | task-level detail below; step-level plan written when you say cloud is next |
| M4 | Retrieval quality is measured, token counts are real | task-level detail below |
| M5 | A real VS Code extension | task-level detail below |
| M6 | Observability, security audit, performance, retention | task-level detail below |

M2 to M6 are written at task level (files, interfaces, acceptance test) and not step level on purpose: their exact signatures depend on what M1 produces, and writing them now would mean rewriting them.

---

## 1. Evidence base

Three sources. Each loose end below cites one.

- **RUN** — commands run on a clean install on 2026-11-12: build and typecheck pass; lint fails; tests 283 of 293.
- **EXP** — a local experiment: two real stdio MCP server processes (`apps/mcp/dist/cli.js`) driven as two agents against one repo directory. Step numbers (S1.x, S2.x, S3.x) refer to that run.
- **READ** — read in the source, not executed.

### What already works locally (EXP)

Keep these; M1 must not regress them.

- Two agent processes in the same directory share decisions, intents, placeholders and handoffs through one SQLite file (S1.6 to S1.8, S1.18).
- 80 writes fired from two processes at once: 0 errors (S1.21).
- Full-text search survives query text with FTS syntax characters (S1.25).
- A second holder inside the *same* process is correctly refused a lease (S1.12).

---

## 2. Inventory of loose ends

Severity: **A** breaks the core promise, **B** wrong or misleading, **C** hygiene.

### 2.1 Local multi-agent (M1)

| ID | Sev | Loose end | Evidence |
|---|---|---|---|
| LE-01 | A | Leases live in a per-process `Map`. Agent B cannot see agent A's lease and is granted the same file. Conflict detection between two local agents is zero. | EXP S1.9, S1.10; `apps/mcp/src/mcp-server.ts:250` |
| LE-02 | A | `context.conflicts` always returns `activeConflicts: []`. | EXP S1.9; `mcp-server.ts:872,892` |
| LE-03 | A | Reporting an intent on a file another agent already claimed gives no warning. | EXP S1.11 |
| LE-04 | A | Same file, different spelling (`./x`, backslashes) gets a second lease. A directory lease does not cover files inside it. | EXP S1.13 to S1.15 |
| LE-05 | A | Lease holder is a self-declared string. Any agent can release another's lease. | EXP S1.16 |
| LE-06 | A | An agent started in a subdirectory gets its own empty database (`cwd/.context/context.db`). Git worktrees of one repo do the same. | EXP S2.1; `apps/mcp/src/cli.ts:17` |
| LE-07 | A | Two repos pointed at one database share everything; a call without `repositoryId` lands in `global-context` or "the first repo". | EXP S3.1; `mcp-server.ts:521-537` |
| LE-08 | A | A secret inside a decision is stored and served to other agents unredacted. MCP writes skip the secret filter. | EXP S1.19 |
| LE-09 | A | A decision recorded with a `capsuleId` is missing from another agent's `context.current` unless its task text happens to match. | EXP S1.6 vs S1.7; `packages/database/src/context-objects-store.ts:150` |
| LE-10 | A | No authorship. Objects do not record which agent, user or session made them; every MCP session is `mcp-agent`. | EXP S1.22; `mcp-server.ts:431,648` |
| LE-11 | B | Token budget of 200 returned about 251 tokens. Budget is estimated on a shortened preview, not the real output, with no final check. | EXP S1.20; `packages/context-compiler/src/compiler.ts:338-363` |
| LE-12 | B | Missing required argument stores a decision titled `"undefined"`. Unknown lease action is treated as `check`. No argument validation. | EXP S1.23, S1.24 |
| LE-13 | B | Intent target files are written as `targetResources`, but the compiler reads `resources`, so other agents never see which files an intent covers. | EXP S1.6; `mcp-server.ts:793` vs `compiler.ts:229` |
| LE-14 | B | MCP writes create objects directly with fake provenance (`gen-<id>`). No event is recorded, so the outbox, sync and "rebuild state from events" have nothing to work with. | READ `mcp-server.ts:725` |
| LE-15 | B | `initialize` echoes any protocol version the client sends, including `2099-01-01`. | EXP S1.0 |
| LE-16 | B | Tool names contain dots. Function-name rules in several model APIs allow only letters, digits, `_` and `-`, so some clients may reject them. Not yet verified per client. | READ; verify in M1 Task 13 |
| LE-17 | B | Nothing reaches an agent while it works; it only learns of changes if it asks. | READ; no push path in stdio mode |
| LE-18 | B | Intents and placeholders never end. No tool resolves a placeholder or closes an intent, so warnings accumulate forever. | READ; no resolve path in `MCP_TOOLS` |
| LE-19 | B | Exact-resource matches found in retrieval stage 2 are never added to the candidate set if stage 1 missed them. | READ `packages/retrieval/src/retrieval-engine.ts:89-102,147-151` |
| LE-20 | B | Leases default to 60 seconds with no automatic renewal, so a working agent silently loses its lease. | READ `mcp-server.ts:903` |
| LE-21 | C | `context.search` filters by type after applying the limit, so it can return fewer results than exist. | READ `mcp-server.ts:589-592` |
| LE-22 | C | A `.context/` directory with database files is created inside the user's repo and is not ignored. | EXP file listing |
| LE-23 | C | Capsules and sessions exist in the schema but the MCP path never creates them. | READ; `SessionManager` unused by `apps/mcp` |

### 2.2 Truth and hygiene (M0)

| ID | Sev | Loose end | Evidence |
|---|---|---|---|
| LE-30 | B | `docs/BUILD_STATUS.md` claims 30 of 30 phases and 202 of 202 tests. Actual: 283 of 293, lint broken, several phases are libraries nothing calls. | RUN |
| LE-31 | B | Lint cannot start: `eslint.config.js` imports `typescript-eslint`, which is not a dependency. `apps/mcp` and `apps/vscode-extension` have no lint script. | RUN |
| LE-32 | B | Nine tests hard-code `http://localhost:3000` and fail without a running stack. | RUN; `packages/e2e-tests/tests/live-integration.test.ts`, `workflow-e2e.test.ts` |
| LE-33 | B | `.env.production.example` is required by a test and by the deployment guide but is excluded by `.gitignore` (`.env.*`). | RUN |
| LE-34 | B | `apps/mcp/tests/cloud-backend.test.ts` returns early when Postgres is absent and is counted as passing. | RUN ("PostgreSQL not available; skipping") |
| LE-35 | B | Lease and server tests run against hand-written fakes (`createMockSql`, `vi.fn`), so "Postgres restart" and "Redis crash" claims were never exercised. | READ `packages/e2e-tests/tests/multi-agent.test.ts:12` |
| LE-36 | C | No CI. | READ; no `.github/` |
| LE-37 | C | Two lockfiles (`package-lock.json`, `pnpm-lock.yaml`). `README(2).md`. No root README. `scratch/` scripts. `scripts/backup-manager.ts` duplicated in `packages/e2e-tests/src/`. | READ |
| LE-38 | C | `@types/node` is `^26` at the root and `^20` in packages while the engine is Node 22. | READ |
| LE-39 | C | `dev:runtime` points at a package with no `dev` script; `dev:server` watches `dist`, so it needs a separate build. | READ `package.json` |
| LE-40 | C | Docs disagree with code: REST paths (`/v1` vs `/api/v1`), tool list in BUILD_STATUS, monorepo layout (`apps/runtime`, `apps/cli`, `infra/` do not exist). | READ |

### 2.3 Capture (M2)

| ID | Sev | Loose end | Evidence |
|---|---|---|---|
| LE-50 | A | There is no capture. The "adapters" are functions that reshape an event object; nothing watches files, git, the terminal or an agent. | READ `packages/events/src/adapters/*` |
| LE-51 | A | Everything depends on agents choosing to call the tools. | by design today |
| LE-52 | B | Placeholder scanning (`scanContentForPlaceholders`) exists but nothing feeds it file content. | READ `packages/runtime/src/placeholders.ts:48` |
| LE-53 | B | `checkPromotion` is never called. Candidate objects are never promoted or confirmed. | READ `packages/context-compiler/src/promotion.ts:49` |
| LE-54 | B | Raw chunk storage (`ChunkStore`) is implemented and unused. | READ; no importers |
| LE-55 | B | `UniversalAgentAdapter` advertises capabilities for Claude, Cursor and OpenDevin with no integration behind any of them. | READ `packages/events/src/adapters/agent-adapter.ts:258` |
| LE-56 | C | Capsules are not named after the native chat. | READ |

### 2.4 Cloud (M3, deferred)

| ID | Sev | Loose end | Evidence |
|---|---|---|---|
| LE-60 | A | The context server has no authentication. `repositoryId` is whatever the client sends. | READ `apps/server/src/routes/*` |
| LE-61 | A | `TokenManager`, `AuthorizationEngine` and `DeviceRegistry` are imported by no app. The device registry is an in-memory `Map`, so revocations vanish on restart. Signature compare is not constant-time. | READ `packages/security/src/auth.ts:67,163` |
| LE-62 | A | The HTTP MCP server is open to everyone when `MCP_API_KEY` is unset, uses one shared key when set, and ships `CORS_ORIGIN=*`. | READ `apps/mcp/src/http.ts:130`, `render.yaml` |
| LE-63 | A | The runtime's default delivery function returns `false`; the outbox never drains. `SyncClient` is constructed nowhere. | READ `packages/runtime/src/runtime.ts:82` |
| LE-64 | A | Sync discards identity: every event is sent as `ws_default` / `user_default` / `device_default`. The local events table has no columns for them. | READ `packages/runtime/src/sync-client.ts:11-13` |
| LE-65 | A | `persistObject` and `persistRelation` swallow errors. The agent is told "recorded" when the Postgres write failed. | READ `apps/mcp/src/cloud-backend.ts:263,301` |
| LE-66 | A | Two cloud apps (`apps/server`, `apps/mcp` HTTP) each carry their own migrations and their own lease logic against the same tables. | READ `cloud-backend.ts:484`, `apps/server/src/db/migrations.ts` |
| LE-67 | B | Every cloud read re-pulls all of a repo's objects and relations from Postgres into SQLite, row by row. | READ `cloud-backend.ts:123` |
| LE-68 | B | Postgres `context_objects` has no `provenance` or `valid_from`; a round trip invents provenance. | READ `cloud-backend.ts:138-155` |
| LE-69 | B | Server sequence numbers come from a Redis counter and are never written to Postgres. Flushing Redis resets ordering, which contradicts "Redis is disposable". | READ `apps/server/src/redis/event-stream.ts:35` |
| LE-70 | B | Lease acquire is check-then-insert in both implementations. The server's version turns a lost race into a 500. Severity is always `high`. Renew does not check the holder. | READ `apps/server/src/leases/lease-engine.ts:59-125,130` |
| LE-71 | B | The WebSocket is a 500 ms polling loop with no auth, no subscribe, no ack. | READ `apps/server/src/routes/realtime.ts:62-105` |
| LE-72 | B | Event ingestion does not run the protocol validator, and a storage error mid-batch returns 500 and drops the results already computed. | READ `apps/server/src/routes/events.ts:40-72` |
| LE-73 | B | No vector search. Postgres migrations create no vector column or index, though `DEPLOYMENT.md` describes one. Events are not partitioned. | READ |
| LE-74 | B | Render deployment has no persistent disk, so the SQLite mirror is lost on every restart. `docker-compose.yml` hard-codes database and Redis passwords. | READ `render.yaml`, `docker-compose.yml` |
| LE-75 | B | REST surface is a fraction of the spec: no context query, objects, capsules or sessions routes. No OpenAPI. | READ |
| LE-76 | C | Backup and restore scripts have never been run in a test. `backup.sh` has a default password in it. | READ `scripts/backup.sh:13` |

### 2.5 Retrieval and Steno (M4)

| ID | Sev | Loose end | Evidence |
|---|---|---|---|
| LE-80 | B | Retrieval telemetry records no precision or recall, and there is no evaluation dataset. | READ `packages/retrieval/src/telemetry.ts` |
| LE-81 | B | Full-text results are not ordered by rank, and terms of one or two characters ("db", "ci", "ui") are dropped. | READ `context-objects-store.ts:234-254` |
| LE-82 | B | Token counts are `characters / 4`. The spec requires provider-aware estimation and tokenizer benchmarks for Steno. | READ `packages/steno/src/token-estimator.ts:26` |
| LE-83 | B | The alias dictionary is created and then ignored by the compiler. | READ `compiler.ts:338-341` (`_dictManager` unused) |
| LE-84 | C | Graph expansion is one hop from the first 20 candidates only. Scoring weights are constants, not configuration. | READ `retrieval-engine.ts:108` |

### 2.6 IDE (M5) and operations (M6)

| ID | Sev | Loose end | Evidence |
|---|---|---|---|
| LE-90 | B | The VS Code extension has no `vscode` import, no `engines`, no `contributes`. It is a state class and cannot be installed. It listens for event names (`conflict:detected`) the protocol does not define. | READ `apps/vscode-extension/` |
| LE-91 | B | `MetricsRegistry` and `EventTracer` are used by no app. There is no `/metrics` endpoint. | READ |
| LE-92 | B | No retention: events, expired leases and superseded objects grow without bound. | READ |
| LE-93 | C | Benchmarks ran on tiny datasets; no measurement at realistic volume. | READ `packages/e2e-tests/tests/benchmarks.test.ts` |
| LE-94 | C | Local database file permissions and at-rest protection are not addressed. | READ |

---

## 3. Decisions

Decisions already taken in this roadmap, with the reason. Tell me if you disagree with any before M1 starts.

| # | Decision | Why |
|---|---|---|
| D1 | **Reporting through MCP first (M1), passive capture second (M2).** | MCP already works across every agent that speaks it. Capture is per-agent work and needs M1's identity and conflict rules anyway. |
| D2 | **One database per repository at `~/.context-runtime/repos/<hash>/local.db`**, not `cwd/.context/`. | It is the layout in Architecture §7, it fixes subdirectories and worktrees (LE-06), isolates repos by construction (LE-07) and stops polluting the repo (LE-22). |
| D3 | **Repository identity** is resolved in this order: `CONTEXT_REPOSITORY_ID` env, a committed `.context-workspace.json`, the canonical git remote URL, the git common directory, the working directory. | Teammates and cloud must compute the same id without talking to each other. The committed file covers forks. |
| D4 | **The server process is the identity.** One stdio MCP process is one session in one capsule; the lease holder is that session, never an argument. | Removes impersonation locally (LE-05) and gives authorship for free (LE-10). |
| D5 | **Every MCP write becomes an event first**; context objects are projected from events by one pure function. | Architecture §3: events are canonical, objects are derived. It also puts every write through the secret filter (LE-08) and makes M3 sync a wiring job, not a redesign (LE-14). |
| D6 | **Path comparison is case-insensitive everywhere.** | A false conflict warning costs seconds; a missed one costs a merge. Laptops with different filesystems must agree. |
| D7 | **Tool names use underscores (`context_search`); dotted names stay accepted as aliases.** | Avoids client rejections (LE-16) without breaking anything already configured. |
| D8 | **The deployed cloud MCP path is frozen during M1.** The current `McpServer` class moves unchanged to a legacy file used only by `http.ts`; the local server is new code. | You asked for cloud later. This keeps the Render service and its tests working while local behaviour changes. M3 deletes the legacy file. |
| D9 | **Lease defaults: 15 minutes, max 60, renewed automatically on any tool call by the holder, released on process exit.** | 60 seconds with manual renewal (LE-20) cannot hold through one agent turn. |
| D10 | **Conflict rules are a fixed table** (M1 Task 6), not heuristics. | "No LLM, deterministic rules" from Architecture §3. |

Decisions I need from you later, not now:

| # | Question | Needed before |
|---|---|---|
| Q1 | For passive capture, is Claude Code the first agent to integrate (it has hooks that can block an edit), or another? | M2 |
| Q2 | One cloud service (merge `apps/server` and the HTTP MCP) or keep two? I recommend one. | M3 |
| Q3 | How do people log in to the cloud: GitHub sign-in, or invite tokens you issue by hand? | M3 |
| Q4 | Is vector search still wanted if the M4 evaluation shows full-text is enough? It needs an embedding model, which sits close to the "no LLM in the runtime" rule. | M4 |

---

## 4. M2 — Passive capture (task level)

**Goal:** an agent that never calls a tool still leaves intents, file activity, test results and placeholders behind, and is stopped before editing a file someone else holds.

**Depends on:** M1 (`ContextWriter`, `ConflictEngine`, `RepoIdentity`, the projector).

| Task | Build | Files | Acceptance |
|---|---|---|---|
| 2.1 CLI app | `context` command: `status`, `conflicts`, `lease`, `handoff`, `doctor`. Thin wrapper over the same local context the MCP server opens. | Create `apps/cli/` | `context status` in a repo prints active agents, leases and intents from the shared store. |
| 2.2 Claude Code hook adapter | `context hook <event>` reads the hook JSON on stdin. Session start: inject `context_current`. Before an edit: run `ConflictEngine.evaluate`; block on `critical`, warn otherwise. After an edit: emit `file.modified`. After a shell command: emit `command.*` and `test.*`. On each prompt: inject pending notices. | `apps/cli/src/hooks/claude-code.ts`; installer writes `.claude/settings.json` hooks | With two Claude Code sessions, the second is refused an edit on a file the first holds, with no tool call by either agent. Verify the hook JSON contract against Claude Code's current docs first. |
| 2.3 Git adapter | `context install-git-hooks` adds `post-commit`, `post-checkout`, `post-merge`. Emits `git.*` events and links the commit SHA to that session's open intents. | `apps/cli/src/hooks/git.ts` | A commit produces one `git.commit` event carrying branch and SHA; existing user hooks are chained, not overwritten. |
| 2.4 File watcher | `context watch` for agents without hooks. Recursive watch honouring `.gitignore` and `PathFilter`; debounced. Attributes to user and device only, never to an agent. | `packages/events/src/watchers/fs-watcher.ts` | Saving a file emits one `file.modified` within 2 s; `.env` and ignored paths emit nothing. |
| 2.5 Projector rules for captured events | Extend `projectEvent`: `file.modified` to live `STATE`, `test.failed` to `TEST_RESULT` and `ERROR`, `command.failed` to `ERROR`. | `packages/events/src/projector.ts` | Synthetic events from Workflow §7 produce exactly the listed objects. |
| 2.6 Placeholder pipeline | On `file.modified`, read the file, run `scanContentForPlaceholders`, upsert candidates keyed by file and line text; mark resolved when the marker disappears. | `packages/runtime/src/placeholder-pipeline.ts` | Adding `// TODO: real timeout` creates one candidate; removing it resolves it; re-saving does not duplicate. |
| 2.7 Promotion | Call `checkPromotion` after each projection; count evidence events per object; add a `context_confirm` tool for the human-confirmation rule. | `packages/runtime/src/promotion-runner.ts` | A candidate with 3 evidence events becomes `active`; one that needs confirmation stays until confirmed. |
| 2.8 Raw content | Route prompt and tool-result bodies from hooks into `ChunkStore`; events carry a `LargeContentRef` and a preview. Raw content never leaves the machine. | `packages/runtime/src/raw-capture.ts` | Write, restart, read by reference without scanning; a corrupted chunk is detected by checksum. |
| 2.9 Honest capability matrix | Replace `UniversalAgentAdapter` defaults with one adapter per integrated agent, each declaring only what it does. | `packages/events/src/adapters/` | No adapter reports a capability without a test that exercises it. |

---

## 5. M3 — Cloud (task level, deferred)

**Goal:** two laptops share context and conflicts through one authenticated server, survive being offline, and never see another repository.

**Depends on:** M1 (events with identity, projector, conflict rules). Independent of M2.

| Task | Build | Files | Acceptance |
|---|---|---|---|
| 3.1 One server | Fold the HTTP MCP endpoint into `apps/server`. Delete `apps/mcp/src/cloud-backend.ts` and the legacy MCP class. One migration list. | `apps/server/src/routes/mcp.ts`; remove duplicates | One container serves REST, WebSocket and `/mcp`; one migrations table. |
| 3.2 Auth | Persist users, devices, workspace membership and hashed API tokens in Postgres. Fastify `preHandler` verifies a token and derives the permitted repositories; the request's `repositoryId` is checked against them, never trusted. Constant-time compares. Fail closed when no secret is configured. | `apps/server/src/auth/`; `packages/security/src/auth.ts` | A token for repo A gets 403 on repo B on every route including WebSocket and `/mcp`; a revoked device is refused after a server restart. |
| 3.3 Ingestion | Run `validateContextEvent`; per-event results even when one fails; size and rate limits; batch insert. | `apps/server/src/routes/events.ts` | An invalid event is rejected alone; a storage failure on event 3 of 5 still reports 1 and 2 as stored. |
| 3.4 Ordering | Server sequence from a Postgres sequence per repository, written on the event row. Redis only carries it. | `apps/server/src/db/pg-events-store.ts` | Flush Redis; the next event's sequence continues from Postgres. |
| 3.5 Server projection | Run `projectEvent` on ingested events into Postgres `context_objects` and `relations`. Add `provenance`, `valid_from`. Rebuild command recomputes objects from events. | `apps/server/src/projection/` | Drop the objects table, rebuild, get identical rows (Build Plan Phase 10). |
| 3.6 Sync up | Wire `OutboxProcessor` to `SyncClient` with a bearer token and the real identity columns. | `packages/runtime/src/runtime.ts`, `sync-client.ts` | Disconnect, write 50 events, reconnect: all 50 on the server once each. |
| 3.7 Sync down | Pull by server sequence with paging; project locally; skip own events. | `packages/runtime/src/sync-down.ts` | Laptop B sees laptop A's decision without calling a search tool first. |
| 3.8 Cloud leases | One implementation of the M1 rule table against Postgres, serialised per repository with an advisory lock. Local lease table mirrors it; offline leases are marked unsynced and reconciled on reconnect. | `apps/server/src/leases/lease-engine.ts` | 50 concurrent acquires on one file from two connections: exactly one winner, zero 500s. Tested against real Postgres in a container, not a fake. |
| 3.9 Realtime | WebSocket per Technical Spec §10: `AUTH`, `SUBSCRIBE`, `EVENT`, `ACK`, `CONFLICT`. Blocking stream reads, not polling. Runtime turns pushed events into M1 notices. | `apps/server/src/routes/realtime.ts`, `packages/runtime/src/realtime-client.ts` | B receives A's conflict within 1 s with no polling request in the server log. |
| 3.10 REST surface | The routes in Technical Spec §9, generated OpenAPI, and a decision recorded on `/v1` vs `/api/v1`. | `apps/server/src/routes/` | Every listed route has a contract test. |
| 3.11 Deploy | Secrets from environment only; persistent volume or no SQLite on the server; CORS allow-list; `.env.production.example` complete; `DEPLOYMENT.md` rewritten from what was actually run; backup then restore exercised in CI. | `render.yaml`, `docker-compose.yml`, `scripts/`, `docs/DEPLOYMENT.md` | A clean machine reaches a healthy stack by following the doc verbatim. |
| 3.12 Live CI | A CI job with Postgres and Redis service containers runs the gated live tests and a two-runtime end-to-end. | `.github/workflows/ci.yml` | The live suite runs on every push and cannot be silently skipped. |

---

## 6. M4 — Retrieval and Steno (task level)

| Task | Build | Acceptance |
|---|---|---|
| 4.1 Evaluation set | 60 or more labelled queries over a fixture repo covering the eight categories in Build Plan Phase 17, with expected object ids. | `pnpm eval:retrieval` prints precision, recall, irrelevant rate, latency and tokens, reproducibly. |
| 4.2 Full-text ranking | Order by `bm25()`, keep short technical terms, weight resource and title above body. | Recall at 10 on the set does not drop; ordering test passes. |
| 4.3 Configurable scoring | Weights from config; a tuning script that reports the best set on the evaluation data. | Changing a weight changes ranking with no code edit. |
| 4.4 Real token counts | `TokenEstimator` implementations backed by real tokenizers where available; heuristic stays the fallback. | Budget test passes with the real estimator; estimator error against provider counts is reported. |
| 4.5 Steno benchmark | Compare Steno, Markdown and JSON token counts on real compiled contexts per tokenizer. Use or delete the alias dictionary based on the numbers. | A committed results table; the compiler uses whichever format wins. |
| 4.6 Vector search | Only if 4.1 shows a recall gap full-text cannot close (see Q4). | Recall improves on the set by a stated margin, or the task is closed as not needed. |

## 7. M5 — VS Code extension (task level)

| Task | Build | Acceptance |
|---|---|---|
| 5.1 Local daemon | `context daemon`: localhost HTTP and WebSocket over the repo store, since stdio MCP processes are private to their agent. | The extension and the CLI read the same live state. |
| 5.2 Real extension | Manifest with `engines.vscode`, activation events, tree views (agents, conflicts, handoffs, placeholders), status bar, commands; bundled to a `.vsix`. | Installs in VS Code; views populate from a running daemon. |
| 5.3 Notifications | A critical conflict on an open file raises a notification; placeholder lines get an editor decoration. | Manual test with two agents on one file. |
| 5.4 Protocol alignment | Use protocol event names; delete the invented `conflict:detected` names. | Type-checked against `EventTypes`. |

## 8. M6 — Operations (task level)

| Task | Build | Acceptance |
|---|---|---|
| 6.1 Metrics and tracing | Wire `MetricsRegistry` and `EventTracer` into runtime and server; `/metrics`; correlation ids in every log line. | One event is traceable from local capture to another client's notice. |
| 6.2 Retention | Compact ephemeral events, purge ended leases, archive superseded objects after a configurable age. | Database size stays flat in a 7-day soak simulation. |
| 6.3 Realistic benchmarks | 100k events and 20k objects; record local write, search, compile and lease latency. | A committed baseline with the hardware it ran on. |
| 6.4 Security audit | Local file permissions, secret-filter coverage and false-positive rate, token expiry, WebSocket and MCP authorisation, audit events. | Findings list with every critical item fixed and tested. |
| 6.5 Failure drills | Kill the runtime mid-write, corrupt a chunk, restart Postgres and Redis under load, replay duplicates and out-of-order events, all against real services. | No durable event lost; no cross-repository row returned. |

---

## 9. Order and exit criteria

1. **M0** — exit: `pnpm build && pnpm typecheck && pnpm lint && pnpm test` green on a clean clone with nothing else running; CI green; BUILD_STATUS regenerated from command output.
2. **M1** — exit: the local two-agent suite passes with real processes, and a manual run with two *different* real agents is recorded in BUILD_STATUS.
3. **M2** — exit: a Claude Code session with hooks installed is blocked on a held file without calling a tool.
4. **M3** — exit: two-laptop end-to-end with auth, offline and reconnect, in CI.
5. **M4, M5, M6** — any order after M3; M4 can start after M1 since it is local.

After each milestone, update `docs/BUILD_STATUS.md` with numbers pasted from the commands, per Build Plan rule 12.
