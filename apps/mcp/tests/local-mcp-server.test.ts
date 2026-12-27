import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ConflictEngine } from '@context-workspace/runtime';
import type { DetectedConflict } from '@context-workspace/runtime';
import { LocalMcpServer } from '../src/local-mcp-server.js';
import { openLocalAgentContext } from '../src/local-agent-context.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../src/tool-definitions.js';
import type { JsonRpcResponse } from '../src/json-rpc.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';

/** Injectable clock. Starts at real time so intents (stamped with real time) are live relative to it. */
const clock = {
  t: Date.now(),
  now(): number {
    return clock.t;
  },
  advance(ms: number): void {
    clock.t += ms;
  },
};

let home: string;
let repo: string;
let servers: LocalMcpServer[];
let a: LocalMcpServer;
let b: LocalMcpServer;
let nextId = 1;

function fresh(repoDir: string, user: string): LocalMcpServer {
  const env = { CONTEXT_HOME: home, CONTEXT_USER: user };
  const server = new LocalMcpServer(
    (clientName) => openLocalAgentContext({ cwd: repoDir, env, ...(clientName !== undefined ? { clientName } : {}) }),
    () => clock.now(),
  );
  servers.push(server);
  return server;
}

async function raw(server: LocalMcpServer, method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> {
  const res = await server.handleRequest({
    jsonrpc: '2.0',
    id: nextId++,
    method,
    ...(params !== undefined ? { params } : {}),
  });
  if (res === null) throw new Error('no response');
  return res;
}

async function agentIn(repoDir: string, user: string): Promise<LocalMcpServer> {
  const server = fresh(repoDir, user);
  await raw(server, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: `${user}-agent` } });
  return server;
}

interface CallResult {
  text: string;
  notices: string | undefined;
  isError: boolean | undefined;
}

async function call(server: LocalMcpServer, tool: string, args: Record<string, unknown>): Promise<CallResult> {
  const res = await raw(server, 'tools/call', { name: tool, arguments: args });
  const result = res.result as { content: { text: string }[]; isError?: boolean };
  return { text: result.content[0]?.text ?? '', notices: result.content[1]?.text, isError: result.isError };
}

/** What was written down, in order. */
function eventsOf(peek: LocalAgentContext, type?: string): { type: string; sessionId: string; payload: unknown }[] {
  const all = peek.runtime.db.db
    .prepare<[], { type: string; sessionId: string; payload: string }>('SELECT type, session_id AS sessionId, payload FROM events ORDER BY client_sequence')
    .all()
    .map((event) => ({ ...event, payload: JSON.parse(event.payload) as unknown }));
  return type === undefined ? all : all.filter((event) => event.type === type);
}

function idOf(text: string): string {
  return /\[(.+?)\]/.exec(text)?.[1] ?? '';
}

beforeEach(async () => {
  clock.t = Date.now();
  home = makeHome();
  repo = makeRepo();
  servers = [];
  a = await agentIn(repo, 'alice');
  b = await agentIn(repo, 'bob');
});

afterEach(() => {
  for (const s of servers) s.close();
  removeFixtures();
});

describe('LocalMcpServer protocol', () => {
  it('lists 11 underscore tools and negotiates the version', async () => {
    const x = fresh(repo, 'alice');
    const init = await raw(x, 'initialize', { protocolVersion: '2099-01-01', clientInfo: { name: 'Claude Code' } });
    expect(SUPPORTED_PROTOCOL_VERSIONS).toContain((init.result as { protocolVersion: string }).protocolVersion);
    const names = ((await raw(x, 'tools/list')).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toHaveLength(11);
    expect(names).toContain('context_resolve');
  });

  it('opens the context without a client name when tools/call comes before initialize', async () => {
    const x = fresh(repo, 'dave');
    const r = await call(x, 'context_report_question', { question: 'why?' });
    expect(r.text).toMatch(/^Question recorded \[/);
    const q =JSON.parse((await call(b, 'context_search', { query: 'why' })).text) as { results: { by: string }[] };
    expect(q.results[0]?.by).toMatch(/^unknown-agent \(dave\) #/);
  });

  it('answers an unknown tool with -32601', async () => {
    const res = await raw(a, 'tools/call', { name: 'context_nope', arguments: {} });
    expect(res.error?.code).toBe(-32601);
  });

  it('dotted tool names still work', async () => {
    expect((await call(a, 'context.report_question', { question: 'why?' })).text).toMatch(/^Question recorded \[/);
  });

  it('serves the four resources for the bound repository', async () => {
    await call(a, 'context_report_decision', { decision: 'use sqlite everywhere' });
    const list = (await raw(a, 'resources/list')).result as { resources: { uri: string }[] };
    expect(list.resources.map((r) => r.uri)).toEqual([
      'context://current',
      'context://decisions',
      'context://handoff',
      'context://placeholders',
    ]);
    const read = async (uri: string): Promise<string> =>
      ((await raw(b, 'resources/read', { uri })).result as { contents: { text: string }[] }).contents[0]?.text ?? '';
    expect(await read('context://decisions')).toContain('use sqlite everywhere');
    expect(await read('context://current')).toContain('sqlite');
    expect(await read('context://handoff')).toBe('{}');
    expect(await read('context://placeholders')).toBe('[]');
    expect((await raw(b, 'resources/read', { uri: 'context://nope' })).error?.code).toBe(-32602);
  });
});

describe('leases', () => {
  it('B is blocked when it reaches the leased file through another name for the repo folder', async () => {
    const alias = path.join(home, 'alias');
    fs.symlinkSync(repo, alias, 'junction');
    await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' });
    const r = await call(b, 'context_lease', {
      action: 'acquire',
      resource: path.join(alias, 'src', 'payment', 'retry.ts'),
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^BLOCKED: alice-agent/);
  });

  it('tells the new holder of a file that it changed a moment ago, but not later or on renewal', async () => {
    const changed = (secondsAgo: number): void => {
      const at = new Date(clock.now() - secondsAgo * 1000);
      fs.writeFileSync(path.join(repo, 'a.ts'), 'x');
      fs.utimesSync(path.join(repo, 'a.ts'), at, at);
    };
    const acquire = async (): Promise<string> => (await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' })).text;
    changed(36);
    expect(await acquire()).toMatch(/^Lease acquired on 'a\.ts'.*\nThis file changed 36 seconds ago\. If you read it before that, read it again/);
    expect(await acquire()).not.toContain('changed');
    await call(a, 'context_lease', { action: 'release' });
    changed(5 * 60);
    expect(await acquire()).toContain('changed 5 minutes ago');
    await call(a, 'context_lease', { action: 'release' });
    changed(11 * 60);
    expect(await acquire()).not.toContain('changed');
  });

  it('B is blocked on a file A leased (regression S1.10)', async () => {
    expect((await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' })).text).toMatch(
      /^Lease acquired on 'src\/payment\/retry.ts' until \d{4}-/,
    );
    const b1 = await call(b, 'context_lease', { action: 'acquire', resource: '.\\src\\payment\\retry.ts' });
    expect(b1.isError).toBe(true);
    expect(b1.text).toMatch(/^BLOCKED: alice-agent \(alice\) #.{4} holds a lease on src\/payment\/retry.ts/);
    expect(b1.text).toMatch(/Do not edit this file; coordinate or wait until \d{4}-.*Z\.$/);
  });

  it('a directory lease asks B to confirm for a file inside (regression S1.15)', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment' });
    const first = await call(b, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' });
    expect(first.isError).toBe(true);
    expect(first.text).toMatch(/^CONFIRM: /);
    expect(first.text).toMatch(/Ask the developer, then retry with confirmed: true\.$/);
    expect((await call(b, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts', confirmed: true })).text).toMatch(
      /^Lease acquired/,
    );
  });

  it('records lease.acquired, and lease.conflict when granted over a confirm', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment' });
    await call(b, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts', confirmed: true });
    const peek = openLocalAgentContext({ cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'peek' } });
    try {
      const acquired = eventsOf(peek, 'lease.acquired');
      const conflicts = eventsOf(peek, 'lease.conflict');
      expect(acquired).toHaveLength(2);
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]?.payload).toMatchObject({
        kind: 'lease',
        resource: 'src/payment/retry.ts',
        scope: 'resource',
        operation: 'conflict',
      });
      expect((conflicts[0]?.payload as { conflictingOwnerId?: string }).conflictingOwnerId).toBeTruthy();
    } finally {
      peek.close();
    }
  });

  it('confirmed: true does not override a block on a leased same file', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' });
    const r = await call(b, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts', confirmed: true });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^BLOCKED: /);
  });

  it('the transaction refuses a conflicting lease that the pre-check did not see', async () => {
    // A conflict engine that finds nothing: the pre-check passes, so only the findBlockers rule inside the lease transaction can refuse.
    class BlindEngine extends ConflictEngine {
      override evaluate(): DetectedConflict[] {
        return [];
      }
    }
    const blind = new LocalMcpServer(
      (clientName) => {
        const ctx = openLocalAgentContext({
          cwd: repo,
          env: { CONTEXT_HOME: home, CONTEXT_USER: 'bob' },
          ...(clientName !== undefined ? { clientName } : {}),
        });
        return { ...ctx, conflicts: new BlindEngine(ctx.runtime.leases, ctx.runtime.objects) };
      },
      () => clock.now(),
    );
    servers.push(blind);
    await raw(blind, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'blind-agent' } });
    await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' });
    for (const confirmed of [false, true]) {
      const r = await call(blind, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts', confirmed });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^BLOCKED: alice-agent \(alice\) #.{4} holds a lease on src\/payment\/retry.ts/);
    }
  });

  it('B cannot release A\'s lease (regression S1.16)', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    expect((await call(b, 'context_lease', { action: 'release', resource: 'a.ts', holderId: 'alice' })).text).toBe(
      'Released 0 lease(s)',
    );
    expect((await call(b, 'context_lease', { action: 'check', resource: 'a.ts' })).text).toMatch(/^Held: /);
  });

  it('release without a resource frees all of my leases', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    await call(a, 'context_lease', { action: 'acquire', resource: 'b.ts' });
    expect((await call(a, 'context_lease', { action: 'release' })).text).toBe('Released 2 lease(s)');
    expect((await call(b, 'context_lease', { action: 'check', resource: 'a.ts' })).text).toBe("Free: 'a.ts'");
  });

  it('acquire requires a resource', async () => {
    const r = await call(a, 'context_lease', { action: 'acquire' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/resource/);
  });

  it('check says Held for my own lease and renew reports the new expiry', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', ttlMs: 20_000 });
    expect((await call(a, 'context_lease', { action: 'check', resource: 'a.ts' })).text).toMatch(/^Held: /);
    clock.advance(5_000);
    expect((await call(a, 'context_lease', { action: 'renew' })).text).toBe(
      `Renewed 1 lease(s) until ${new Date(clock.now() + 20_000).toISOString()}`,
    );
  });

  it('an intent-only overlap never prevents the lease and is appended as a warning', async () => {
    await call(a, 'context_report_intent', { intent: 'queue retry', targetResources: ['a.ts'] });
    const r = await call(b, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(/^Lease acquired on 'a.ts' until /);
    expect(r.text).toContain('\nWARNING: alice-agent (alice)');
  });

  it('any tool call keeps my lease alive', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', ttlMs: 10_000 });
    clock.advance(8_000);
    await call(a, 'context_search', { query: 'x' });
    clock.advance(8_000);
    expect((await call(b, 'context_lease', { action: 'check', resource: 'a.ts' })).text).toMatch(/^Held: /);
  });
});

describe('lease reasons', () => {
  it('never shows a secret from a lease reason to another agent', async () => {
    const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const r = await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', reason: `deploy with ${key}` });
    expect(r.isError).toBeUndefined();
    const seen = await call(b, 'context_conflicts', {});
    expect(seen.text).toContain('a.ts');
    expect(seen.text).not.toContain(key);
  });

  it('refuses a lease whose reason holds a private key', async () => {
    const pem = '-----BEGIN RSA ' + 'PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA ' + 'PRIVATE KEY-----';
    const r = await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', reason: pem });
    expect(r).toMatchObject({ isError: true, text: 'Not stored: the lease reason contains a secret' });
    expect((await call(b, 'context_lease', { action: 'check', resource: 'a.ts' })).text).toMatch(/^Free:/);
  });
});

describe('lost leases', () => {
  it('tells A its lease expired and who holds the file now', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts', ttlMs: 10_000 });
    clock.advance(10_001);
    expect((await call(b, 'context_lease', { action: 'acquire', resource: 'src/payment/retry.ts' })).isError).toBeUndefined();
    const next = await call(a, 'context_search', { query: 'anything' });
    expect(next.notices).toMatch(
      /^\[workspace notices\]\nLEASE LOST: your lease on src\/payment\/retry\.ts expired at .*; now held by bob-agent \(bob\) #/,
    );
    expect(next.notices).toContain('Stop editing src/payment/retry.ts until you hold a lease again.');
    expect((await call(a, 'context_search', { query: 'anything' })).notices ?? '').not.toContain('LEASE LOST');
  });

  it('does not report a lease A released itself', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    await call(a, 'context_lease', { action: 'release', resource: 'a.ts' });
    expect((await call(a, 'context_search', { query: 'x' })).notices ?? '').not.toContain('LEASE LOST');
  });

  it('does not report leases freed by a handoff', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    await call(a, 'context_handoff', { action: 'create', summary: 'done for now' });
    expect((await call(a, 'context_search', { query: 'x' })).notices ?? '').not.toContain('LEASE LOST');
  });

  it('says nothing about a lapsed claim an edit hook took: the next edit takes it again', () => {
    const ctx = openLocalAgentContext({ cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'solo' } });
    try {
      const { sessionId, agentId, label: holderLabel } = ctx.identity;
      const claim = { repositoryId: ctx.repo.repositoryId, sessionId, agentId, holderLabel, ttlMs: 10_000, now: 1_000 };
      ctx.runtime.leases.acquire({ ...claim, resource: 'a.ts', source: 'hook' }, () => []);
      ctx.leaseWatch.refresh(1_000);
      ctx.leaseWatch.check(20_000);
      expect(ctx.leaseWatch.drain()).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  it('reports a lapsed lease nobody took, without a holder (the idle call finds it expired before touching it)', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', ttlMs: 10_000 });
    clock.advance(10_001);
    const next = await call(a, 'context_search', { query: 'x' });
    expect(next.notices).toContain('LEASE LOST: your lease on a.ts expired at ');
    expect(next.notices).not.toContain('now held by');
  });
});

describe('intents and conflicts', () => {
  it('B is warned when its intent overlaps A\'s (regression S1.11)', async () => {
    await call(a, 'context_report_intent', { intent: 'queue retry', targetResources: ['src/payment/retry.ts'] });
    const r = await call(b, 'context_report_intent', { intent: 'rewrite backoff', targetResources: ['src/payment/retry.ts'] });
    expect(r.text).toMatch(/^Intent recorded \[/);
    expect(r.text).toContain('WARNING: alice-agent (alice)');
    expect(r.text).toContain('queue retry');
    expect(r.text.endsWith('Take a lease with context_lease before editing.')).toBe(true);
  });

  it('an intent without resources has no lease hint', async () => {
    const r = await call(a, 'context_report_intent', { intent: 'think' });
    expect(r.text).toMatch(/^Intent recorded \[[^\]]+\]$/);
  });

  it('an intent over a leased file reports BLOCKED', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    const r = await call(b, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
    expect(r.text).toContain('\nBLOCKED: alice-agent (alice)');
  });

  it('an intent inside a leased directory reports CONFIRM', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'src' });
    const r = await call(b, 'context_report_intent', { intent: 'x', targetResources: ['src/a.ts'] });
    expect(r.text).toContain('\nCONFIRM: alice-agent (alice)');
  });

  it('a bad resource is an argument error, not a crash', async () => {
    const r = await call(a, 'context_report_placeholder', { resource: '  ', description: 'x' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^Invalid arguments: /);
  });

  it('blank entries in targetResources are dropped, not an error', async () => {
    const r = await call(a, 'context_report_intent', { intent: 'x', targetResources: ['', '  '] });
    expect(r.isError).toBeUndefined();
    expect(r.text).not.toContain('Take a lease');
  });

  it('context_conflicts reports real conflicts (regression S1.9)', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    await call(b, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
    const j = JSON.parse((await call(b, 'context_conflicts', {})).text) as {
      repositoryId: string;
      activeLeases: unknown[];
      mine: { severity: string }[];
      liveIntents: unknown[];
      between: unknown[];
    };
    expect(j.repositoryId).toMatch(/^local:/);
    expect(j.activeLeases).toHaveLength(1);
    expect(j.liveIntents).toHaveLength(1);
    expect(j.mine[0]).toMatchObject({ severity: 'critical' });
    expect(j.between).toHaveLength(1);
  });

  it('context_conflicts with a resource filters claims to those overlapping it', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    await call(a, 'context_lease', { action: 'acquire', resource: 'other/z.ts' });
    const j = JSON.parse((await call(b, 'context_conflicts', { resource: 'a.ts' })).text) as {
      activeLeases: { resource: string }[];
      mine: { severity: string }[];
    };
    expect(j.activeLeases.map((l) => l.resource)).toEqual(['a.ts']);
    expect(j.mine).toHaveLength(1);
  });
});

describe('context_current', () => {
  it('B\'s context_current shows A\'s intent with files and author', async () => {
    await call(a, 'context_report_intent', { intent: 'queue retry', targetResources: ['src/payment/retry.ts'] });
    const t = (await call(b, 'context_current', { resource: 'src/payment/retry.ts' })).text;
    expect(t).toContain('queue retry');
    expect(t).toContain('src/payment/retry.ts');
    expect(t).toContain('by: alice-agent (alice)');
  });

  it('says who is at work and on what, and tells the others about the task it was given', async () => {
    const alone = (await call(a, 'context_current', { task: 'Build the posting logic for returns' })).text;
    expect(alone).toMatch(/- bob-agent \(bob\) #.{4}: has not said what it is working on\n/);
    expect(alone).toContain('Nothing is recorded about this project yet.');
    const r = await call(b, 'context_current', {});
    expect(r.text).toMatch(/Other agents at work on this project now:\n- alice-agent \(alice\) #.{4}: Build the posting logic for returns\n/);
    expect(r.notices).toBeUndefined();

    await call(b, 'context_current', { task: 'Build the screens for returns' });
    const heard = (await call(a, 'context_search', { query: 'x' })).notices;
    expect(heard).toMatch(/AT WORK bob-agent \(bob\) #.{4}: Build the screens for returns/);
    expect((await call(a, 'context_search', { query: 'x' })).notices).toBeUndefined();
  });

  it('no longer shows an intent whose two hours are over', async () => {
    await call(a, 'context_report_intent', { intent: 'queue retry', targetResources: ['src/payment/retry.ts'] });
    clock.advance(3_600_000);
    expect((await call(b, 'context_current', {})).text).toContain('queue retry');
    clock.advance(2 * 3_600_000);
    expect((await call(b, 'context_current', {})).text).not.toContain('queue retry');
  });

  it('tokenBudget is honoured end to end (regression S1.20)', async () => {
    for (let i = 0; i < 12; i++) {
      await call(a, 'context_report_decision', {
        decision: `Decision ${String(i)} about module ${String(i)}`,
        rationale: 'reason '.repeat(60),
      });
    }
    expect(Math.ceil((await call(b, 'context_current', { tokenBudget: 200 })).text.length / 4)).toBeLessThanOrEqual(200);
  });
});

describe('writes and reads', () => {
  it('rejects a call with no decision text and stores nothing (regression S1.23)', async () => {
    const r = await call(a, 'context_report_decision', {});
    expect(r).toMatchObject({ isError: true, text: 'Invalid arguments: decision is required' });
    expect((JSON.parse((await call(a, 'context_search', { query: 'undefined' })).text) as { count: number }).count).toBe(0);
  });

  it('a secret never reaches another agent (regression S1.19)', async () => {
    const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const w = await call(a, 'context_report_decision', { decision: `Use key ${key} for staging uploads` });
    expect(w.text).not.toContain(key);
    expect((await call(b, 'context_search', { query: 'staging uploads' })).text).not.toContain(key);
  });

  it('objects carry their author (regression S1.22)', async () => {
    await call(a, 'context_report_decision', { decision: 'idempotency key is orderId' });
    const j = JSON.parse((await call(b, 'context_search', { query: 'idempotency' })).text) as { results: { by: string }[] };
    expect(j.results[0]?.by).toMatch(/^alice-agent \(alice\) #/);
  });

  it('search filters by type and respects the limit after filtering', async () => {
    for (let i = 0; i < 4; i++) await call(a, 'context_report_question', { question: `unresolved widget question ${String(i)}` });
    await call(a, 'context_report_decision', { decision: 'widget decision' });
    const only = JSON.parse((await call(b, 'context_search', { query: 'widget', types: ['DECISION'] })).text) as {
      count: number;
      results: { type: string; id: string; status: string; content: unknown; relations: unknown[] }[];
    };
    expect(only.count).toBe(1);
    expect(only.results[0]).toMatchObject({ type: 'DECISION', status: 'active' });
    const limited = JSON.parse((await call(b, 'context_search', { query: 'widget', limit: 2 })).text) as { count: number };
    expect(limited.count).toBe(2);
  });

  it('context_get returns an object with its relations', async () => {
    const id = idOf((await call(a, 'context_report_decision', { decision: 'first take' })).text);
    await call(a, 'context_report_decision', { decision: 'second take', supersedesId: id });
    const got = JSON.parse((await call(b, 'context_get', { id })).text) as { id: string; status: string; relations: unknown[] };
    expect(got).toMatchObject({ id, status: 'superseded' });
    expect(got.relations).toHaveLength(1);
    // Agents see only the first eight characters of an id in the shared context, so those must do.
    const third = await call(b, 'context_report_decision', { decision: 'third take', supersedesId: `[${idOf((await call(b, 'context_report_decision', { decision: 'other matter' })).text).slice(0, 8)}]` });
    expect(third.text).toMatch(/^Decision recorded \[[^\]]+\]\nIt replaces \[[^\]]+\]: other matter$/);
    const current = (await call(a, 'context_current', {})).text;
    expect(current).toContain('third take');
    expect(current).not.toContain('other matter');
    expect(JSON.parse((await call(b, 'context_get', { id: id.slice(0, 8) })).text)).toMatchObject({ id, status: 'superseded', relations: got.relations });
    expect(await call(b, 'context_get', { id: 'missing' })).toMatchObject({
      isError: true,
      text: 'Context object not found: missing',
    });
  });

  it('a placeholder returns the warning and its registered id', async () => {
    const r = await call(a, 'context_report_placeholder', {
      resource: 'a.ts',
      description: 'fake timeout',
      intendedReplacement: 'real one',
    });
    expect(r.text).toMatch(/^\[NON-AUTHORITATIVE PLACEHOLDER\] Resource 'a.ts'/);
    expect(r.text).toMatch(/\nRegistered ID: \S+$/);
  });

  it('a server bound to one repo cannot read another\'s object', async () => {
    const other = await agentIn(makeRepo(), 'carol');
    const id = idOf((await call(other, 'context_report_decision', { decision: 'secret plan' })).text);
    expect(await call(a, 'context_get', { id })).toMatchObject({ isError: true, text: `Context object not found: ${id}` });
  });

  it('a repositoryId argument is ignored', async () => {
    const r = await call(a, 'context_report_question', { question: 'why?', repositoryId: 'somewhere-else' });
    expect(r.text).toMatch(/^Question recorded \[/);
    expect((JSON.parse((await call(b, 'context_conflicts', {})).text) as { repositoryId: string }).repositoryId).toMatch(/^local:/);
  });
});

describe('handoff and resolve', () => {
  it('handoff resolves my intents and frees my leases', async () => {
    await call(a, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    const made = await call(a, 'context_handoff', { action: 'create', summary: 'done', next_step: 'ship it' });
    expect(made.text).toMatch(/^Handoff created \[[^\]]+\]\n=== HANDOFF/);
    expect(JSON.parse((await call(b, 'context_conflicts', { resource: 'a.ts' })).text)).toMatchObject({
      mine: [],
      activeLeases: [],
      liveIntents: [],
    });
    const got = (await call(b, 'context_handoff', { action: 'get' })).text;
    expect(got).toContain('SUMMARY: done');
    expect(got).toContain('NEXT_STEP: ship it');
  });

  it('tells the agent which leases a handoff released, and nothing when it held none', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    await call(a, 'context_lease', { action: 'acquire', resource: 'src/b.ts' });
    const made = await call(a, 'context_handoff', { action: 'create', summary: 'done' });
    expect(made.text).toContain(
      'LEASES RELEASED: a.ts, src/b.ts. You no longer hold them; take a lease again with context_lease before editing.',
    );
    expect((await call(a, 'context_handoff', { action: 'create', summary: 'again' })).text).not.toContain('RELEASED');
  });

  it('a refused handoff leaves my intents live and my leases held', async () => {
    await call(a, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    // Built by concatenation so this file holds no key literal.
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow' + 'IBAAKCAQEA\n-----END RSA PRIVATE KEY-----';
    const refused = await call(a, 'context_handoff', { action: 'create', summary: pem });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/^Not stored:/);
    const stillBlocked = await call(b, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    expect(stillBlocked.isError).toBe(true);
    expect(stillBlocked.text).toMatch(/^BLOCKED:/);
    const seen = JSON.parse((await call(b, 'context_conflicts', { resource: 'a.ts' })).text) as { liveIntents: unknown[] };
    expect(seen.liveIntents).toHaveLength(1);
  });

  it('writes handoff.created before the intents are resolved and the leases released', async () => {
    await call(a, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    await call(a, 'context_handoff', { action: 'create', summary: 'done' });
    const peek = openLocalAgentContext({ cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'peek' } });
    try {
      const created = eventsOf(peek, 'handoff.created');
      expect(created).toHaveLength(1);
      const types = eventsOf(peek).filter(({ sessionId }) => sessionId === created[0]?.sessionId).map(({ type }) => type);
      const handoffAt = types.indexOf('handoff.created');
      expect(handoffAt).toBeGreaterThanOrEqual(0);
      expect(types).toContain('context.resolved');
      expect(types).toContain('lease.released');
      types.forEach((type, i) => {
        if (type === 'context.resolved' || type === 'lease.released') expect(i).toBeGreaterThan(handoffAt);
      });
    } finally {
      peek.close();
    }
  });

  it('get with no handoff says so', async () => {
    expect((await call(a, 'context_handoff', { action: 'get' })).text).toMatch(/^No active handoff/);
  });

  it('context_resolve ends a placeholder', async () => {
    const id = /Registered ID: (\S+)/.exec(
      (await call(a, 'context_report_placeholder', { resource: 'a.ts', description: 'fake timeout' })).text,
    )?.[1] ?? '';
    expect((await call(b, 'context_resolve', { id })).text).toBe(`Resolved [${id}]`);
    expect((await call(b, 'context_current', {})).text).not.toContain('fake timeout');
  });

  it('context_resolve refuses unknown ids, foreign ids and other types', async () => {
    const decision = idOf((await call(a, 'context_report_decision', { decision: 'keep' })).text);
    const refused = await call(b, 'context_resolve', { id: decision });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(new RegExp(`^Cannot resolve \\[${decision}\\]: `));
    expect((await call(b, 'context_resolve', { id: 'nope' })).text).toMatch(/^Cannot resolve \[nope\]: /);
    const other = await agentIn(makeRepo(), 'carol');
    const foreign = idOf((await call(other, 'context_report_question', { question: 'q?' })).text);
    expect(await call(a, 'context_resolve', { id: foreign })).toMatchObject({ isError: true });
  });
});

describe('unfinished work', () => {
  it('records nothing that is to replace an unknown or another kind of object, and resolves by the start of an id', async () => {
    const intent = idOf((await call(a, 'context_report_intent', { intent: 'tidy up' })).text);
    expect(await call(a, 'context_report_decision', { decision: 'new rule', supersedesId: 'deadbeef' })).toMatchObject({
      isError: true,
      text: 'Not recorded: there is no decision [deadbeef] to replace. Pass the id a decision is listed with, or leave supersedesId out.',
    });
    expect((await call(a, 'context_report_decision', { decision: 'new rule', supersedesId: intent })).text).toMatch(/^Not recorded: there is no decision/);
    expect((await call(b, 'context_search', { query: 'rule' })).text).not.toContain('new rule');
    expect((await call(a, 'context_resolve', { id: intent.slice(0, 8) })).text).toBe(`Resolved [${intent}]`);
    expect((await call(a, 'context_resolve', { id: '%' })).text).toMatch(/^Cannot resolve \[%\]: /);
  });

  const idIn = (text: string): string => /context_resolve with id (\S+)/.exec(text)?.[1] ?? '';
  const TASK = 'Build the posting logic for returns';
  /** alice plans, writes a part and is closed in the middle of it. */
  async function aliceStops(): Promise<void> {
    await call(a, 'context_current', { task: TASK });
    await call(a, 'context_report_intent', { intent: 'Returns: engine first, then the dialog', targetResources: ['engine.ts'] });
    await call(a, 'context_lease', { action: 'acquire', resource: 'engine.ts' });
    fs.writeFileSync(path.join(repo, 'engine.ts'), 'half');
    a.close();
  }

  it('is told to a newcomer with the plan, the files and how to close it, and does not contradict who is at work', async () => {
    await aliceStops();
    b.close();
    const { text, notices } = await call(await agentIn(repo, 'carol'), 'context_current', { task: 'continue the unfinished work here' });
    expect(text).toMatch(/No other agent is at work on this project now, but there is unfinished work, see below\./);
    expect(text.split('engine first, then the dialog')).toHaveLength(2);
    expect(text).toMatch(/\n- alice-agent \(alice\) #.{4}, last seen a moment ago: Build the posting logic for returns\n {2}Its plan: Returns: engine first, then the dialog\n/);
    expect(text).toContain('Not committed: engine.ts.');
    expect(notices).toBeUndefined();
  });

  it('is closed by its id, once, and by nobody else than its agent while that runs', async () => {
    await aliceStops();
    const id = idIn((await call(b, 'context_current', {})).text);
    const carol = await agentIn(repo, 'carol');
    const refused = await call(carol, 'context_resolve', { id: 'nope' });
    expect(refused.isError).toBe(true);
    const key = '-----BEGIN RSA ' + 'PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA ' + 'PRIVATE KEY-----';
    expect((await call(carol, 'context_resolve', { id, resolution: key })).text).toBe('Not stored: the resolution contains a secret');

    const closed = await call(carol, 'context_resolve', { id, resolution: 'finished it' });
    expect(closed.isError).toBeUndefined();
    expect(closed.text).toMatch(/^Closed the unfinished work of alice-agent \(alice\) #.{4} \[.*\], with 1 open plan\(s\)\./);
    expect((await call(carol, 'context_resolve', { id })).text).toContain('was closed before');
    expect((await call(b, 'context_current', {})).text).not.toMatch(/Unfinished work|engine first/);
  });

  it('is not closed for an agent that runs, for myself, or for another repository', async () => {
    const peek = openLocalAgentContext({ cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'peek' } });
    try {
      const open = peek.runtime.rawSessions.listOpen(peek.repo.repositoryId);
      const [alice, bob] = ['alice', 'bob'].map((user) => open.find((session) => session.userId === user)?.id ?? '');
      expect(await call(b, 'context_resolve', { id: alice })).toMatchObject({ isError: true, text: expect.stringContaining('may still be running') as string });
      expect(await call(b, 'context_resolve', { id: bob })).toMatchObject({ isError: true, text: expect.stringContaining('context_handoff') as string });
      const other = await agentIn(makeRepo(), 'carol');
      expect((await call(other, 'context_resolve', { id: alice })).text).toContain('no such object in this repository');
    } finally {
      peek.close();
    }
  });

  it('does not come from an agent that handed over, unless it went on with something new', async () => {
    await call(a, 'context_current', { task: TASK });
    await call(a, 'context_report_intent', { intent: 'Returns', targetResources: ['engine.ts'] });
    await call(a, 'context_handoff', { action: 'create', summary: 'the logic is there' });
    await call(a, 'context_current', { task: TASK });
    const carol = await agentIn(repo, 'carol');
    await call(carol, 'context_handoff', { action: 'create', summary: 'nothing to do' });
    await call(carol, 'context_report_intent', { intent: 'The ledger', targetResources: ['ledger.ts'] });
    a.close();
    carol.close();
    const heard = await call(b, 'context_search', { query: 'x' });
    expect(heard.notices).toMatch(/STOPPED carol-agent \(carol\) #.{4} without handing over: The ledger; nothing written for its plan was found/);
    expect(heard.notices).not.toContain('STOPPED alice');
    const { text } = await call(b, 'context_current', {});
    expect(text).toContain('Its plan: The ledger');
    expect(text).not.toMatch(/- alice-agent/);
  });

  it('is recalled in the answer to a handoff as long as it is listed', async () => {
    await aliceStops();
    const id = idIn((await call(b, 'context_current', {})).text);
    const made = (await call(b, 'context_handoff', { action: 'create', summary: 'finished the returns' })).text;
    expect(made).toMatch(new RegExp(`- alice-agent \\(alice\\) #.{4}: ${TASK} \\(id ${id}\\)\\nIf your work covered one of these, close it now: context_resolve with its id\\.$`));
    await call(b, 'context_resolve', { id });
    expect((await call(b, 'context_handoff', { action: 'create', summary: 'finished the returns' })).text).not.toContain('UNFINISHED');
  });

  it('is over when all was committed, and then no plan of it is shown as if it were open', async () => {
    await aliceStops();
    execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'returns'], { cwd: repo, stdio: 'ignore' });
    const { text } = await call(b, 'context_current', { task: 'continue the unfinished work here' });
    expect(text).not.toMatch(/nfinished work,|Unfinished work\.|engine first/);
  });

  it('is not in the plan of a handoff: that one is closed', async () => {
    await call(a, 'context_current', { task: TASK });
    await call(a, 'context_report_intent', { intent: 'Returns: engine first, then the dialog', targetResources: ['engine.ts'] });
    await call(a, 'context_handoff', { action: 'create', summary: 'the logic is there' });
    const { text } = await call(b, 'context_current', { task: 'Returns' });
    expect(text).toContain('the logic is there');
    expect(text).not.toContain('engine first');
  });

  it('claims nothing: a newcomer is neither warned of its plan nor told to wait', async () => {
    await aliceStops();
    expect((await call(b, 'context_report_intent', { intent: 'go on with the returns', targetResources: ['engine.ts'] })).text).not.toMatch(/WARNING|BLOCKED|CONFIRM/);
    expect((await call(b, 'context_lease', { action: 'acquire', resource: 'engine.ts' })).text).not.toMatch(/WARNING|BLOCKED|CONFIRM/);
    const seen = JSON.parse((await call(b, 'context_conflicts', { resource: 'engine.ts' })).text) as { mine: unknown[]; between: unknown[]; liveIntents: { holderLabel: string }[] };
    expect([seen.mine, seen.between]).toEqual([[], []]);
    expect(seen.liveIntents.map((claim) => claim.holderLabel)).toEqual([expect.stringContaining('bob-agent')]);
  });

  it('reaches an agent at work once, before anything else', async () => {
    await call(b, 'context_current', { task: 'Build the screens for returns' });
    await aliceStops();
    const { notices } = await call(b, 'context_search', { query: 'x' });
    expect(notices).toMatch(/^\[workspace notices\]\nSTOPPED alice-agent \(alice\) #.{4} without handing over: Build the posting logic for returns; it may be finished, its files are in .+/);
    expect((await call(b, 'context_search', { query: 'x' })).notices ?? '').not.toContain('STOPPED');
  });
});

describe('notices', () => {
  it('B hears about A\'s new decision on its next call', async () => {
    await call(b, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] });
    await call(a, 'context_report_decision', { decision: 'a.ts must stay sync', resources: ['a.ts'] });
    const r = await call(b, 'context_search', { query: 'anything' });
    expect(r.notices).toMatch(/^\[workspace notices\]\nNEW DECISION \[.{8}\] by alice-agent \(alice\) #.{4}: a\.ts must stay sync/);
    expect((await call(b, 'context_search', { query: 'anything' })).notices).toBeUndefined();
  });

  it('two agents that announce their plans at the same moment both hear of the other', async () => {
    const announce = (server: LocalMcpServer, intent: string, file: string): Promise<CallResult> =>
      call(server, 'context_report_intent', { intent, targetResources: [file] });
    const [first, second] = await Promise.all([announce(a, 'logic for returns', 'engine.ts'), announce(b, 'screens for returns', 'view.tsx')]);
    const heard = async (server: LocalMcpServer, already: CallResult): Promise<string> =>
      `${already.notices ?? ''}${(await call(server, 'context_search', { query: 'x' })).notices ?? ''}`;
    expect(await heard(a, first)).toMatch(/NEW INTENT .* by bob-agent .*: screens for returns/);
    expect(await heard(b, second)).toMatch(/NEW INTENT .* by alice-agent .*: logic for returns/);
  });

  it('says so when it does not know an argument', async () => {
    const r = await call(a, 'context_report_intent', { intent: 'x', resources: ['a.ts'] });
    expect(r.notices).toContain('IGNORED: resources. This tool takes only: ');
    expect(r.notices).toContain('targetResources');
    expect((await call(a, 'context_report_intent', { intent: 'x', targetResources: ['a.ts'] })).notices).toBeUndefined();
  });

  it('a new plan replaces my older one for the same files, and a handoff closes the rest', async () => {
    const plans = async (): Promise<string[]> => {
      const { liveIntents } = JSON.parse((await call(b, 'context_conflicts', {})).text) as { liveIntents: { description: string; resource: string }[] };
      return liveIntents.map((claim) => `${claim.description}: ${claim.resource}`).sort();
    };
    const plan = async (intent: string, ...targetResources: string[]): Promise<void> => {
      await call(a, 'context_report_intent', { intent, targetResources });
      await new Promise((resolve) => setTimeout(resolve, 5)); // the newer one wins, so they need different times
    };
    await plan('plan one', 'a.ts', 'b.ts');
    await plan('plan two', 'a.ts', 'b.ts', 'c.ts');
    expect(await plans()).toEqual(['plan two: a.ts', 'plan two: b.ts', 'plan two: c.ts']);
    expect((await call(b, 'context_current', {})).text).not.toContain('plan one');
    await plan('plan three', 'c.ts', 'd.ts');
    expect(await plans()).toEqual(['plan three: c.ts', 'plan three: d.ts', 'plan two: a.ts', 'plan two: b.ts']);

    await call(a, 'context_report_intent', { intent: 'think about names' });
    await call(a, 'context_handoff', { action: 'create', summary: 'all done here' });
    expect(await plans()).toEqual([]);
    expect((await call(b, 'context_current', {})).text).not.toMatch(/plan two|plan three|think about names/);
  });

  it('A never hears about its own writes', async () => {
    await call(a, 'context_report_decision', { decision: 'my own decision' });
    expect((await call(a, 'context_search', { query: 'anything' })).notices).toBeUndefined();
  });
});

describe('shutdown and crash behaviour', () => {
  it('close() releases my leases and ends the session', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    a.close();
    expect((await call(b, 'context_lease', { action: 'acquire', resource: 'a.ts' })).text).toMatch(/^Lease acquired/);
  });

  it('close() is safe to call twice', () => {
    a.close();
    expect(() => {
      a.close();
    }).not.toThrow();
  });

  it('a session that never closed stops blocking after its lease TTL', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts', ttlMs: 10_000 });
    clock.advance(10_001); // a is "dead": no further calls
    expect((await call(b, 'context_lease', { action: 'acquire', resource: 'a.ts' })).text).toMatch(/^Lease acquired/);
  });

  it('close() records lease.released and session.ended', async () => {
    await call(a, 'context_lease', { action: 'acquire', resource: 'a.ts' });
    a.close();
    const peek = openLocalAgentContext({ cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'peek' } });
    try {
      const id = peek.repo.repositoryId;
      expect(eventsOf(peek, 'lease.released')).toHaveLength(1);
      expect(eventsOf(peek, 'session.ended')).toHaveLength(1);
    } finally {
      peek.close();
    }
  });

  it('LocalAgentContext.close() is idempotent and still stops the runtime if a step fails', () => {
    const ctx = openLocalAgentContext({ cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'solo' } });
    ctx.close();
    expect(() => {
      ctx.close();
    }).not.toThrow();
    expect(ctx.runtime.db.db.open).toBe(false);
  });

  it('closing one server does not disturb another', async () => {
    a.close();
    expect((await call(b, 'context_report_question', { question: 'still here?' })).text).toMatch(/^Question recorded \[/);
  });

  it('a closed server answers with an error instead of crashing', async () => {
    a.close();
    const res = await raw(a, 'tools/list');
    expect(res.error?.code).toBe(-32603);
  });
});

describe('startup', () => {
  it.each([
    ['claude-code', 'native-1'],
    ['opencode', undefined],
  ])('records which client process and session %s belongs to', (clientName, expected) => {
    const env = { CONTEXT_HOME: home, CONTEXT_USER: 'solo', CLAUDE_CODE_SESSION_ID: 'native-1' };
    const ctx = openLocalAgentContext({ cwd: repo, env, clientName });
    try {
      const session = ctx.runtime.rawSessions.requireById(ctx.identity.sessionId);
      expect(session.hostPid).toBe(process.ppid);
      expect(session.nativeSessionId).toBe(expected);
    } finally {
      ctx.close();
    }
  });

  it('writes repo.meta beside the database', () => {
    const metas: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name === 'repo.meta') metas.push(p);
      }
    };
    walk(home);
    expect(metas).toHaveLength(1);
    const metaPath = metas[0] ?? '';
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { repositoryId: string; rootPaths: string[] };
    expect(meta.repositoryId).toMatch(/^local:/);
    expect(meta.rootPaths).toHaveLength(1);
    expect(fs.existsSync(path.join(path.dirname(metaPath), 'local.db'))).toBe(true);
  });

  describe('started outside a project', () => {
    let other: string;
    let server: LocalMcpServer;
    let opened: string[];
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const { content } = (await raw(server, 'tools/call', { name, arguments: args })).result as { content: { text: string }[] };
      return content[0]?.text ?? '';
    };

    beforeEach(async () => {
      other = makeRepo();
      opened = [];
      server = new LocalMcpServer(
        (clientName, projectDir) => {
          opened.push(projectDir ?? '');
          return openLocalAgentContext({ cwd: projectDir ?? home, env: { CONTEXT_HOME: home, CONTEXT_USER: 'eve' }, ...(clientName !== undefined ? { clientName } : {}) });
        },
        () => clock.now(),
        true,
      );
      servers.push(server);
      await raw(server, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'antigravity-client' } });
    });

    it('opens nothing until a call names its project, and says so', async () => {
      const { tools } = (await raw(server, 'tools/list')).result as { tools: { inputSchema: { required?: string[]; properties: object } }[] };
      expect(tools.every((tool) => tool.inputSchema.required?.includes('project') === true && 'project' in tool.inputSchema.properties)).toBe(true);
      expect(await call('context_current', {})).toContain('project is required');
      expect((await raw(server, 'resources/list')).result).toEqual({ resources: [] });
      expect(opened).toEqual([]);
    });

    it('meets the other agents of the project it names, and keeps projects apart', async () => {
      expect(await call('context_lease', { project: repo, action: 'acquire', resource: 'a.ts' })).toMatch(/^Lease acquired/);
      expect(await call('context_lease', { project: other, action: 'acquire', resource: 'a.ts' })).toMatch(/^Lease acquired/);
      const alice = await agentIn(repo, 'alice');
      const { content } = (await raw(alice, 'tools/call', { name: 'context_lease', arguments: { action: 'acquire', resource: 'a.ts' } })).result as {
        content: { text: string }[];
      };
      expect(content[0]?.text).toMatch(/^BLOCKED: antigravity \(eve\)/);
    });

    it('asks Antigravity for the project also when it was started in one, and no other client', async () => {
      const startedIn = async (clientName: string): Promise<{ required: string[]; instructions: string; opened: string[] }> => {
        const folders: string[] = [];
        const bound = new LocalMcpServer(
          (name, projectDir) => {
            folders.push(projectDir ?? repo);
            return openLocalAgentContext({ cwd: projectDir ?? repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'eve' }, ...(name !== undefined ? { clientName: name } : {}) });
          },
          () => clock.now(),
        );
        servers.push(bound);
        const { instructions } = (await raw(bound, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: clientName } })).result as { instructions: string };
        const { tools } = (await raw(bound, 'tools/list')).result as { tools: { name: string; inputSchema: { required?: string[] } }[] };
        await raw(bound, 'tools/call', { name: 'context_current', arguments: tools[0]?.inputSchema.required?.includes('project') === true ? { project: other } : {} });
        return { required: tools.find((tool) => tool.name === 'context_current')?.inputSchema.required ?? [], instructions, opened: folders };
      };
      const antigravity = await startedIn('antigravity-client');
      expect(antigravity).toMatchObject({ required: ['project'], opened: [other] });
      expect(antigravity.instructions).toContain('Pass `project`');
      const claude = await startedIn('claude-code');
      expect(claude).toMatchObject({ required: [], opened: [repo] });
      expect(claude.instructions).not.toContain('Pass `project`');
    });

    it('has one session for a repository, whichever of its folders is named', async () => {
      const inside = path.join(repo, 'src');
      fs.mkdirSync(inside, { recursive: true });
      await call('context_current', { project: repo });
      await call('context_current', { project: inside });
      await call('context_current', { project: repo });
      expect(opened).toEqual([repo]);
    });

    it('records the checkout it named last, and keeps paths right in each', async () => {
      const own = path.join(home, 'own-copy');
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'returns', own], { cwd: repo, stdio: 'ignore' });
      const peek = openLocalAgentContext({ cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'peek' } });
      try {
        const folder = (): string => peek.runtime.rawSessions.listOpen(peek.repo.repositoryId).find((session) => session.userId === 'eve')?.folder ?? '';
        const held = async (project: string, file: string): Promise<string> =>
          /'(.*)'/.exec(await call('context_lease', { project, action: 'acquire', resource: path.join(project, file) }))?.[1] ?? '';
        expect(await held(repo, 'src/a.ts')).toBe('src/a.ts');
        expect(folder()).toBe(fs.realpathSync.native(repo));
        expect(await held(own, 'src/b.ts')).toBe('src/b.ts');
        expect(folder()).toBe(fs.realpathSync.native(own));
        const leases = peek.runtime.leases.listActive(peek.repo.repositoryId, clock.now());
        expect(leases.map((lease) => [lease.resource, lease.branch])).toEqual([['src/a.ts', 'main'], ['src/b.ts', 'returns']]);
        expect(await held(repo, 'src/c.ts')).toBe('src/c.ts');
        expect(folder()).toBe(fs.realpathSync.native(repo));
        expect(opened).toEqual([repo]);
      } finally {
        peek.close();
      }
    });

    it('refuses a path that is not the folder of a project', async () => {
      expect(await call('context_current', { project: 'src' })).toContain('must be an absolute path');
      expect(await call('context_current', { project: path.join(repo, 'missing') })).toContain('not an existing folder');
      expect(await call('context_current', { project: path.parse(repo).root })).toContain('not the folder of a project');
      expect(opened).toEqual([]);
    });
  });
});
