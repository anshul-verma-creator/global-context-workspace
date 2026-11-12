# Global Context Workspace — Build Status

_Last updated: 2026-11-12, against commit `8c66690` (code state is the same as `193c840` plus lint, test gating, `.env.production.example` and CI)._

This document replaces an earlier version that claimed all 30 phases were complete and 202 of 202 tests passing. That claim was not true. Everything below is taken from commands run on 2026-11-12 or from reading the cited file. Where a number appears it was pasted from command output, not typed.

The audit behind the status words is `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md`. Its `LE-xx` ids are used below.

## Current state

- Current phase: Build Plan phases 0 to 30 have been built in some form. None of the later phases is closed against its acceptance criteria except where the matrix says `Working`.
- Milestone in progress: M0 (tests, lint and this document tell the truth). Next is M1 (see "Next step").
- Release state: not releasable. The cloud server has no authentication (LE-60) and nothing connects a local runtime to it (LE-63).

## Tests run

### 2026-11-12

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
| 1 | Protocol package | Library only | `packages/protocol/src/validation.ts` (17 tests). Nothing at runtime calls `validateContextEvent`; the server's event route uses a zod body check instead (`apps/server/src/routes/events.ts`, LE-72). |
| 2 | Local SQLite runtime | Library only | `packages/database` (33 tests). `apps/mcp/src/cli.ts` writes only repositories, context objects and relations; nothing in an app writes events, outbox rows, capsules or sessions (LE-14, LE-23). No repository discovery; the database path is `cwd/.context/context.db` (LE-06). |
| 3 | Raw chunk storage | Library only | `packages/events/src/chunk-store.ts`; imported only by `packages/events/tests/events.test.ts` (LE-54). |
| 4 | Event normalization | Library only | `packages/events/src/adapters/*` (`packages/events/tests/agent-adapter.test.ts`) reshape event objects; no app imports them and nothing watches files, Git or a terminal (LE-50). |
| 5 | Secret filtering | Library only | `packages/security/src/secret-filter.ts`; applied on server ingestion (`apps/server/src/routes/events.ts`, test "blocks events containing secrets and stores safe events"). Weakest part: MCP writes skip it (LE-08), and the server passes `{}` so no workspace configuration is ever loaded. |
| 6 | Cloud Context Server | Library only | `apps/server/src/routes/events.ts` POST/GET `/api/v1/events` (14 tests, mocks). Weakest part: no code sends events to it from a runtime (`SyncClient` is constructed only in tests, LE-63) and the server has no authentication or repository authorization (LE-60). |
| 7 | Redis realtime system | Library only | `apps/server/src/redis/event-stream.ts` and `routes/realtime.ts` (mocks). Weakest part: live state is never written outside the unwired `StateRebuilder`; the WebSocket polls Redis every 500 ms with no subscribe, ack or auth (LE-71). |
| 8 | Offline synchronization | Library only | `packages/runtime/src/outbox-processor.ts`, `sync-client.ts` (tested in `offline-sync.test.ts`). Default delivery function returns `false` and `SyncClient` is constructed by no app (LE-63); sync sends fixed `ws_default`/`user_default`/`device_default` identity (LE-64). |
| 9 | Capsules and session attachment | Library only | `packages/runtime/src/session-manager.ts`, `packages/database/src/capsules-store.ts`. No app creates capsules or sessions (LE-23); every MCP session is `mcp-agent` (LE-10); capsules are not named after the native chat (LE-56). |
| 10 | Live repository state | Library only | `apps/server/src/redis/state-rebuilder.ts` (mock test in `server.test.ts`); exported but never constructed by the server, so the live-state endpoint returns nothing a running server wrote. |
| 11 | Lease/conflict engine | Stub | Local path: `apps/mcp/src/mcp-server.ts` keeps leases in a per-process `Map`, so two agent processes are both granted the same file (LE-01); `context.conflicts` always returns `activeConflicts: []` (LE-02). Server path: `apps/server/src/leases/lease-engine.ts` (mocks only), severity always `high`, check-then-insert (LE-70), no conflict events published. |
| 12 | Context objects | Stub | Create, retrieve, relate and supersede work through the MCP tools (`mcp-server.ts`, `packages/database`). Weakest part: provenance is invented (`gen-<id>`) and no event is recorded, so a decision cannot be traced to a source event (LE-14). |
| 13 | Deterministic context promotion | Missing | Only the promotion thresholds exist (`packages/context-compiler/src/promotion.ts`, `checkPromotion` called by no app, LE-53). No code derives decision, intent, error or test candidates from events; only `extractPlaceholderFromEvent` exists. |
| 14 | Placeholder system | Library only | `packages/runtime/src/placeholders.ts`; `report_placeholder` registers one and retrieval returns status and intended replacement (`mcp-server.ts` lines 812-826). Weakest part: content scanning is fed by nothing (LE-52) and no tool calls `transition`, so placeholders never resolve (LE-18). |
| 15 | Handoff system | Working | `packages/runtime/src/handoffs.ts`, used by `context.handoff` in `apps/mcp/src/mcp-server.ts`; tested in `placeholders-handoffs.test.ts` and `mcp-server.test.ts`. |
| 16 | Retrieval engine | Missing | Stages 1 to 3 and reranking run locally (`packages/retrieval/src/retrieval-engine.ts`, used by `context.current`). Weakest part: no PostgreSQL full-text stage and no pgvector stage; Postgres migrations create no vector column or index (LE-73). Exact-resource matches from stage 2 are not added to candidates (LE-19). |
| 17 | Retrieval evaluation | Missing | No evaluation dataset or reproducible benchmark; telemetry records no precision or recall (LE-80). |
| 18 | Context compiler | Working | `packages/context-compiler/src/compiler.ts`, used by `RuntimeContextAssembler` and so by `context.current` (12 tests). Known defect against the acceptance criterion: the budget is checked on per-block previews and the final output is measured but not enforced, so the roadmap's experiment saw a budget of 200 return about 251 tokens (LE-11, EXP S1.20, not re-run here; confirmed by reading `compiler.ts`); token counts are characters / 4 (LE-82). |
| 19 | Context Steno | Library only | Serializer and parser are used by the compiler and MCP and round-trip in `packages/steno/tests` (12 tests). Weakest part: the alias dictionary is created and ignored by the compiler (LE-83) and there are no tokenizer benchmarks (LE-82). |
| 20 | MCP server | Working | All ten tools in the Build Plan list are in `MCP_TOOLS` (`apps/mcp/src/mcp-server.ts`); stdio entry `apps/mcp/src/cli.ts`; 28 tests pass, 4 skipped. Two of the ten are Stub-grade: `context.lease` is per-process and `context.conflicts` is always empty (phase 11); arguments are not validated (LE-12). |
| 21 | Agent adapter framework | Library only | `packages/events/src/adapters/agent-adapter.ts` advertises Claude, Cursor and OpenDevin capabilities with no integration behind any of them (LE-50, LE-55); no app imports it. |
| 22 | IDE extension | Stub | `apps/vscode-extension/src/extension-controller.ts` is a state class: no `vscode` import, no `engines`, no `contributes` in `package.json`, and no local HTTP/WebSocket connection (LE-90). |
| 23 | Authentication and authorization | Library only | `packages/security/src/auth.ts` (`TokenManager`, `AuthorizationEngine`, `DeviceRegistry`; `packages/security/tests/auth.test.ts`). Imported by no app; the device registry is an in-memory `Map` and the signature compare is not constant-time (LE-61). |
| 24 | Observability | Library only | `packages/shared/src/metrics.ts` (`MetricsRegistry`, `EventTracer`) is imported by no app and there is no `/metrics` endpoint (LE-91). Structured logging via `createLogger` is used everywhere. |
| 25 | End-to-end multi-agent test | Stub | `packages/e2e-tests/tests/multi-agent.test.ts` runs both "laptops" in one process against `createMockSql` leases (LE-35); no two-process or live-stack run is recorded. The roadmap's experiment with two stdio MCP processes (EXP S1.9, S1.10; not re-run here) found leases do not collide across processes (LE-01); the per-process `Map` in `mcp-server.ts` is consistent with that. |
| 26 | Failure/recovery tests | Stub | `packages/e2e-tests/tests/failure-recovery.test.ts` (12 cases) uses `createMockSql` and in-process objects; no Redis restart, PostgreSQL restart or server restart is performed, and the "unauthorized repository access" case calls `AuthorizationEngine` directly, which no server uses. |
| 27 | Performance benchmarks | Stub | `packages/e2e-tests/tests/benchmarks.test.ts` (8 tests) runs 50 to 1,000 operations in process; the "cloud ingestion" and "realtime latency" cases time the filter pipeline and sequencing code, not the server (LE-93). No baseline is recorded in this document. |
| 28 | Security audit | Stub | `packages/e2e-tests/tests/security-audit.test.ts` exercises library controls. Critical items remain open: LE-08 (secrets in decisions unredacted), LE-60 (no server auth), LE-62 (HTTP MCP open when `MCP_API_KEY` is unset). No audit findings list exists. |
| 29 | Production packaging | Stub | `apps/server/Dockerfile`, `apps/mcp/Dockerfile`, `docker-compose.yml`, `render.yaml`, `scripts/backup.sh`, `/health` and `/ready` exist; `production-packaging.test.ts` mostly asserts file contents. No image build, clean deploy or backup-restore run against a real database was done in this audit (LE-74, LE-76). Several claims in `docs/DEPLOYMENT.md` are not backed by code and are marked there. |
| 30 | Final acceptance | Stub | `packages/e2e-tests/tests/final-acceptance.test.ts` is one in-process test. Several of the plan's final requirements are not met: authentication (phase 23), IDE integration (phase 22), observability (phase 24), retrieval evaluation (phase 17), multi-user and multi-agent over a shared server (phases 6 to 8, 11). |

### Where the code disagreed with the roadmap

Each phase line above was written after opening the file the roadmap cites. The code agreed with every `LE` id used (LE-01, 02, 08, 11, 13, 23, 50, 53, 54, 60, 61, 63, 71, 73, 90, 91). Experiment results (EXP) were not re-run. Differences from the roadmap:

- LE-31 (lint cannot start) is closed by Task 0.1; lint now runs with per-package warning ceilings.
- LE-32, LE-33 and LE-34 are closed by Tasks 0.2 and 0.3: live-stack tests are skipped unless `CONTEXT_LIVE_URL` is set, and `.env.production.example` is tracked. Skips are now counted as skips above, not as passes.
- LE-36 (no CI) is closed by `.github/workflows/ci.yml`, which has not yet run on GitHub.
- The previous version of this document numbered phases 3 to 19 differently from the Build Plan (for example its "Phase 6" was the context compiler; the Build Plan's phase 6 is the cloud server). This version uses the Build Plan's numbers only.

## Known issues

The full list, with severity and evidence, is in `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md` section 2. The ones that most change what this software can be trusted to do today:

- Two local agents on one machine are not stopped from taking the same file (LE-01, LE-02, LE-03, LE-04, LE-05).
- Agents started in a subdirectory or a different worktree of one repository get separate databases (LE-06).
- A secret written through an MCP tool is stored and served unredacted (LE-08).
- The token budget can be exceeded (LE-11); missing arguments are accepted (LE-12).
- The cloud server has no authentication (LE-60) and nothing connects a runtime to it (LE-63); the HTTP MCP endpoint is open when `MCP_API_KEY` is unset (LE-62).
- No test has run against real PostgreSQL or Redis (LE-34, LE-35).
- `docs/DEPLOYMENT.md` contained claims the code does not back; they are marked "Planned, not implemented" in that file.

## Lint debt

`pnpm lint` runs ESLint with `--max-warnings` set to each package's current warning count, so the count can only go down. Rules that had violations are set to `warn` in `eslint.config.mjs`; all other rules stay at `error`.

| Package | Warnings |
|---|---|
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

Milestone M1, local multi-agent: different agents on one machine share memory and cannot collide silently. The plan is `docs/superpowers/plans/2026-11-12-m0-m1-local-multi-agent.md`. M0 closes when CI is green on GitHub for the commit that adds this document. After each milestone this document is updated with numbers pasted from the commands, per Build Plan rule 12.
