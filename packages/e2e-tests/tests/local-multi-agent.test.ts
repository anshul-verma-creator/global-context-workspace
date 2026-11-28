import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { gitIn, makeHome, makeRepo, makeScratchDir, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type CallResult, type StdioAgent } from './helpers/stdio-agent.js';

/**
 * Real-process suite: every agent is its own `node apps/mcp/dist/cli.js` process, all sharing one
 * CONTEXT_HOME. Run `pnpm build` first; the suite spawns the built CLI.
 */

const FILE = 'src/payment/retry.ts';

let home: string;
let repo: string;
let agents: StdioAgent[];
let worktrees: { main: string; dir: string }[];

async function start(clientName: string, user: string, cwd: string = repo): Promise<StdioAgent> {
  const agent = await spawnAgent({ cwd, home, user, clientName });
  agents.push(agent);
  return agent;
}

function acquire(agent: StdioAgent, resource: string, extra: Record<string, unknown> = {}): Promise<CallResult> {
  return agent.call('context_lease', { action: 'acquire', resource, ...extra });
}

interface SearchResult {
  count: number;
  results: { by: string; content: unknown }[];
}

async function search(agent: StdioAgent, query: string, limit?: number): Promise<SearchResult> {
  const r = await agent.call('context_search', { query, ...(limit !== undefined ? { limit } : {}) });
  expect(r.isError).toBe(false);
  return JSON.parse(r.text) as SearchResult;
}

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  agents = [];
  worktrees = [];
});

afterEach(async () => {
  const leftovers = agents.flatMap((a) => a.nonJsonStdout);
  // Every child must have exited before its SQLite files can be deleted on Windows.
  await Promise.all(agents.map((a) => a.stop()));
  for (const w of worktrees) {
    try {
      gitIn(w.main, ['worktree', 'remove', '--force', w.dir]);
    } catch {
      // the directory is removed by removeFixtures anyway
    }
  }
  removeFixtures();
  expect(leftovers).toEqual([]);
}, 30_000);

describe('local multi-agent, real processes', () => {
  it('two different agents share memory', { timeout: 15_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    expect((await a.call('context_report_decision', { decision: 'use exponential backoff for retries' })).text).toMatch(
      /^Decision recorded \[/,
    );
    expect(
      (await a.call('context_report_intent', { intent: 'rewrite the retry loop', targetResources: [FILE] })).text,
    ).toMatch(/^Intent recorded \[/);
    expect(
      (await a.call('context_report_placeholder', { resource: 'src/payment/gateway.ts', description: 'stubbed gateway client' }))
        .text,
    ).toContain('[NON-AUTHORITATIVE PLACEHOLDER]');

    const current = (await b.call('context_current', {})).text;
    expect(current).toContain('exponential backoff');
    expect(current).toContain('rewrite the retry loop');
    expect(current).toContain('stubbed gateway client');
    expect(current).toContain('by: claude-code');
  });

  it('second agent is blocked on a leased file', { timeout: 15_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    expect((await acquire(a, FILE)).text).toMatch(/^Lease acquired/);
    const r = await acquire(b, FILE);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^BLOCKED:/);
  });

  it('spelling variants collide', { timeout: 15_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    expect((await acquire(a, FILE)).text).toMatch(/^Lease acquired/);
    const spellings = [
      './src/payment/retry.ts',
      'src\\payment\\retry.ts',
      'SRC/Payment/Retry.ts',
      path.join(repo, 'src', 'payment', 'retry.ts'),
    ];
    for (const spelling of spellings) {
      const r = await acquire(b, spelling);
      expect(r.isError, spelling).toBe(true);
      expect(r.text, spelling).toMatch(/^BLOCKED:/);
    }
  });

  it('agent in a subdirectory sees the repo', { timeout: 15_000 }, async () => {
    const sub = path.join(repo, 'packages', 'web');
    fs.mkdirSync(sub, { recursive: true });
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob', sub);
    await a.call('context_report_decision', { decision: 'adopt zebra naming for handlers' });
    const found = await search(b, 'zebra');
    expect(found.count).toBeGreaterThan(0);
    expect(JSON.stringify(found.results)).toContain('zebra naming');
  });

  it('agents in two worktrees share and collide', { timeout: 15_000 }, async () => {
    const dir = makeScratchDir('ctx-e2e-wt-');
    gitIn(repo, ['worktree', 'add', dir, '-b', 'feature']);
    worktrees.push({ main: repo, dir });
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob', dir);
    await a.call('context_report_decision', { decision: 'adopt giraffe naming for services' });
    expect((await acquire(a, FILE)).text).toMatch(/^Lease acquired/);

    expect((await search(b, 'giraffe')).count).toBeGreaterThan(0);
    const r = await acquire(b, FILE);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^BLOCKED:/);
    expect(r.text).toContain('(branch ');
  });

  it('two repositories are isolated', { timeout: 15_000 }, async () => {
    const repoTwo = makeRepo();
    const a = await start('Claude Code', 'alice');
    const c = await start('Cursor', 'carol', repoTwo);
    await a.call('context_report_decision', { decision: 'adopt walrus naming for jobs' });
    expect((await search(a, 'walrus')).count).toBeGreaterThan(0);
    expect((await search(c, 'walrus')).count).toBe(0);
    expect(fs.readdirSync(path.join(home, 'repos'))).toHaveLength(2);
  });

  it('nothing is written into the repo', { timeout: 15_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    await a.call('context_report_decision', { decision: 'keep the repository clean' });
    for (const r of [
      await acquire(a, FILE),
      await b.call('context_report_question', { question: 'does anything touch the repo?' }),
      await a.call('context_handoff', { action: 'create', summary: 'done' }),
    ]) {
      expect(r.isError, r.text).toBe(false);
    }
    expect(fs.existsSync(path.join(repo, '.context'))).toBe(false);
    expect(gitIn(repo, ['status', '--porcelain']).trim()).toBe('');
  });

  it('lease race, 20 rounds', { timeout: 30_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    for (let round = 0; round < 20; round++) {
      const file = `src/race/file-${String(round)}.ts`;
      const [ra, rb] = await Promise.all([acquire(a, file), acquire(b, file)]);
      const texts = [ra.text, rb.text];
      const label = `round ${String(round)}: ${texts.join(' | ')}`;
      expect(texts.filter((t) => t.startsWith('Lease acquired')), label).toHaveLength(1);
      expect(texts.filter((t) => t.startsWith('BLOCKED:')), label).toHaveLength(1);
    }
  });

  it('80 concurrent writes', { timeout: 30_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    const writes: Promise<CallResult>[] = [];
    for (let i = 0; i < 40; i++) {
      writes.push(a.call('context_report_decision', { decision: `burst alpha ${String(i)}` }));
      writes.push(b.call('context_report_decision', { decision: `burst beta ${String(i)}` }));
    }
    const results = await Promise.all(writes);
    expect(results.filter((r) => r.isError).map((r) => r.text)).toEqual([]);
    expect((await search(a, 'burst', 50)).count).toBe(50);
  });

  it("killed agent's lease expires", { timeout: 20_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    expect((await acquire(a, FILE, { ttlMs: 10_000 })).text).toMatch(/^Lease acquired/);
    const acquiredAt = Date.now();
    a.kill();
    await a.exited;
    const blocked = await acquire(b, FILE);
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toMatch(/^BLOCKED:/);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 11_000 - (Date.now() - acquiredAt))));
    expect((await acquire(b, FILE)).text).toMatch(/^Lease acquired/);
  });

  it('clean exit frees leases at once', { timeout: 15_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    expect((await acquire(a, FILE)).text).toMatch(/^Lease acquired/);
    await a.stop();
    expect((await acquire(b, FILE)).text).toMatch(/^Lease acquired/);
  });

  it('stdout is protocol-only', { timeout: 15_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    const b = await start('Cursor', 'bob');
    await a.call('context_report_decision', { decision: 'quiet stdout' });
    await acquire(a, FILE);
    await acquire(b, FILE);
    await b.call('context_current', {});
    await a.stop();
    await b.stop();
    expect(a.nonJsonStdout).toEqual([]);
    expect(b.nonJsonStdout).toEqual([]);
  });

  it('data survives restart', { timeout: 15_000 }, async () => {
    const a = await start('Claude Code', 'alice');
    await a.call('context_report_decision', { decision: 'persist the okapi decision' });
    expect(
      (await a.call('context_handoff', { action: 'create', summary: 'okapi handoff summary', next_step: 'carry on' })).text,
    ).toMatch(/^Handoff created/);
    await a.stop();

    const a2 = await start('Claude Code', 'alice');
    expect((await search(a2, 'okapi')).count).toBeGreaterThan(0);
    expect((await a2.call('context_handoff', { action: 'get' })).text).toContain('okapi handoff summary');
  });
});
