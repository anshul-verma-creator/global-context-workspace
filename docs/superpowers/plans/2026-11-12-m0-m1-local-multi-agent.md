# M0 + M1: Honest Baseline and Local Multi-Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Different AI agents running on one machine in the same repository share one memory and are warned or stopped before they edit the same code, with every claim in the status doc backed by a command that passes on a clean clone.

**Architecture:** Each agent launches its own stdio MCP server process. All processes for a repository open one SQLite database under `~/.context-runtime/repos/<hash>/`, found by resolving the repository's identity from git. Every write becomes an immutable event that passes the secret filter, and context objects are projected from events by one pure function; leases live in SQLite and conflicts are computed from a fixed rule table over leases and live intents.

**Tech Stack:** TypeScript 5.5, Node.js >= 22, pnpm >= 10 workspaces, better-sqlite3 (WAL), Vitest 2, ESLint 9 with `typescript-eslint`.

**Spec:** `docs/01_ARCHITECTURE.md`, `docs/02_WORKFLOW.md`, `docs/03_TECHNICAL_SPECIFICATION.md`, `docs/04_AI_AGENT_BUILD_PLAN.md`. Inventory and decisions: `docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md` (LE-xx and D-x numbers below refer to it).

## Global Constraints

- No LLM or AI service inside the runtime. Deterministic rules, indexes and explicit agent declarations only (Architecture §3, Build Plan rule 6).
- Raw events are immutable. Context objects are derived from events. Current state is rebuildable (Architecture §3).
- Repository isolation at every layer: a process bound to repository X must refuse any other `repositoryId` (Architecture §3, Tech Spec §11).
- Local-first: persist locally before anything else; nothing in this plan sends data off the machine.
- Secret filtering happens before persistence of anything an agent wrote (Architecture §18).
- Context budget is a hard maximum; hard-required context is never dropped for lower-ranked content (Tech Spec §15).
- Migrations are append-only. Never edit an existing migration (`packages/database/src/migrations.ts:25`).
- Protocol changes are additive and recorded in `packages/protocol/CHANGELOG.md` (Build Plan rule 15). `PROTOCOL_VERSION` stays `1` for optional-field additions.
- Never remove functionality from a completed phase without recording the reason in `docs/BUILD_STATUS.md` (Build Plan rule 14).
- stdio MCP: stdout carries only newline-delimited JSON-RPC 2.0; all logs go to stderr (`apps/mcp/src/cli.ts:4`).
- Node `>=22.0.0`, pnpm `>=10.0.0` (`package.json` engines). No new third-party runtime dependencies in M1 (workspace packages may depend on each other).
- The cloud path (`apps/mcp/src/http.ts`, `cloud-backend.ts`, `apps/server`) must keep its current behaviour and passing tests throughout (D8).
- Run `pnpm build` before `pnpm test`: workspace packages resolve each other through `dist/`.

## Review Focus

Failure modes the specs imply but do not spell out. Each has a pinning test in the named task.

1. **An agent dies while holding a lease.** Others must not be blocked forever: the lease stops blocking at `expiresAt`. Task 5 (`expired lease is not a blocker`) and Task 12 (`killed agent's lease expires`).
2. **Two processes ask for the same file in the same millisecond.** Exactly one is granted. Task 5 (`two connections race`) and Task 12 (`lease race, 20 rounds`).
3. **The same file is named differently** (backslashes, `./`, absolute path, different case, a parent directory). They must collide. Task 2 (table test) and Task 12 (`spelling variants collide`).
4. **An agent sends missing, wrong-typed or enormous arguments.** Nothing is stored and the agent gets a message it can act on. Task 9 (`validateArgs`) and Task 10 (`rejects call with no decision text`).
5. **A secret is pasted into a decision or rationale.** It never reaches the database in clear text and is never returned to another agent. Task 7 (`blocks a private key`, `redacts an AWS key`).

---

## File Structure

New files and their single responsibility.

| File | Responsibility |
|---|---|
| `packages/shared/src/resource-path.ts` | Normalise a resource path; say how two resources relate. Pure. |
| `packages/shared/src/id.ts` (modify) | Add `derivedId(seed)`. |
| `packages/runtime/src/repo-identity.ts` | Resolve repository id, root, branch and storage directory from a working directory. |
| `packages/runtime/src/agent-identity.ts` | Resolve who this process is. |
| `packages/database/src/leases-store.ts` | Lease rows in SQLite; atomic acquire. |
| `packages/database/src/migrations.ts` (modify) | Migrations 10 and 11. |
| `packages/events/src/projector.ts` | `projectEvent(event)`: event to object drafts, relation drafts, status updates. Pure. |
| `packages/runtime/src/conflict-engine.ts` | Rule table; evaluate my resources against others' leases and intents. |
| `packages/runtime/src/context-writer.ts` | Build an event, run it through the event loop, apply the projection, in one transaction. |
| `apps/mcp/src/legacy-cloud-mcp-server.ts` | The current `McpServer`, moved unchanged, used only by `http.ts` (D8). |
| `apps/mcp/src/tool-definitions.ts` | Tool names, schemas, descriptions, alias map, server instructions. |
| `apps/mcp/src/arg-validation.ts` | Validate tool arguments against a tool's JSON schema subset. |
| `apps/mcp/src/local-agent-context.ts` | Open everything one local agent process needs. |
| `apps/mcp/src/notices.ts` | What changed that this session should hear about. |
| `apps/mcp/src/tool-handlers.ts` | One function per tool. |
| `apps/mcp/src/local-mcp-server.ts` | JSON-RPC dispatch for the local server. |
| `packages/e2e-tests/tests/local-multi-agent.test.ts` | Real processes, real SQLite, the whole local story. |

---

# M0 — Honest baseline

### Task 0.1: Make lint run

**Files:**
- Rename: `eslint.config.js` to `eslint.config.mjs`
- Modify: `package.json` (root devDependencies), `apps/mcp/package.json`, `apps/vscode-extension/package.json`
- Delete: `package-lock.json`

**Interfaces:**
- Produces: `pnpm lint` exits 0 on a clean clone.

- [ ] **Step 1: Reproduce the failure**

Run: `pnpm lint`
Expected: FAIL with `Cannot find package 'typescript-eslint' imported from ...eslint.config.js`

- [ ] **Step 2: Fix the dependency**

In root `package.json` devDependencies: add `"typescript-eslint": "^8.0.0"` and `"@eslint/js": "^9.0.0"`; remove `@typescript-eslint/eslint-plugin` and `@typescript-eslint/parser` (the meta package provides both). Rename the config to `.mjs` so Node stops warning about module type. Add `"lint": "eslint src"` to `apps/mcp/package.json` and `apps/vscode-extension/package.json`. Delete `package-lock.json` (this is a pnpm workspace; LE-37). Run `pnpm install`.

- [ ] **Step 3: Record the real baseline**

Run: `pnpm -r --no-bail lint` and keep the output for Step 4.
Expected: ESLint now starts and reports rule violations per package (the code has many `as any` casts).

- [ ] **Step 4: Make the gate enforceable without a rewrite**

In `eslint.config.mjs`, for every rule that has existing violations, set it to `'warn'` and leave the rest at `'error'`. Add `--max-warnings <N>` to each package's lint script, where N is that package's current warning count from Step 3, so the count can only go down. Record the per-package counts in `docs/BUILD_STATUS.md` under "Lint debt".

- [ ] **Step 5: Verify**

Run: `pnpm lint`
Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "build: make eslint run and pin warning ceilings"
```

### Task 0.2: Tests that need a live stack are gated, not failing

**Files:**
- Move: `packages/e2e-tests/tests/live-integration.test.ts` to `packages/e2e-tests/tests/live/live-integration.test.ts`
- Modify: `packages/e2e-tests/tests/workflow-e2e.test.ts`, `apps/mcp/tests/cloud-backend.test.ts`, `packages/e2e-tests/package.json`
- Create: `packages/e2e-tests/tests/live/live-env.ts`

**Interfaces:**
- Produces: `export const LIVE_URL: string | undefined` (from `process.env.CONTEXT_LIVE_URL`) and `export const liveDescribe` (`describe.skipIf(LIVE_URL === undefined)`), both from `live-env.ts`. Script `test:live` in `packages/e2e-tests/package.json`: `vitest run tests/live`.

- [ ] **Step 1: Reproduce**

Run: `pnpm --filter @context-workspace/e2e-tests test`
Expected: FAIL, 10 failed (9 with `ECONNREFUSED ...:3000`, 1 missing `.env.production.example`).

- [ ] **Step 2: Gate the live suites**

Write `live-env.ts` as specified. In `live-integration.test.ts` replace every `http://localhost:3000` with `LIVE_URL` and wrap the suite in `liveDescribe`. In `workflow-e2e.test.ts`, the five steps that call the server (Steps 0, 10, 11, 12, 13) move into a `liveDescribe` block in a new file `tests/live/workflow-live.test.ts`; the remaining steps stay where they are and must not depend on the moved ones.

- [ ] **Step 3: Make the Postgres tests report as skipped**

In `apps/mcp/tests/cloud-backend.test.ts`, probe Postgres once with top-level `await` (3 s connect timeout) into `const pgAvailable: boolean`, then use `describe.skipIf(!pgAvailable)`. Delete every `if (!isPgAvailable) { console.warn(...); return; }` block (LE-34).

- [ ] **Step 4: Verify**

Run: `pnpm --filter @context-workspace/e2e-tests test && pnpm --filter @context-workspace/mcp test`
Expected: 0 failed except the `.env.production.example` test (fixed in Task 0.3); the output shows the live and Postgres suites as **skipped**, with a count.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: gate live-stack tests behind CONTEXT_LIVE_URL and report skips"
```

### Task 0.3: Ship `.env.production.example`

**Files:**
- Create: `.env.production.example`
- Modify: `.gitignore`

- [ ] **Step 1: The failing test already exists**

Run: `pnpm --filter @context-workspace/e2e-tests exec vitest run tests/production-packaging.test.ts`
Expected: FAIL on `verifies .env.production.example contains all critical operational variables`.

- [ ] **Step 2: Add the file and un-ignore it**

`.gitignore`: add `!.env.production.example` directly under `!.env.example`. The file must contain these keys (the test at `production-packaging.test.ts:65-74` asserts them): `NODE_ENV=production`, `PORT=`, `HOST=`, `DATABASE_URL=`, `REDIS_URL=`, `AUTH_SECRET_KEY=`, `MCP_API_KEY=`, `CORS_ORIGIN=`, `LOG_LEVEL=`. Values are placeholders such as `change-me`; no real secrets.

- [ ] **Step 3: Verify, then commit**

Run the Step 1 command. Expected: PASS.

```bash
git add .gitignore .env.production.example && git commit -m "chore: add production env example"
```

### Task 0.4: CI

**Files:**
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Produces: one job `verify` on a matrix of `ubuntu-latest` and `windows-latest`, Node 22, pnpm 10.16.1, running in order: `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`. Triggers: `push` and `pull_request`. No service containers in M0 (the live job belongs to roadmap task 3.12).

- [ ] **Step 1: Write the workflow** as specified, using `pnpm/action-setup` and `actions/setup-node` with `cache: pnpm`.
- [ ] **Step 2: Verify locally** that the exact command sequence exits 0 from a fresh clone in a temp directory.
- [ ] **Step 3: Commit**

```bash
git add .github/workflows/ci.yml && git commit -m "ci: build, typecheck, lint and test on linux and windows"
```

### Task 0.5: Rewrite the status doc from evidence

**Files:**
- Rewrite: `docs/BUILD_STATUS.md`
- Rename: `docs/README(2).md` to `docs/README.md`
- Modify: `docs/DEPLOYMENT.md`
- Create: `packages/protocol/CHANGELOG.md`

- [ ] **Step 1: Regenerate the numbers**

Run: `pnpm -r --no-bail test 2>&1 | grep -E "Test Files|Tests "` and paste the output verbatim into the doc under a dated heading. No hand-typed totals.

- [ ] **Step 2: Rewrite the phase matrix**

One row per phase 0 to 30 with exactly one status and one line of evidence (a file path or a test name):
`Working` (used by a running entry point and tested), `Library only` (code and unit tests exist, nothing calls it), `Stub`, `Missing`. Use the roadmap inventory as the source: for example Phase 21 adapters is `Library only` (LE-50), Phase 22 IDE extension is `Stub` (LE-90), Phase 23 auth is `Library only` (LE-61), Phase 16 vector search is `Missing` (LE-73). Add sections "Known issues" (link to the roadmap), "Lint debt" (from Task 0.1), "Next step" (M1), as Build Plan rule 12 requires.

- [ ] **Step 3: Correct `DEPLOYMENT.md`**

Mark as "Planned, not implemented" each claim the code does not back: the HNSW `vector(1536)` index, Prometheus metrics, device revocation surviving restart, repository-scoped tokens returning 403. Do not delete the sections.

- [ ] **Step 4: Start the protocol changelog** with one entry: `1 — baseline as of 193c840`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "docs: status matrix from evidence; mark unimplemented deployment claims"
```

---

# M1 — Local multi-agent

### Task 1: `derivedId`

**Files:**
- Modify: `packages/shared/src/id.ts`
- Test: `packages/shared/tests/shared.test.ts`

**Interfaces:**
- Produces: `derivedId(seed: string): string` — a UUID-v4-shaped string computed from `sha256(seed)`: first 32 hex chars, version nibble forced to `4`, variant nibble forced to one of `8 9 a b`, formatted 8-4-4-4-12.

- [ ] **Step 1: Write the failing test**

```ts
it('derivedId is stable, distinct per seed, and UUID-v4 shaped', () => {
  expect(derivedId('evt_1:0')).toBe(derivedId('evt_1:0'));
  expect(derivedId('evt_1:0')).not.toBe(derivedId('evt_1:1'));
  expect(derivedId('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
```

- [ ] **Step 2: Run** `pnpm --filter @context-workspace/shared test` — Expected: FAIL, `derivedId is not defined`.
- [ ] **Step 3: Implement** in `id.ts` using `node:crypto` `createHash`.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(shared): derivedId for replay-safe object ids"`

### Task 2: Resource paths

**Files:**
- Create: `packages/shared/src/resource-path.ts`
- Modify: `packages/shared/src/index.ts` (export it)
- Test: `packages/shared/tests/resource-path.test.ts`

**Interfaces:**
- Produces:

```ts
export type ResourceRelation = 'same' | 'ancestor' | 'descendant' | 'sibling-symbol' | 'none';
export interface ParsedResource { path: string; symbol?: string }
export function normalizeResource(input: string, repoRoot?: string): string;
export function parseResource(normalized: string): ParsedResource;
export function resourceKey(normalized: string): string;
/** How THEIR resource relates to MINE. 'ancestor' = theirs contains mine. */
export function relateResources(mine: string, theirs: string): ResourceRelation;
```

Rules for `normalizeResource`, in order: trim; throw `ValidationError` (from `./errors.js`) if empty; split off a trailing `#symbol` at the last `#`; replace `\` with `/`; if the path is absolute and under `repoRoot` (compare case-insensitively after the same slash conversion) make it repo-relative, if absolute and outside keep it absolute; collapse `.` and `..` segments with `path.posix.normalize`; strip a leading `./` and any trailing `/`; an empty result is `.` (the repo root); re-attach `#symbol`.
`resourceKey` lower-cases the path part only; the symbol keeps its case (D6).
`relateResources` compares keys: equal is `same`; `.` is an ancestor of everything; path A is an ancestor of path B only at a `/` boundary; a path with no symbol is an ancestor of the same path with a symbol; same path with two different symbols is `sibling-symbol`.

- [ ] **Step 1: Write the failing tests**

```ts
const N = 'src/payment/retry.ts';
it.each([
  ['./src/payment/retry.ts', N],
  ['src\\payment\\retry.ts', N],
  ['src/a/../payment/retry.ts', N],
  ['src/payment/', 'src/payment'],
  ['  src/payment/retry.ts  ', N],
  ['src/x.ts#Foo.bar', 'src/x.ts#Foo.bar'],
  ['./', '.'],
])('normalizeResource(%j) -> %j', (input, expected) => {
  expect(normalizeResource(input)).toBe(expected);
});
it('makes absolute paths repo-relative on both platforms', () => {
  expect(normalizeResource('C:\\work\\repo\\src\\x.ts', 'c:/work/repo')).toBe('src/x.ts');
  expect(normalizeResource('/work/repo/src/x.ts', '/work/repo')).toBe('src/x.ts');
  expect(normalizeResource('/elsewhere/y.ts', '/work/repo')).toBe('/elsewhere/y.ts');
});
it('rejects empty input', () => {
  expect(() => normalizeResource('   ')).toThrow(ValidationError);
});
it.each([
  [N, N, 'same'],
  ['SRC/Payment/Retry.ts', N, 'same'],
  [N, 'src/payment', 'ancestor'],
  ['src/payment', N, 'descendant'],
  [N, 'src/pay', 'none'],
  [N, '.', 'ancestor'],
  ['a.ts#foo', 'a.ts#bar', 'sibling-symbol'],
  ['a.ts#foo', 'a.ts', 'ancestor'],
  ['a.ts', 'a.ts#foo', 'descendant'],
  ['a.ts#foo', 'a.ts#Foo', 'sibling-symbol'],
  [N, 'docs/readme.md', 'none'],
])('relateResources(%j, %j) -> %s', (mine, theirs, rel) => {
  expect(relateResources(mine, theirs)).toBe(rel);
});
```

- [ ] **Step 2: Run** `pnpm --filter @context-workspace/shared test` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the four functions per the rules above.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(shared): resource path normalisation and relation"`

### Task 3: Repository identity

**Files:**
- Create: `packages/runtime/src/repo-identity.ts`
- Modify: `packages/runtime/src/index.ts`
- Test: `packages/runtime/tests/repo-identity.test.ts`

**Interfaces:**
- Produces:

```ts
export interface RepoIdentity {
  repositoryId: string;            // 'git:github.com/acme/app' | 'local:<16 hex>' | 'dir:<16 hex>' | env/file value verbatim
  rootPath: string;                // worktree top level, or cwd when not in git
  source: 'env' | 'file' | 'remote' | 'git-local' | 'directory';
  remoteUrl?: string;              // canonical form, no credentials
  branch?: string;
}
export function canonicalizeRemoteUrl(url: string): string;
export function resolveRepoIdentity(cwd: string, env?: NodeJS.ProcessEnv): RepoIdentity;
export function resolveContextHome(env?: NodeJS.ProcessEnv): string;   // CONTEXT_HOME ?? RUNTIME_DATA_DIR ?? ~/.context-runtime
export function repoStorageDir(contextHome: string, repositoryId: string): string; // <home>/repos/<sha256(repositoryId) first 16 hex>
```

Resolution order (D3): `env.CONTEXT_REPOSITORY_ID`; then `repositoryId` in `<rootPath>/.context-workspace.json`; then `git:` + canonical URL of remote `origin` (or the alphabetically first remote if there is no `origin`); then `local:` + first 16 hex of `sha256(realpath(git common dir))`; then `dir:` + first 16 hex of `sha256(realpath(cwd))`.
Git is queried with `execFileSync('git', [...], { cwd, timeout: 3000, windowsHide: true, stdio: ['ignore','pipe','ignore'] })`: `rev-parse --show-toplevel`, `rev-parse --git-common-dir`, `remote`, `remote get-url <name>`, `rev-parse --abbrev-ref HEAD`. Any failure falls through to the next source; it never throws.
`canonicalizeRemoteUrl` returns `host/path`, lower-cased, without scheme, user, password, port, trailing `.git` or trailing `/`.

- [ ] **Step 1: Write the failing tests**

```ts
it.each([
  'https://github.com/Acme/App.git',
  'https://user:tok3n@github.com/acme/app',
  'git@github.com:acme/app.git',
  'ssh://git@github.com:22/acme/app.git/',
])('canonicalizeRemoteUrl(%j)', (url) => {
  expect(canonicalizeRemoteUrl(url)).toBe('github.com/acme/app');
});
```

Fixture helper in the test file: `makeRepo(remote?: string)` creates a temp dir, runs `git init`, sets `user.email`/`user.name`, makes one commit, and optionally `git remote add origin <remote>`.

```ts
it('uses the remote when present', () => {
  const r = makeRepo('git@github.com:acme/app.git');
  expect(resolveRepoIdentity(r, {})).toMatchObject({ repositoryId: 'git:github.com/acme/app', source: 'remote' });
});
it('a subdirectory resolves to the same id and root', () => {
  const r = makeRepo('git@github.com:acme/app.git');
  const sub = path.join(r, 'packages', 'web'); fs.mkdirSync(sub, { recursive: true });
  const a = resolveRepoIdentity(r, {}), b = resolveRepoIdentity(sub, {});
  expect(b.repositoryId).toBe(a.repositoryId);
  expect(fs.realpathSync(b.rootPath)).toBe(fs.realpathSync(a.rootPath));
});
it('a worktree of a repo with no remote shares the id', () => {
  const r = makeRepo(); const wt = path.join(os.tmpdir(), `wt-${Date.now()}`);
  execFileSync('git', ['worktree', 'add', wt, '-b', 'feature'], { cwd: r });
  expect(resolveRepoIdentity(wt, {}).repositoryId).toBe(resolveRepoIdentity(r, {}).repositoryId);
  expect(resolveRepoIdentity(wt, {}).source).toBe('git-local');
});
it('two unrelated repos get different ids', () => {
  expect(resolveRepoIdentity(makeRepo(), {}).repositoryId).not.toBe(resolveRepoIdentity(makeRepo(), {}).repositoryId);
});
it('a committed .context-workspace.json wins over the remote', () => {
  const r = makeRepo('git@github.com:fork/app.git');
  fs.writeFileSync(path.join(r, '.context-workspace.json'), JSON.stringify({ repositoryId: 'team-app' }));
  expect(resolveRepoIdentity(r, {})).toMatchObject({ repositoryId: 'team-app', source: 'file' });
});
it('env wins over everything', () => {
  const r = makeRepo('git@github.com:acme/app.git');
  expect(resolveRepoIdentity(r, { CONTEXT_REPOSITORY_ID: 'forced' }).source).toBe('env');
});
it('a non-git directory falls back to dir:', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-'));
  expect(resolveRepoIdentity(d, {}).repositoryId).toMatch(/^dir:[0-9a-f]{16}$/);
});
it('storage dir is under the context home and filesystem-safe', () => {
  expect(repoStorageDir('/h', 'git:github.com/acme/app')).toMatch(/^[\\/]h[\\/]repos[\\/][0-9a-f]{16}$/);
});
```

- [ ] **Step 2: Run** `pnpm --filter @context-workspace/runtime test` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the five exports.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(runtime): repository identity and per-repo storage dir"`

### Task 4: Agent identity

**Files:**
- Create: `packages/runtime/src/agent-identity.ts`
- Modify: `packages/runtime/src/index.ts`
- Test: `packages/runtime/tests/agent-identity.test.ts`

**Interfaces:**
- Produces:

```ts
export interface AgentIdentity {
  agentKind: string;   // slug: 'claude-code', 'cursor', 'unknown-agent'
  agentId: string;     // `${agentKind}:${userId}@${deviceId}`
  sessionId: string;   // one per server process
  userId: string;
  deviceId: string;
  label: string;       // `${agentKind} (${userId}) #${sessionId.slice(0, 4)}`
  branch?: string;
}
export function resolveAgentIdentity(input: {
  clientName?: string; env: NodeJS.ProcessEnv; sessionId: string; branch?: string;
}): AgentIdentity;
```

`agentKind` = slug of `env.CONTEXT_AGENT_KIND ?? clientName ?? 'unknown-agent'` (lower-case, runs of anything outside `[a-z0-9]` become one `-`, trimmed). `userId` = `env.CONTEXT_USER ?? os.userInfo().username`. `deviceId` = `env.CONTEXT_DEVICE ?? os.hostname()`.

- [ ] **Step 1: Write the failing test**

```ts
it('builds identity from client name and env', () => {
  const id = resolveAgentIdentity({ clientName: 'Claude Code', env: { CONTEXT_USER: 'anshul', CONTEXT_DEVICE: 'lap1' }, sessionId: 'abcd1234-0000', branch: 'main' });
  expect(id).toEqual({ agentKind: 'claude-code', agentId: 'claude-code:anshul@lap1', sessionId: 'abcd1234-0000',
    userId: 'anshul', deviceId: 'lap1', label: 'claude-code (anshul) #abcd', branch: 'main' });
});
it('falls back to unknown-agent and OS values', () => {
  const id = resolveAgentIdentity({ env: {}, sessionId: 's1' });
  expect(id.agentKind).toBe('unknown-agent');
  expect(id.userId.length).toBeGreaterThan(0);
});
it('env CONTEXT_AGENT_KIND overrides the client name', () => {
  expect(resolveAgentIdentity({ clientName: 'x', env: { CONTEXT_AGENT_KIND: 'Cursor' }, sessionId: 's' }).agentKind).toBe('cursor');
});
```

- [ ] **Step 2: Run** — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(runtime): agent identity"`

### Task 5: Leases in SQLite

**Files:**
- Modify: `packages/database/src/migrations.ts` (append migrations 10 and 11), `packages/database/src/events-store.ts`, `packages/database/src/index.ts`
- Create: `packages/database/src/leases-store.ts`
- Modify: `packages/runtime/src/runtime.ts` (add `readonly leases: LeasesStore`), `packages/runtime/src/sync-client.ts`
- Test: `packages/database/tests/leases-store.test.ts`, `packages/database/tests/database.test.ts`

**Interfaces:**
- Produces:

```ts
export interface LocalLease {
  id: string; repositoryId: string; resource: string; resourceKey: string;
  sessionId: string; agentId: string; holderLabel: string;
  reason?: string; branch?: string;
  grantedAt: number; expiresAt: number; ttlMs: number; status: 'active' | 'released' | 'expired';
}
export interface LeaseRequest {
  repositoryId: string; resource: string; sessionId: string; agentId: string; holderLabel: string;
  reason?: string; branch?: string; ttlMs: number; now: number;
}
export type LeaseAttempt =
  | { granted: true; lease: LocalLease; renewed: boolean }
  | { granted: false; blockers: LocalLease[] };
export class LeasesStore {
  constructor(db: Database.Database);
  /** One IMMEDIATE transaction: expire stale, load other sessions' active leases, ask findBlockers, then insert or renew. */
  acquire(req: LeaseRequest, findBlockers: (othersActive: LocalLease[]) => LocalLease[]): LeaseAttempt;
  /** Extends each active lease of the session to now + that lease's own ttlMs. Returns how many. */
  touchSession(repositoryId: string, sessionId: string, now: number): number;
  release(repositoryId: string, sessionId: string, now: number, resource?: string): LocalLease[];
  listActive(repositoryId: string, now: number): LocalLease[];
}
export const LEASE_DEFAULT_TTL_MS = 900_000;   // 15 min (D9)
export const LEASE_MAX_TTL_MS = 3_600_000;     // 60 min
export const LEASE_MIN_TTL_MS = 10_000;
```

Migration 10, table `leases`: `id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, resource TEXT NOT NULL, resource_key TEXT NOT NULL, session_id TEXT NOT NULL, agent_id TEXT NOT NULL, holder_label TEXT NOT NULL, reason TEXT, branch TEXT, granted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', ended_at INTEGER`; index `(repository_id, status, expires_at)`; unique index `(repository_id, resource_key, session_id) WHERE status = 'active'`.
Migration 11, table `events`: add `workspace_id TEXT NOT NULL DEFAULT 'local'`, `user_id TEXT NOT NULL DEFAULT 'unknown'`, `device_id TEXT NOT NULL DEFAULT 'unknown'`, `agent_id TEXT`. `EventsStore` writes and reads them; `StoredEvent` gains `workspaceId`, `userId`, `deviceId`, `agentId?`; `storedEventToContextEvent` (`sync-client.ts:7`) uses them and the three hard-coded `*_default` strings are deleted (LE-64).
`acquire` uses `db.transaction(fn).immediate()`. A request by a session that already holds the same `resourceKey` renews it (`renewed: true`). `ttlMs` is clamped to `[LEASE_MIN_TTL_MS, LEASE_MAX_TTL_MS]`. `resourceKey` comes from `resourceKey()` in Task 2; callers pass an already-normalised `resource`.

- [ ] **Step 1: Write the failing tests** (`leases-store.test.ts`; `tmpFile()` returns a fresh temp database path, `open()` returns `new LocalDb({ dbPath: tmpFile() })`, `req(over)` builds a `LeaseRequest` with defaults `repositoryId:'r1', resource:'src/a.ts', sessionId:'s1', agentId:'a1', holderLabel:'A', ttlMs:60_000, now:1_000`)

```ts
const sameKey = (r: LeaseRequest) => (others: LocalLease[]) => others.filter((l) => l.resourceKey === resourceKey(r.resource));

it('grants, then blocks another session on the same key', () => {
  const s = new LeasesStore(open().db);
  expect(s.acquire(req(), sameKey(req())).granted).toBe(true);
  const b = req({ sessionId: 's2', holderLabel: 'B' });
  const out = s.acquire(b, sameKey(b));
  expect(out.granted).toBe(false);
  if (!out.granted) expect(out.blockers.map((l) => l.sessionId)).toEqual(['s1']);
});
it('the same session re-acquiring renews instead of duplicating', () => {
  const s = new LeasesStore(open().db);
  s.acquire(req(), sameKey(req()));
  const again = s.acquire(req({ now: 5_000 }), sameKey(req()));
  expect(again).toMatchObject({ granted: true, renewed: true });
  expect(s.listActive('r1', 5_000)).toHaveLength(1);
  expect(s.listActive('r1', 5_000)[0]!.expiresAt).toBe(65_000);
});
it('expired lease is not a blocker', () => {
  const s = new LeasesStore(open().db);
  s.acquire(req(), sameKey(req()));                       // expires at 61_000
  const b = req({ sessionId: 's2', now: 61_001 });
  expect(s.acquire(b, sameKey(b)).granted).toBe(true);
});
it('clamps ttl to the allowed range', () => {
  const s = new LeasesStore(open().db);
  const out = s.acquire(req({ ttlMs: 1 }), () => []);
  if (out.granted) expect(out.lease.expiresAt).toBe(1_000 + LEASE_MIN_TTL_MS);
  const big = s.acquire(req({ resource: 'b.ts', ttlMs: 9e9 }), () => []);
  if (big.granted) expect(big.lease.expiresAt).toBe(1_000 + LEASE_MAX_TTL_MS);
});
it('release only touches the caller\'s leases', () => {
  const s = new LeasesStore(open().db);
  s.acquire(req(), () => []);
  expect(s.release('r1', 's2', 2_000)).toHaveLength(0);
  expect(s.release('r1', 's1', 2_000)).toHaveLength(1);
  expect(s.listActive('r1', 2_000)).toHaveLength(0);
});
it('touchSession extends every active lease of that session by its own ttl', () => {
  const s = new LeasesStore(open().db);
  s.acquire(req(), () => []); s.acquire(req({ resource: 'b.ts', ttlMs: 20_000 }), () => []);
  expect(s.touchSession('r1', 's1', 30_000)).toBe(2);
  expect(s.listActive('r1', 30_000).map((l) => l.expiresAt).sort()).toEqual([50_000, 90_000]);
});
it('leases are scoped to their repository', () => {
  const s = new LeasesStore(open().db);
  s.acquire(req(), () => []);
  expect(s.listActive('r2', 1_000)).toHaveLength(0);
});
it('two connections race: exactly one wins', () => {
  const file = tmpFile();
  const a = new LeasesStore(new LocalDb({ dbPath: file }).db), b = new LeasesStore(new LocalDb({ dbPath: file }).db);
  let wins = 0;
  for (let i = 0; i < 50; i++) {
    const r = `f${i}.ts`;
    const ra = req({ resource: r, sessionId: 'sa' }), rb = req({ resource: r, sessionId: 'sb' });
    if (a.acquire(ra, sameKey(ra)).granted) wins++;
    if (b.acquire(rb, sameKey(rb)).granted) wins++;
  }
  expect(wins).toBe(50);
});
```

In `database.test.ts` add: `getSchemaVersion` is `11`; an event inserted with `userId:'u', deviceId:'d', agentId:'a', workspaceId:'w'` reads back with the same four values.

- [ ] **Step 2: Run** `pnpm --filter @context-workspace/database test` — Expected: FAIL, `LeasesStore` not exported.
- [ ] **Step 3: Implement** migrations 10 and 11, `LeasesStore`, the `EventsStore` columns, the `runtime.leases` field and the `sync-client.ts` change.
- [ ] **Step 4: Run** `pnpm build && pnpm --filter @context-workspace/database test && pnpm --filter @context-workspace/runtime test` — Expected: PASS (existing runtime sync tests updated to assert real identity fields instead of `user_default`).
- [ ] **Step 5: Commit** `git commit -am "feat(database): durable cross-process leases; identity columns on events"`

### Task 6: Conflict engine

**Files:**
- Create: `packages/runtime/src/conflict-engine.ts`
- Modify: `packages/runtime/src/index.ts`, `packages/database/src/context-objects-store.ts` (add `updatedAfter?: number` to `ContextObjectFilter`; fix capsule visibility)
- Test: `packages/runtime/tests/conflict-engine.test.ts`, `packages/database/tests/database.test.ts`

**Interfaces:**
- Consumes: `LeasesStore`, `LocalLease` (Task 5); `relateResources`, `ResourceRelation` (Task 2).
- Produces:

```ts
export type ConflictSeverity = 'low' | 'medium' | 'high' | 'critical';
export type ConflictAction = 'allow' | 'warn' | 'confirm' | 'block';
export const SEVERITY_ACTION: Record<ConflictSeverity, ConflictAction> =
  { low: 'allow', medium: 'warn', high: 'confirm', critical: 'block' };   // Architecture §12
export interface Claim {
  kind: 'lease' | 'intent'; id: string; resource: string;
  sessionId: string; holderLabel: string; branch?: string;
  since: number; expiresAt?: number; description?: string;
}
export interface DetectedConflict {
  severity: ConflictSeverity; action: ConflictAction;
  myResource: string; claim: Claim; relation: ResourceRelation; message: string;
}
export function classify(kind: Claim['kind'], relation: ResourceRelation): ConflictSeverity | null;
export class ConflictEngine {
  constructor(leases: LeasesStore, objects: ContextObjectsStore);
  claims(repositoryId: string, now: number): Claim[];
  evaluate(repositoryId: string, mySessionId: string, resources: string[], now: number): DetectedConflict[];
  between(repositoryId: string, now: number): { a: Claim; b: Claim; severity: ConflictSeverity; relation: ResourceRelation }[];
}
```

The rule table (D10), which is the whole of `classify`:

| Their claim | `same` | `ancestor` or `descendant` | `sibling-symbol` | `none` |
|---|---|---|---|---|
| lease | critical | high | low | null |
| intent | medium | low | null | null |

A live intent is a context object with `type === 'INTENT'`, `status === 'active'`, `validUntil > now`; its session is `provenance.sessionId`, its label is `provenance.description`, its resources are `content.resources`. Claims from `mySessionId` are never conflicts. `evaluate` returns results sorted critical first. `message` format, asserted by tests: `` `${claim.holderLabel} holds a lease on ${claim.resource}` `` for leases and `` `${claim.holderLabel} intends to change ${claim.resource}: ${claim.description}` `` for intents, with `` ` (branch ${claim.branch})` `` appended when the claim has a branch.

Capsule visibility fix in `ContextObjectsStore.list` (LE-09): when `filter.capsuleId` is set the condition becomes `(capsule_id = ? OR capsule_id IS NULL OR visibility IN ('repository','workspace'))`. When `filter.updatedAfter` is set add `updated_at > ?`.

- [ ] **Step 1: Write the failing tests**

```ts
it.each([
  ['lease', 'same', 'critical'], ['lease', 'ancestor', 'high'], ['lease', 'descendant', 'high'],
  ['lease', 'sibling-symbol', 'low'], ['lease', 'none', null],
  ['intent', 'same', 'medium'], ['intent', 'ancestor', 'low'], ['intent', 'descendant', 'low'],
  ['intent', 'sibling-symbol', null], ['intent', 'none', null],
] as const)('classify(%s, %s) -> %s', (kind, rel, sev) => {
  expect(classify(kind, rel)).toBe(sev);
});
it('maps severity to the spec actions', () => {
  expect(SEVERITY_ACTION).toEqual({ low: 'allow', medium: 'warn', high: 'confirm', critical: 'block' });
});
```

With a temp runtime, helper `lease(session, resource)` calling `runtime.leases.acquire(..., () => [])` and helper `intent(session, label, resources, validUntil)` calling `runtime.objects.create` with `provenance: { sourceEventIds: ['e'], sessionId: session, description: label }`:

```ts
it('another session\'s lease on the same file is critical/block', () => {
  lease('sA', 'src/payment/retry.ts');
  const [c] = engine.evaluate('r1', 'sB', ['src\\payment\\retry.ts'].map((r) => normalizeResource(r)), NOW);
  expect(c).toMatchObject({ severity: 'critical', action: 'block', relation: 'same' });
  expect(c!.message).toContain('holds a lease on src/payment/retry.ts');
});
it('a directory lease is high/confirm for a file inside it', () => {
  lease('sA', 'src/payment');
  expect(engine.evaluate('r1', 'sB', ['src/payment/retry.ts'], NOW)[0]).toMatchObject({ severity: 'high', action: 'confirm', relation: 'ancestor' });
});
it('a live intent on the same file is medium/warn', () => {
  intent('sA', 'cursor (bob) #aaaa', ['src/payment/retry.ts'], NOW + 1000);
  expect(engine.evaluate('r1', 'sB', ['src/payment/retry.ts'], NOW)[0]).toMatchObject({ severity: 'medium', action: 'warn' });
});
it('an intent past validUntil is ignored', () => {
  intent('sA', 'x', ['src/payment/retry.ts'], NOW - 1);
  expect(engine.evaluate('r1', 'sB', ['src/payment/retry.ts'], NOW)).toEqual([]);
});
it('my own claims never conflict with me', () => {
  lease('sA', 'a.ts'); intent('sA', 'x', ['a.ts'], NOW + 1000);
  expect(engine.evaluate('r1', 'sA', ['a.ts'], NOW)).toEqual([]);
});
it('results are sorted critical first', () => {
  intent('sA', 'x', ['a.ts'], NOW + 1000); lease('sC', 'a.ts');
  expect(engine.evaluate('r1', 'sB', ['a.ts'], NOW).map((c) => c.severity)).toEqual(['critical', 'medium']);
});
it('between() pairs claims of different sessions only', () => {
  lease('sA', 'a.ts'); lease('sB', 'a.ts#foo'); lease('sA', 'b.ts');
  expect(engine.between('r1', NOW)).toHaveLength(1);
});
```

In `database.test.ts`:

```ts
it('repository-visible objects are listed for another capsule; capsule-visible are not', () => {
  make({ capsuleId: 'capA', visibility: 'repository', id: 'shared' });
  make({ capsuleId: 'capA', visibility: 'capsule', id: 'private' });
  const ids = store.list({ repositoryId: 'r1', capsuleId: 'capB' }).map((o) => o.id);
  expect(ids).toContain('shared'); expect(ids).not.toContain('private');
});
```

- [ ] **Step 2: Run** — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** `pnpm build && pnpm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(runtime): deterministic conflict engine; fix capsule visibility"`

### Task 7: Projector and ContextWriter (events first)

**Files:**
- Create: `packages/events/src/projector.ts`, `packages/runtime/src/context-writer.ts`
- Modify: `packages/events/src/index.ts`, `packages/runtime/src/index.ts`, `packages/protocol/src/context-event.ts`, `packages/protocol/src/context-object.ts`, `packages/protocol/src/event-types.ts`, `packages/protocol/CHANGELOG.md`
- Test: `packages/events/tests/projector.test.ts`, `packages/runtime/tests/context-writer.test.ts`

**Interfaces:**
- Consumes: `derivedId` (Task 1); `AgentIdentity` (Task 4); `RepoIdentity` (Task 3); `EventLoop.processEvent` returning `EventLoopResult { eventId; stored; enqueued; action: 'allow'|'block'|'redact'|'duplicate'; reason? }` (`packages/runtime/src/event-loop.ts:11`).
- Protocol additions (all optional, additive; log each in the changelog):
  - `DecisionDeclaredPayload.supersedesId?: string`
  - `ContextObjectProvenance.agentId?: string`, `.userId?: string`, `.deviceId?: string`
  - `DecisionContent.requiresConfirmation` is already required; the projector sets it from the payload, default `false`
  - new event type `CONTEXT_RESOLVED: 'context.resolved'`, durability `durable`, payload `{ kind: 'context.resolved'; objectId: string; resolution?: string }`
- Produces:

```ts
// packages/events/src/projector.ts
export type ObjectDraft = Omit<ContextObject, 'createdAt' | 'updatedAt' | 'version'>;   // id included
export interface RelationDraft { repositoryId: string; fromId: string; relationType: RelationType; toId: string }
export interface StatusUpdate { id: string; status: ContextObjectStatus; validUntil?: number }
export interface Projection { objects: ObjectDraft[]; relations: RelationDraft[]; updates: StatusUpdate[] }
export const INTENT_TTL_MS = 7_200_000;   // 2 h; lives here because packages/events cannot import from packages/runtime
export function projectEvent(event: ContextEvent, author: { label: string }): Projection;

// packages/runtime/src/context-writer.ts
export type WriteResult =
  | { ok: true; event: ContextEvent; objects: ContextObject[]; redacted: boolean }
  | { ok: false; reason: 'blocked'; detail: string };
export class ContextWriter {
  constructor(runtime: ContextRuntime, repo: RepoIdentity, identity: AgentIdentity, capsuleId: string);
  write(type: EventType, payload: EventPayload): WriteResult;
}
```

Projection rules. Every object: `id = derivedId(`${event.eventId}:${index}`)`, `repositoryId`, `capsuleId` and `validFrom = event.timestamp` from the event, `visibility: 'repository'`, `authority: 'agent_explicit'` when `event.source === 'mcp'` else `'deterministic_rule'`, `provenance = { sourceEventIds: [event.eventId], sessionId, capsuleId, agentId, userId, deviceId, description: author.label }`.

| Event type | Object | Details |
|---|---|---|
| `intent.declared` | `INTENT`, scope `capsule`, status `active` | content `{ kind:'intent', description, resources }`; `validUntil = timestamp + INTENT_TTL_MS`; `resource` set only when there is exactly one |
| `decision.declared` | `DECISION`, scope `repository` | status `candidate` if `requiresConfirmation` else `active`; with `supersedesId`: one relation `supersedes` (new to old) and one update `{ id: supersedesId, status:'superseded', validUntil: timestamp }` |
| `question.declared` | `QUESTION`, scope `capsule` | `blocking` defaults `false` |
| `assumption.declared` | `ASSUMPTION`, scope `capsule` | |
| `placeholder.declared` | `PLACEHOLDER`, scope `resource` | `placeholderStatus`: `active` for `agent_declaration`, else `candidate`; `resource` from payload |
| `handoff.created` | `HANDOFF`, scope `repository` | |
| `task.started` / `task.completed` | `TASK`, scope `capsule` | content status `active` / `completed` |
| `context.resolved` | none | one update `{ id: objectId, status: 'resolved', validUntil: timestamp }` |
| anything else | none | empty projection |

`ContextWriter.write`: build the event (`eventId` from `generateId()`, `protocolVersion: PROTOCOL_VERSION`, `workspaceId: process.env.CONTEXT_WORKSPACE_ID ?? 'local'`, identity fields, `source: 'mcp'`, `visibility: 'repository'`, `clientSequence` from an in-memory counter starting at 1, `timestamp: nowMs()`); inside one `runtime.db.transaction`: `eventLoop.processEvent`; if `action === 'block'` return `{ ok:false, reason:'blocked', detail: reason }` and store nothing; otherwise reload the stored event (so a redacted payload is what gets projected), run `projectEvent`, create objects with their draft ids, create relations, apply updates; return the created objects.

- [ ] **Step 1: Write the failing projector tests**

```ts
const base = { eventId: 'e1', protocolVersion: 1, workspaceId: 'local', repositoryId: 'r1', capsuleId: 'c1', sessionId: 's1',
  userId: 'u', deviceId: 'd', agentId: 'claude-code:u@d', clientSequence: 1, timestamp: 1000, visibility: 'repository', source: 'mcp' } as const;
const who = { label: 'claude-code (u) #s1' };

it('intent -> INTENT with resources and a 2h validity', () => {
  const p = projectEvent({ ...base, type: 'intent.declared', payload: { kind: 'intent.declared', description: 'queue retry', resources: ['src/a.ts', 'src/b.ts'] } }, who);
  expect(p.objects).toHaveLength(1);
  expect(p.objects[0]).toMatchObject({ id: derivedId('e1:0'), type: 'INTENT', status: 'active', validUntil: 1000 + 7_200_000,
    content: { kind: 'intent', description: 'queue retry', resources: ['src/a.ts', 'src/b.ts'] },
    provenance: { sourceEventIds: ['e1'], sessionId: 's1', agentId: 'claude-code:u@d', userId: 'u', description: 'claude-code (u) #s1' } });
  expect(p.objects[0]!.resource).toBeUndefined();
});
it('decision with supersedesId -> relation and status update', () => {
  const p = projectEvent({ ...base, type: 'decision.declared', payload: { kind: 'decision.declared', description: 'use queue', supersedesId: 'old' } }, who);
  expect(p.relations).toEqual([{ repositoryId: 'r1', fromId: derivedId('e1:0'), relationType: 'supersedes', toId: 'old' }]);
  expect(p.updates).toEqual([{ id: 'old', status: 'superseded', validUntil: 1000 }]);
  expect(p.objects[0]).toMatchObject({ type: 'DECISION', status: 'active', content: { requiresConfirmation: false } });
});
it('decision requiring confirmation starts as candidate', () => {
  const p = projectEvent({ ...base, type: 'decision.declared', payload: { kind: 'decision.declared', description: 'x', requiresConfirmation: true } }, who);
  expect(p.objects[0]!.status).toBe('candidate');
});
it('context.resolved -> only a status update', () => {
  const p = projectEvent({ ...base, type: 'context.resolved', payload: { kind: 'context.resolved', objectId: 'o9' } }, who);
  expect(p).toEqual({ objects: [], relations: [], updates: [{ id: 'o9', status: 'resolved', validUntil: 1000 }] });
});
it('unmapped event types project to nothing', () => {
  expect(projectEvent({ ...base, type: 'file.read', payload: { kind: 'file', path: 'a', operation: 'read' } }, who))
    .toEqual({ objects: [], relations: [], updates: [] });
});
it('is deterministic: same event, same ids', () => {
  const ev = { ...base, type: 'question.declared', payload: { kind: 'question.declared', question: 'q?' } } as const;
  expect(projectEvent(ev, who)).toEqual(projectEvent(ev, who));
});
```

One `it` per remaining row of the table (assumption, placeholder active vs candidate, handoff, task started and completed) asserting `type`, `scope`, `status` and `content.kind`.

- [ ] **Step 2: Run** `pnpm --filter @context-workspace/events test` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the protocol additions and `projectEvent`.
- [ ] **Step 4: Run** `pnpm build && pnpm --filter @context-workspace/events test` — Expected: PASS.

- [ ] **Step 5: Write the failing writer tests** (temp runtime; `writer = new ContextWriter(runtime, repo, identity, capsule.id)`)

```ts
it('stores one event and one object, linked', () => {
  const r = writer.write('decision.declared', { kind: 'decision.declared', description: 'use queue retry' });
  expect(r.ok).toBe(true); if (!r.ok) return;
  expect(runtime.events.getById(r.event.eventId)).toMatchObject({ userId: identity.userId, agentId: identity.agentId });
  expect(r.objects[0]!.provenance.sourceEventIds).toEqual([r.event.eventId]);
  expect(runtime.outbox.getPendingEntries(10).map((e) => e.eventId)).toContain(r.event.eventId);
});
it('redacts an AWS key before anything is stored', () => {
  const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const r = writer.write('decision.declared', { kind: 'decision.declared', description: `use ${key} for uploads` });
  expect(r).toMatchObject({ ok: true, redacted: true }); if (!r.ok) return;
  expect(JSON.stringify(r.objects)).not.toContain(key);
  expect(JSON.stringify(runtime.events.getById(r.event.eventId))).not.toContain(key);
  expect(runtime.objects.searchFts(repo.repositoryId, 'uploads', 5).map((o) => JSON.stringify(o)).join()).not.toContain(key);
});
it('blocks a private key and stores nothing', () => {
  const before = runtime.events.countByRepository(repo.repositoryId);
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow' + 'IBAAKCAQEA\n-----END RSA PRIVATE KEY-----';
  const r = writer.write('decision.declared', { kind: 'decision.declared', description: pem });
  expect(r.ok).toBe(false);
  expect(runtime.events.countByRepository(repo.repositoryId)).toBe(before);
  expect(runtime.objects.list({ repositoryId: repo.repositoryId })).toHaveLength(0);
});
it('superseding marks the old decision superseded', () => {
  const a = writer.write('decision.declared', { kind: 'decision.declared', description: 'A' }); if (!a.ok) throw 0;
  writer.write('decision.declared', { kind: 'decision.declared', description: 'B', supersedesId: a.objects[0]!.id });
  expect(runtime.objects.getById(a.objects[0]!.id)!.status).toBe('superseded');
});
it('clientSequence increases by one per write', () => {
  const a = writer.write('question.declared', { kind: 'question.declared', question: 'a?' });
  const b = writer.write('question.declared', { kind: 'question.declared', question: 'b?' });
  if (a.ok && b.ok) expect(b.event.clientSequence).toBe(a.event.clientSequence + 1);
});
```

If the default filter config redacts where the block test expects a block (or the reverse), keep the test's intent (clear text never stored) and assert whichever action `DEFAULT_FILTER_CONFIG` defines for that pattern; read `packages/security/src/filter-config.ts` first.

- [ ] **Step 6: Run** `pnpm --filter @context-workspace/runtime test` — Expected: FAIL. **Step 7: Implement** `ContextWriter`. **Step 8: Run** `pnpm build && pnpm test` — Expected: PASS.
- [ ] **Step 9: Commit** `git commit -am "feat: event-first writes with deterministic projection and secret filtering"`

### Task 8: Compiler honours the budget and shows who and where

**Files:**
- Modify: `packages/context-compiler/src/compiler.ts`, `packages/runtime/src/runtime-context.ts`, `packages/steno/src/grammar.ts`, `packages/steno/src/serializer.ts`, `packages/steno/src/parser.ts`, `packages/retrieval/src/retrieval-engine.ts`
- Test: `packages/context-compiler/tests/compiler.test.ts`, `packages/steno/tests/steno.test.ts`, `packages/retrieval/tests/retrieval.test.ts`

**Interfaces:**
- Produces:
  - `StenoIntentBlock.by?: string`, `StenoHandoffBlock.by?: string`; serialised as an indented `by: <label>` line; round-trips through the parser.
  - `CompiledContext.overBudget: boolean` — true only when required objects plus critical and high conflicts alone exceed `maxTokens`.
  - `RuntimeContextOptions.conflicts?: ActiveConflict[]` and `RuntimeContextOptions.required?: ContextObject[]`, passed through to `CompilerInput`.
- Behaviour:
  - Per-block cost is `estimator.estimate(serializeStenoDocument({ version: 1, dictVersion, blocks: [block] }, []))` minus the cost of an empty document, replacing `_blockToString`.
  - After serialising the whole document, while `estimateTokens(serialized) > maxTokens` and an optional block remains: remove the lowest-scored optional block, increment `omittedCount`, re-serialise.
  - When `omittedCount > 0`, the final text block `omitted: <N> lower-priority items (use context_search)` is included and counted inside the budget.
  - Intent blocks carry `resources` from `content.resources` and `by` from `provenance.description`.
  - Retrieval: objects found by the exact-resource stage that the scope stage missed are added to the candidate set with stage `exact` (LE-19). The exact-resource stage applies the same `statuses` filter as the scope stage, so resolved objects stay out. `query.resources` and stored `resource` values are compared through `resourceKey`.

- [ ] **Step 1: Write the failing tests**

```ts
it('never exceeds maxTokens when candidates are large (regression: 200 -> 251)', () => {
  const rationale = 'x'.repeat(40) + ' because ' + 'reason '.repeat(60);
  const candidates = Array.from({ length: 12 }, (_, i) => scored(decision(`Decision ${i} about module ${i}`, rationale), 12 - i));
  const out = new ContextCompiler().compile({ required: [], candidates, maxTokens: 200, scope: 's' });
  expect(estimateTokens(out.serialized)).toBeLessThanOrEqual(200);
  expect(out.estimatedTokens).toBe(estimateTokens(out.serialized));
  expect(out.omittedCount).toBeGreaterThan(0);
  expect(out.serialized).toContain(`omitted: ${out.omittedCount} lower-priority items`);
  expect(out.overBudget).toBe(false);
});
it('keeps the highest-scored candidate and drops the lowest first', () => {
  const out = new ContextCompiler().compile({ required: [], candidates: [scored(decision('KEEP me', 'r'), 9), scored(decision('DROP me', 'r'.repeat(900)), 1)], maxTokens: 60, scope: 's' });
  expect(out.serialized).toContain('KEEP me'); expect(out.serialized).not.toContain('DROP me');
});
it('required context is kept and overBudget is reported when it alone is too big', () => {
  const out = new ContextCompiler().compile({ required: [decision('MUST', 'r'.repeat(2000))], candidates: [], maxTokens: 50, scope: 's' });
  expect(out.serialized).toContain('MUST'); expect(out.overBudget).toBe(true);
});
it('intent block shows resources and author', () => {
  const out = new ContextCompiler().compile({ required: [intent('queue retry', ['src/a.ts'], 'cursor (bob) #aaaa')], candidates: [], maxTokens: 500, scope: 's' });
  expect(out.serialized).toContain('src/a.ts'); expect(out.serialized).toContain('by: cursor (bob) #aaaa');
});
```

Steno: `serialize -> parse` of an intent block with `by` and `resources` returns an equal block. Retrieval, two tests: (1) with `candidateLimit: 1` and two active objects where the older one has `resource: 'src/a.ts'`, a query with `resources: ['SRC\\a.ts']` (normalised by the caller) returns the older one with stage `exact`; (2) an object with `resource: 'src/a.ts'` and `status: 'resolved'` is not returned for the same query.

- [ ] **Step 2: Run** — Expected: FAIL (first test reports about 251 > 200). **Step 3: Implement.** **Step 4: Run** `pnpm build && pnpm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "fix(compiler): enforce token budget on real output; show intent resources and author"`

### Task 9: Tool definitions and argument validation

**Files:**
- Create: `apps/mcp/src/tool-definitions.ts`, `apps/mcp/src/arg-validation.ts`
- Rename: `apps/mcp/src/mcp-server.ts` to `apps/mcp/src/legacy-cloud-mcp-server.ts` (content unchanged)
- Modify: `apps/mcp/src/http.ts`, `apps/mcp/src/index.ts`, `apps/mcp/tests/mcp-server.test.ts`, `apps/mcp/tests/http.test.ts` (import path only)
- Test: `apps/mcp/tests/arg-validation.test.ts`, `apps/mcp/tests/tool-definitions.test.ts`

**Interfaces:**
- Produces:

```ts
// tool-definitions.ts
export interface ToolDef { name: string; description: string; inputSchema: JsonObjectSchema }
export const LOCAL_TOOLS: ToolDef[];
export function canonicalToolName(name: string): string | undefined;   // 'context.search' and 'context_search' -> 'context_search'
export const LOCAL_SERVER_INSTRUCTIONS: string;
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[];           // ['2025-06-18', '2025-03-26', '2024-11-05'], newest first
export function negotiateProtocolVersion(requested: unknown): string;  // requested if supported, else SUPPORTED_PROTOCOL_VERSIONS[0]

// arg-validation.ts
export type ArgCheck = { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] };
export function validateArgs(schema: JsonObjectSchema, args: unknown): ArgCheck;
```

`validateArgs` supports exactly: `required`; property `type` of `string` | `number` | `boolean` | `array` (with `items.type: 'string'`); `enum`; `minLength`, `maxLength` on strings; `minimum`, `maximum` on numbers; `maxItems` on arrays. Unknown properties are dropped from `value` and are not errors (old clients still send `holderId`, `capsuleId`). Strings are trimmed; a string that is empty after trimming fails `required`.

The eleven tools, their arguments and limits (D4, D7):

| Tool | Arguments (required in bold) |
|---|---|
| `context_search` | **`query`** string 1..500; `types` string[] max 14; `limit` number 1..50 |
| `context_get` | **`id`** string 1..100 |
| `context_current` | `task` string ..500; `resource` string ..500; `tokenBudget` number 200..16000 |
| `context_handoff` | **`action`** enum `get` `create`; `summary` string ..2000; `completed`, `remaining`, `blockers`, `known_issues` string[] max 50; `next_step` string ..1000 |
| `context_report_decision` | **`decision`** string 1..2000; `rationale` string ..4000; `resources` string[] max 50; `supersedesId` string; `requiresConfirmation` boolean |
| `context_report_intent` | **`intent`** string 1..2000; `targetResources` string[] max 50 |
| `context_report_placeholder` | **`resource`** string 1..500; **`description`** string 1..2000; `intendedReplacement` string ..2000 |
| `context_report_question` | **`question`** string 1..2000; `context` string ..4000; `blocking` boolean |
| `context_conflicts` | `resource` string ..500 |
| `context_lease` | **`action`** enum `acquire` `release` `check` `renew`; `resource` string ..500; `reason` string ..500; `ttlMs` number 10000..3600000; `confirmed` boolean |
| `context_resolve` | **`id`** string 1..100; `resolution` string ..2000 |

Check `SUPPORTED_PROTOCOL_VERSIONS` against the current MCP specification when implementing and add any newer released version the server's feature set (tools, resources) satisfies.

- [ ] **Step 1: Move the legacy server and prove nothing changed**

Rename the file, fix the three import paths. Run: `pnpm build && pnpm --filter @context-workspace/mcp test` — Expected: PASS, same counts as before (32).

- [ ] **Step 2: Write the failing tests**

```ts
const schema = LOCAL_TOOLS.find((t) => t.name === 'context_report_decision')!.inputSchema;
it('accepts a valid call and drops unknown keys', () => {
  expect(validateArgs(schema, { decision: ' use queue ', holderId: 'x' })).toEqual({ ok: true, value: { decision: 'use queue' } });
});
it.each([
  [{}, 'decision is required'],
  [{ decision: '   ' }, 'decision is required'],
  [{ decision: 42 }, 'decision must be a string'],
  [{ decision: 'a'.repeat(2001) }, 'decision must be at most 2000 characters'],
  [{ decision: 'ok', resources: 'src/a.ts' }, 'resources must be an array of strings'],
])('rejects %j', (args, message) => {
  const r = validateArgs(schema, args);
  expect(r.ok).toBe(false); if (!r.ok) expect(r.errors).toContain(message);
});
it('rejects an unknown enum value (regression: lease action "steal" acted as check)', () => {
  const lease = LOCAL_TOOLS.find((t) => t.name === 'context_lease')!.inputSchema;
  const r = validateArgs(lease, { action: 'steal' });
  expect(r.ok).toBe(false); if (!r.ok) expect(r.errors[0]).toBe('action must be one of: acquire, release, check, renew');
});
it('non-object arguments are rejected', () => {
  expect(validateArgs(schema, 'nope')).toEqual({ ok: false, errors: ['arguments must be an object'] });
});

it('every tool name is safe for strict clients', () => {
  for (const t of LOCAL_TOOLS) expect(t.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  expect(LOCAL_TOOLS).toHaveLength(11);
});
it('dotted names resolve to the canonical name', () => {
  expect(canonicalToolName('context.report_decision')).toBe('context_report_decision');
  expect(canonicalToolName('context_report_decision')).toBe('context_report_decision');
  expect(canonicalToolName('nope')).toBeUndefined();
});
it('negotiates a supported protocol version (regression: echoed 2099-01-01)', () => {
  expect(negotiateProtocolVersion('2024-11-05')).toBe('2024-11-05');
  expect(negotiateProtocolVersion('2099-01-01')).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
  expect(negotiateProtocolVersion(undefined)).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
});
it('instructions name only real tools', () => {
  for (const m of LOCAL_SERVER_INSTRUCTIONS.matchAll(/context_[a-z_]+/g)) expect(canonicalToolName(m[0])).toBe(m[0]);
});
```

- [ ] **Step 3: Run** — Expected: FAIL. **Step 4: Implement** both modules. Tool descriptions are carried over from `legacy-cloud-mcp-server.ts:77-226`, with `holderId`, `capsuleId` and `repositoryId` removed and these two sentences added to `context_lease`: "The lease belongs to this session automatically. If the result starts with CONFIRM, ask the developer before retrying with confirmed: true." **Step 5: Run** — Expected: PASS.
- [ ] **Step 6: Commit** `git commit -am "feat(mcp): validated tool schemas, client-safe names, version negotiation"`

### Task 10: Local agent context, handlers and server

**Files:**
- Create: `apps/mcp/src/local-agent-context.ts`, `apps/mcp/src/notices.ts`, `apps/mcp/src/tool-handlers.ts`, `apps/mcp/src/local-mcp-server.ts`
- Modify: `apps/mcp/src/cli.ts`, `apps/mcp/src/index.ts`, `apps/mcp/package.json` and `apps/mcp/tsconfig.json` (add `@context-workspace/events` dependency and reference)
- Test: `apps/mcp/tests/local-mcp-server.test.ts`, `apps/mcp/tests/notices.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 2 to 9.
- Produces:

```ts
// local-agent-context.ts
export interface LocalAgentContext {
  repo: RepoIdentity; identity: AgentIdentity; runtime: ContextRuntime;
  capsuleId: string; writer: ContextWriter; conflicts: ConflictEngine; notices: NoticeBoard;
  close(): void;   // release my leases, write session.ended, close the session, stop the runtime
}
export function openLocalAgentContext(input: { cwd: string; env: NodeJS.ProcessEnv; clientName?: string }): LocalAgentContext;

// notices.ts
export class NoticeBoard {
  constructor(runtime: ContextRuntime, conflicts: ConflictEngine, repo: RepoIdentity, identity: AgentIdentity, startedAt: number);
  collect(now: number): string[];   // each line <= 160 chars; at most 6 lines; advances the cursor
}

// tool-handlers.ts
export interface ToolResult { text: string; isError?: boolean }
export type ToolHandler = (ctx: LocalAgentContext, args: Record<string, unknown>, now: number) => ToolResult | Promise<ToolResult>;
export const TOOL_HANDLERS: Record<string, ToolHandler>;   // keyed by canonical tool name

// local-mcp-server.ts
export class LocalMcpServer {
  constructor(open: (clientName?: string) => LocalAgentContext);
  handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null>;
  handleMessage(raw: string): Promise<string | null>;
  close(): void;
}
```

`openLocalAgentContext`: resolve the repo (Task 3); database at `path.join(repoStorageDir(resolveContextHome(env), repo.repositoryId), 'local.db')` unless `env.CONTEXT_DB_PATH` is set; write `repo.meta` (JSON: `repositoryId`, `remoteUrl`, `rootPaths` as a de-duplicated list) beside it; ensure the repository row exists with `id = repo.repositoryId`; create a capsule named `env.CONTEXT_CAPSULE_NAME ?? `${identity.agentKind} ${new Date().toISOString().slice(0, 16)}``; open a session through `runtime.sessions.open` with the identity; write a `session.started` event. If `<rootPath>/.context/context.db` exists, print one line to stderr naming it as an unused legacy store (LE-22).

`LocalMcpServer`: `initialize` calls `open(params.clientInfo?.name)` once and answers with `negotiateProtocolVersion`; a `tools/call` before `initialize` opens the context with no client name. `tools/list` returns `LOCAL_TOOLS`. For `tools/call`: resolve the name through `canonicalToolName` (unknown is JSON-RPC `-32601`); `validateArgs` (failure is a result with `isError: true` and text `Invalid arguments: <errors joined by '; '>`); call `runtime.leases.touchSession(repositoryId, sessionId, now)`; run the handler; then append `notices.collect(now)` as a second content item whose text starts `[workspace notices]` when there is at least one line. Resources (`context://current`, `decisions`, `handoff`, `placeholders`) keep their current URIs, bound to this repo.

Handler behaviour. Every resource argument goes through `normalizeResource(value, ctx.repo.rootPath)` first.

| Tool | Behaviour and exact result text prefixes (asserted by tests) |
|---|---|
| `context_report_intent` | `writer.write('intent.declared', { description, resources })`. Then `conflicts.evaluate` on those resources. Text: `Intent recorded [<id>]`, then one line per conflict: `BLOCKED: <message>` / `CONFIRM: <message>` / `WARNING: <message>` / `NOTE: <message>` for block / confirm / warn / allow. Ends with `Take a lease with context_lease before editing.` when there are resources. |
| `context_report_decision`, `_question`, `_placeholder` | `writer.write(...)` with the matching event. Text: `Decision recorded [<id>]`, `Question recorded [<id>]`, the existing placeholder warning text plus `Registered ID: <id>`. A blocked write returns `isError` with `Not stored: <detail>`; a redacted one appends `A secret was redacted before storing.` |
| `context_lease` acquire | Requires `resource`. Evaluate conflicts. Any `block` returns `isError`, text `BLOCKED: <message>. Do not edit this file; coordinate or wait until <ISO time>.` Any `confirm` without `confirmed: true` returns `isError`, text `CONFIRM: <message>. Ask the developer, then retry with confirmed: true.` Otherwise `runtime.leases.acquire` with a `findBlockers` that re-applies the same rule inside the transaction, write `lease.acquired` (or `lease.conflict` when granted over a confirm), text `Lease acquired on '<resource>' until <ISO time>` plus any `WARNING:` lines. |
| `context_lease` release | Releases the named resource, or all of this session's leases when none is named. Text `Released <N> lease(s)`. |
| `context_lease` check / renew | `check`: `Free: '<resource>'` or `Held: <message>`. `renew`: `Renewed <N> lease(s) until <ISO time>`. |
| `context_conflicts` | JSON: `{ repositoryId, mine: DetectedConflict[], between: [...], activeLeases: [...], liveIntents: [...] }`. With `resource`, `mine` is evaluated for that resource and the two lists are filtered to claims that overlap it; without it, `mine` is evaluated for this session's own claimed resources (its active leases and live intents). |
| `context_current` | `runtime.context.assemble` for this session and capsule with `resources: [resource]`, `conflicts` from `evaluate` on `resource` plus this session's own claimed resources, and `required` = other sessions' live intents overlapping `resource`. Each `DetectedConflict` is mapped to the compiler's `ActiveConflict` as `{ resource: myResource, severity, agentId: claim.holderLabel, message }`. Default `tokenBudget` 2000. |
| `context_search` | Over-fetch `limit * 5`, filter by `types`, slice to `limit` (LE-21). Each result includes `id`, `type`, `status`, `resource`, `by` (`provenance.description`), `content`, `relations`. |
| `context_get` | Unchanged, plus refuses an object whose `repositoryId` differs from the bound repo. |
| `context_handoff` create | `writer.write('handoff.created', ...)`; then mark this session's live intents resolved through `context.resolved` events and release its leases. Text `Handoff created [<id>]` then the compact form. `get`: latest handoff in the repo. |
| `context_resolve` | Object must exist in this repo and be `PLACEHOLDER`, `QUESTION`, `INTENT` or `TASK`; writes `context.resolved`. Text `Resolved [<id>]`. |

`NoticeBoard.collect`: (a) one line per `conflicts.evaluate` result on this session's claimed resources not reported before, formatted `CONFLICT <severity>: <message>`; (b) one line per object updated after the cursor by another session, of type `DECISION`, `CONSTRAINT`, `HANDOFF` or `PLACEHOLDER`, formatted `NEW <TYPE> [<id first 8>] by <label>: <text truncated to 100>`; newest first, at most 6 lines in total, conflicts first.

`cli.ts`: construct `new LocalMcpServer((clientName) => openLocalAgentContext({ cwd: process.cwd(), env: process.env, clientName }))`; on stdin close, `SIGINT`, `SIGTERM` call `server.close()` then exit.

- [ ] **Step 1: Write the failing tests** (`local-mcp-server.test.ts`). Harness: `makeRepo()` from Task 3; `agentIn(repoDir, user)` returns a `LocalMcpServer` for that directory with `env = { CONTEXT_HOME: tmpHome, CONTEXT_USER: user }` that has already been sent `initialize` with `clientInfo.name = `${user}-agent``; `fresh(repoDir, user)` is the same without the `initialize`; `a = agentIn(repo, 'alice')` and `b = agentIn(repo, 'bob')` in `beforeEach`; `raw(server, method, params)` returns the JSON-RPC response; `call(server, tool, args)` returns `{ text, notices, isError }` where `text` is the first content item and `notices` the second (or `undefined`).

```ts
it('lists 11 underscore tools and negotiates the version', async () => {
  const a = fresh(repo, 'alice');
  const init = await raw(a, 'initialize', { protocolVersion: '2099-01-01', clientInfo: { name: 'Claude Code' } });
  expect(SUPPORTED_PROTOCOL_VERSIONS).toContain(init.result.protocolVersion);
  expect((await raw(a, 'tools/list')).result.tools.map((t: any) => t.name)).toContain('context_resolve');
});
it('B is blocked on a file A leased (regression S1.10)', async () => {
  expect((await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' })).text).toMatch(/^Lease acquired on 'src\/payment\/retry.ts'/);
  const b1 = await call(b, 'context_lease', { action: 'acquire', resource: '.\\src\\payment\\retry.ts' });
  expect(b1.isError).toBe(true); expect(b1.text).toMatch(/^BLOCKED: alice-agent \(alice\) #.{4} holds a lease on src\/payment\/retry.ts/);
});
it('a directory lease asks B to confirm for a file inside (regression S1.15)', async () => {
  await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment' });
  const first = await call(b, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' });
  expect(first.isError).toBe(true); expect(first.text).toMatch(/^CONFIRM: /);
  expect((await call(b, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts', confirmed: true })).text).toMatch(/^Lease acquired/);
});
it('B cannot release A\'s lease (regression S1.16)', async () => {
  await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
  expect((await call(b, 'context_lease', { action: 'release', resource: 'a.ts', holderId: 'alice' })).text).toBe('Released 0 lease(s)');
  expect((await call(b, 'context_lease', { action: 'check', resource: 'a.ts' })).text).toMatch(/^Held: /);
});
it('B is warned when its intent overlaps A\'s (regression S1.11)', async () => {
  await call(a, 'context_report_intent', { intent: 'queue retry', targetResources: ['src/payment/retry.ts'] });
  const r = await call(b, 'context_report_intent', { intent: 'rewrite backoff', targetResources: ['src/payment/retry.ts'] });
  expect(r.text).toMatch(/^Intent recorded \[/); expect(r.text).toContain('WARNING: alice-agent (alice)'); expect(r.text).toContain('queue retry');
});
it('context_conflicts reports real conflicts (regression S1.9)', async () => {
  await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
  await call(b, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
  const j = JSON.parse((await call(b, 'context_conflicts', {})).text);
  expect(j.activeLeases).toHaveLength(1); expect(j.mine[0]).toMatchObject({ severity: 'critical' });
});
it('B\'s context_current shows A\'s intent with files and author', async () => {
  await call(a, 'context_report_intent', { intent: 'queue retry', targetResources: ['src/payment/retry.ts'] });
  const t = (await call(b, 'context_current', { resource: 'src/payment/retry.ts' })).text;
  expect(t).toContain('queue retry'); expect(t).toContain('src/payment/retry.ts'); expect(t).toContain('by: alice-agent (alice)');
});
it('rejects call with no decision text and stores nothing (regression S1.23)', async () => {
  const r = await call(a, 'context_report_decision', {});
  expect(r).toMatchObject({ isError: true, text: 'Invalid arguments: decision is required' });
  expect(JSON.parse((await call(a, 'context_search', { query: 'undefined' })).text).count).toBe(0);
});
it('a secret never reaches another agent (regression S1.19)', async () => {
  const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
  await call(a, 'context_report_decision', { decision: `Use key ${key} for staging uploads` });
  expect((await call(b, 'context_search', { query: 'staging uploads' })).text).not.toContain(key);
});
it('objects carry their author (regression S1.22)', async () => {
  await call(a, 'context_report_decision', { decision: 'idempotency key is orderId' });
  expect(JSON.parse((await call(b, 'context_search', { query: 'idempotency' })).text).results[0].by).toMatch(/^alice-agent \(alice\) #/);
});
it('tokenBudget is honoured end to end (regression S1.20)', async () => {
  for (let i = 0; i < 12; i++) await call(a, 'context_report_decision', { decision: `Decision ${i} about module ${i}`, rationale: 'reason '.repeat(60) });
  expect(Math.ceil((await call(b, 'context_current', { tokenBudget: 200 })).text.length / 4)).toBeLessThanOrEqual(200);
});
it('handoff resolves my intents and frees my leases', async () => {
  await call(a, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
  await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
  await call(a, 'context_handoff', { action: 'create', summary: 'done' });
  expect(JSON.parse((await call(b, 'context_conflicts', { resource: 'a.ts' })).text)).toMatchObject({ mine: [], activeLeases: [], liveIntents: [] });
  expect((await call(b, 'context_handoff', { action: 'get' })).text).toContain('SUMMARY: done');
});
it('context_resolve ends a placeholder', async () => {
  const id = /Registered ID: (\S+)/.exec((await call(a, 'context_report_placeholder', { resource: 'a.ts', description: 'fake timeout' })).text)![1];
  expect((await call(b, 'context_resolve', { id })).text).toBe(`Resolved [${id}]`);
  expect((await call(b, 'context_current', {})).text).not.toContain('fake timeout');
});
it('dotted tool names still work', async () => {
  expect((await call(a, 'context.report_question', { question: 'why?' })).text).toMatch(/^Question recorded \[/);
});
it('a server bound to one repo cannot read another\'s object', async () => {
  const other = agentIn(makeRepo(), 'carol');
  const id = /\[(.+?)\]/.exec((await call(other, 'context_report_decision', { decision: 'secret plan' })).text)![1];
  expect((await call(a, 'context_get', { id })).isError).toBe(true);
});
it('B hears about A\'s new decision on its next call', async () => {
  await call(b, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
  await call(a, 'context_report_decision', { decision: 'a.ts must stay sync', resources: ['a.ts'] });
  const r = await call(b, 'context_search', { query: 'anything' });
  expect(r.notices).toMatch(/^\[workspace notices\]\nNEW DECISION \[.{8}\] by alice-agent \(alice\) #.{4}: a\.ts must stay sync/);
  expect((await call(b, 'context_search', { query: 'anything' })).notices).toBeUndefined();
});
it('any tool call keeps my lease alive', async () => {
  await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', ttlMs: 10_000 });
  clock.advance(8_000); await call(a, 'context_search', { query: 'x' });
  clock.advance(8_000);
  expect((await call(b, 'context_lease', { action: 'check', resource: 'a.ts' })).text).toMatch(/^Held: /);
});
```

`clock` is an injectable `now()` passed to `LocalMcpServer` (default `nowMs`); add it as an optional second constructor argument.

- [ ] **Step 2: Run** `pnpm build && pnpm --filter @context-workspace/mcp test` — Expected: FAIL, `LocalMcpServer` not found.
- [ ] **Step 3: Implement** `local-agent-context.ts`, `notices.ts`, `tool-handlers.ts`, `local-mcp-server.ts` and the `cli.ts` change.
- [ ] **Step 4: Run** the same command — Expected: PASS, and the legacy suites still pass with unchanged counts.
- [ ] **Step 5: Commit** `git commit -am "feat(mcp): local multi-agent server with identity, durable leases and conflict warnings"`

### Task 11: Shutdown and crash behaviour

**Files:**
- Modify: `apps/mcp/src/local-agent-context.ts`, `apps/mcp/src/cli.ts`
- Test: `apps/mcp/tests/local-mcp-server.test.ts`

**Interfaces:**
- Consumes: `LocalAgentContext.close()` (Task 10).

- [ ] **Step 1: Write the failing tests**

```ts
it('close() releases my leases and ends the session', async () => {
  await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
  a.close();
  expect((await call(b, 'context_lease', { action: 'acquire', resource: 'a.ts' })).text).toMatch(/^Lease acquired/);
});
it('close() is safe to call twice', () => { a.close(); expect(() => a.close()).not.toThrow(); });
it('a session that never closed stops blocking after its lease TTL', async () => {
  await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', ttlMs: 10_000 });
  clock.advance(10_001);                                   // a is "dead": no further calls
  expect((await call(b, 'context_lease', { action: 'acquire', resource: 'a.ts' })).text).toMatch(/^Lease acquired/);
});
```

- [ ] **Step 2: Run** — Expected: FAIL on the first test if `close` does not release. **Step 3: Implement** idempotent `close()`; in `cli.ts` call it from the `readline` `close` handler and both signal handlers. **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -am "feat(mcp): release leases on exit; expire them on crash"`

### Task 12: Real-process local suite

**Files:**
- Create: `packages/e2e-tests/tests/local-multi-agent.test.ts`, `packages/e2e-tests/tests/helpers/stdio-agent.ts`

**Interfaces:**
- Produces: `spawnAgent(opts: { cwd: string; home: string; user: string; clientName: string }): Promise<{ call(tool, args): Promise<{ text: string; notices?: string; isError: boolean }>; kill(): void; stop(): Promise<void>; nonJsonStdout: string[] }>` — spawns `node apps/mcp/dist/cli.js` with `CONTEXT_HOME`, `CONTEXT_USER`, sends `initialize` with `clientInfo.name`, and collects any stdout line that is not JSON.

This is the experiment from the roadmap turned into assertions. Each test starts fresh processes and a fresh `CONTEXT_HOME`.

- [ ] **Step 1: Write the tests**

| Test name | Arrange | Assert |
|---|---|---|
| `two different agents share memory` | A (`Claude Code`) and B (`Cursor`) in one repo; A reports a decision, an intent, a placeholder | B's `context_current` contains all three and `by: claude-code` |
| `second agent is blocked on a leased file` | A acquires `src/payment/retry.ts` | B's acquire is `isError` and starts `BLOCKED:` |
| `spelling variants collide` | A acquires `src/payment/retry.ts` | B's acquire of `./src/payment/retry.ts`, of `src\payment\retry.ts`, of `SRC/Payment/Retry.ts` and of the absolute path each start `BLOCKED:` |
| `agent in a subdirectory sees the repo` | B's `cwd` is `<repo>/packages/web` | B's `context_search` finds A's decision |
| `agents in two worktrees share and collide` | `git worktree add`; A in the main tree, B in the worktree | B finds A's decision; B's acquire on A's leased file starts `BLOCKED:` and the message contains `(branch ` |
| `two repositories are isolated` | A in repo one, C in repo two, same `CONTEXT_HOME` | C's `context_search` for A's decision text returns `count: 0`; two directories exist under `<home>/repos/` |
| `nothing is written into the repo` | after any writes | `<repo>/.context` does not exist; `git status --porcelain` is empty |
| `lease race, 20 rounds` | each round A and B fire acquire on a fresh file at the same time | exactly one `Lease acquired` and one `BLOCKED:` per round |
| `80 concurrent writes` | A and B each fire 40 `context_report_decision` at once, each text containing the word `burst` | 0 errors; `context_search` with `query: 'burst'`, `limit: 50` returns 50 |
| `killed agent's lease expires` | A acquires with `ttlMs: 10000`, then `kill()` (SIGKILL) | B's acquire is `BLOCKED:` immediately and succeeds after 11 s (test timeout 20 s) |
| `clean exit frees leases at once` | A acquires, then `stop()` (stdin end) | B's acquire succeeds immediately |
| `stdout is protocol-only` | any scenario | `nonJsonStdout` is empty for both agents |
| `data survives restart` | A writes, stops; A2 starts in the same repo | A2's `context_search` finds it and the handoff |

- [ ] **Step 2: Run** `pnpm build && pnpm --filter @context-workspace/e2e-tests exec vitest run tests/local-multi-agent.test.ts` — Expected: PASS. A failure here is a defect in Tasks 2 to 11; fix it there, with a unit test in the owning task's test file, not in this suite.
- [ ] **Step 3: Run the whole gate** `pnpm build && pnpm typecheck && pnpm lint && pnpm test` — Expected: exit 0.
- [ ] **Step 4: Commit** `git commit -am "test(e2e): real-process local multi-agent suite"`

### Task 13: Real agents, setup docs, status

**Files:**
- Create: `docs/LOCAL_SETUP.md`, `docs/AGENT_INSTRUCTIONS.md`
- Modify: `docs/BUILD_STATUS.md`
- Delete: `scratch/real-client-verification.mjs`, `scratch/test-mcp-handshake.mjs` (superseded by Task 12; record the removal in BUILD_STATUS per Build Plan rule 14)

**Interfaces:**
- Produces: `docs/LOCAL_SETUP.md` with one copy-paste block per client that launches `node <absolute path>/apps/mcp/dist/cli.js` over stdio: Claude Code, Cursor, Codex CLI, VS Code, and any other client you use. Check each client's current MCP configuration format in its own documentation while writing; do not copy formats from memory. `docs/AGENT_INSTRUCTIONS.md` holds a short block to paste into a repo's `CLAUDE.md`, `AGENTS.md` or editor rules file, saying: call `context_current` at the start of a task; `context_report_intent` then `context_lease` before editing; never edit a file after `BLOCKED:`; ask the developer after `CONFIRM:`; `context_report_decision` and `context_report_placeholder` as they happen; `context_handoff` when done.

- [ ] **Step 1: Write both documents.**
- [ ] **Step 2: Run the manual matrix.** With two *different* real clients open on this repository, do these eight steps and record pass or fail per client pair in BUILD_STATUS under "Local multi-agent — real clients": (1) both list 11 tools; (2) A reports a decision, B's `context_current` shows it with A's label; (3) A reports an intent on a file, B reports one on the same file and is warned; (4) A leases the file, B's lease is blocked; (5) B's agent actually declines to edit when blocked; (6) A hands off, B's lease now succeeds; (7) B sees the handoff; (8) close A's client, confirm its leases are gone. Note any client that rejects a tool name or the negotiated protocol version.
- [ ] **Step 3: Update BUILD_STATUS.** Paste the test totals from `pnpm -r --no-bail test`; move phases 9, 11, 12, 13 (declared kinds), 14 (declared placeholders), 15, 18 and 20 to their new status with evidence; list M1 leftovers that are by design (no passive capture, no cloud sync, heuristic token counts) with their roadmap ids.
- [ ] **Step 4: Commit** `git commit -am "docs: local setup, agent instructions, verified status"`

---

## Coverage check (inventory to task)

| Loose end | Closed by |
|---|---|
| LE-01, LE-20 | Tasks 5, 10, 11 |
| LE-02, LE-03 | Tasks 6, 10 |
| LE-04 | Tasks 2, 6, 10, 12 |
| LE-05, LE-10, LE-23 | Tasks 4, 7, 10 |
| LE-06, LE-07, LE-22 | Tasks 3, 10, 12 |
| LE-08, LE-14 | Task 7 |
| LE-09 | Task 6 |
| LE-11, LE-13, LE-19 | Task 8 |
| LE-12, LE-15, LE-16 | Task 9, verified per client in Task 13 |
| LE-17 | Task 10 (notices on the next call; true push is roadmap task 3.9 and M2 hooks) |
| LE-18 | Tasks 7, 10 (`context_resolve`, intent expiry, handoff cleanup) |
| LE-21 | Task 10 |
| LE-30, LE-40 | Task 0.5, Task 13 |
| LE-31, LE-37 (lockfile) | Task 0.1 |
| LE-32, LE-34 | Task 0.2 |
| LE-33 | Task 0.3 |
| LE-36 | Task 0.4 |
| LE-64 (local half) | Task 5 |

Not in this plan, by decision: LE-35 (real-service lease tests) and every LE-6x, LE-7x item are M3; LE-5x are M2; LE-8x are M4; LE-9x are M5 and M6; LE-38 and LE-39 are folded into the first M2 task that touches those scripts.
