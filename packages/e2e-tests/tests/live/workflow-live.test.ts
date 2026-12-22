/**
 * Live-stack part of the multi-agent workflow test (original Steps 0, 10-13).
 * Requires a running server + PostgreSQL + Redis; skipped unless CONTEXT_LIVE_URL is set.
 */
import { it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ContextRuntime } from '@context-workspace/runtime';
import { McpServer } from '@context-workspace/mcp';
import { PROTOCOL_VERSION, EventTypes, EventVisibility, EventSources } from '@context-workspace/protocol';
import { LIVE_URL, liveDescribe } from './live-env.js';

const SERVER_URL = LIVE_URL;
const REPO_ID = 'test-repo-e2e-workflow';
const CAPSULE_A = 'capsule-agent-a';
const RESOURCE = 'src/payment/processor.ts';

async function serverPost(urlPath: string, body: unknown) {
  return fetch(`${SERVER_URL}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function serverGet(urlPath: string) {
  return fetch(`${SERVER_URL}${urlPath}`);
}

async function mcpTool(
  server: McpServer,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ jsonrpc: string; result?: unknown; error?: { message: string } }> {
  const req = JSON.stringify({ jsonrpc: '2.0', id: Math.random(), method: 'tools/call', params: { name: tool, arguments: args } });
  const resp = await server.handleMessage(req);
  return JSON.parse(resp!) as { jsonrpc: string; result?: unknown; error?: { message: string } };
}

function mcpText(resp: { result?: unknown }): string {
  return ((resp.result as { content: { text: string }[] }).content[0]!.text);
}

let tmpDir: string;
let runtimeA: ContextRuntime;
let mcpA: McpServer;
// leaseId returned by server for cleanup
let serverLeaseId: string | undefined;

beforeAll(() => {
  if (LIVE_URL === undefined) return;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-workflow-live-'));
  runtimeA = new ContextRuntime({ dbPath: path.join(tmpDir, 'agent-a.db') });
  runtimeA.start();
  mcpA = new McpServer(runtimeA);

  // Fixture standing in for workflow-e2e Steps 1, 2 and 4: a repository, a capsule
  // and one file-modified event waiting in the offline outbox.
  runtimeA.repositories.create({
    id: REPO_ID,
    workspaceId: 'ws-e2e',
    rootPath: '/projects/test-repo',
    name: 'test-repo',
  });
  runtimeA.capsules.create({ id: CAPSULE_A, repositoryId: REPO_ID, name: 'Agent A' });
  runtimeA.eventLoop.processEvent({
    eventId: `evt-agent-a-file-${Date.now()}`,
    protocolVersion: PROTOCOL_VERSION,
    workspaceId: 'ws-e2e',
    repositoryId: REPO_ID,
    userId: 'agent-a',
    deviceId: 'dev-a',
    clientSequence: 1,
    type: EventTypes.FILE_MODIFIED,
    timestamp: Date.now(),
    visibility: EventVisibility.REPOSITORY,
    source: EventSources.IDE,
    payload: { path: RESOURCE, action: 'modified', lines: 42 },
  });
});

afterAll(async () => {
  if (LIVE_URL === undefined) return;
  if (serverLeaseId !== undefined) {
    await fetch(`${SERVER_URL}/api/v1/leases/${serverLeaseId}?holderId=agent-a`, {
      method: 'DELETE',
    }).catch(() => undefined);
  }
  runtimeA.stop();
  fs.rmSync(tmpDir, { recursive: true });
});

liveDescribe('Multi-Agent Workflow — live server stack', () => {

  // ── Step 0 ──────────────────────────────────────────────────────────────────
  it('Step 0: server stack is healthy (HTTP /health + /ready)', async () => {
    const h = await serverGet('/health');
    expect(h.status).toBe(200);
    expect(((await h.json()) as { status: string }).status).toBe('ok');

    const r = await serverGet('/ready');
    expect(r.status).toBe(200);
    expect(((await r.json()) as { status: string }).status).toBe('ready');
  });

  // ── Step 10 ─────────────────────────────────────────────────────────────────
  it('Step 10: offline SQLite outbox drains to live server PostgreSQL', async () => {
    // Reset retry timers so all pending entries are immediately eligible
    runtimeA.outbox.resetPendingRetries();

    const pending = runtimeA.outbox.getPendingEntries(50);
    expect(pending.length).toBeGreaterThan(0);

    let syncedCount = 0;

    for (const item of pending) {
      const stored = runtimeA.events.getById(item.eventId);
      if (!stored) continue;

      const res = await serverPost('/api/v1/events', {
        events: [{
          eventId: stored.eventId,
          protocolVersion: PROTOCOL_VERSION,
          workspaceId: 'ws-e2e',
          repositoryId: stored.repositoryId,
          type: stored.type,
          source: stored.source,
          clientSequence: stored.clientSequence,
          timestamp: stored.timestamp,
          visibility: stored.visibility,
          payload: stored.payload ?? {},
        }],
      });

      if (res.status === 207) {
        const body = (await res.json()) as { results: { status: string }[] };
        const status = body.results[0]?.status;
        if (status === 'stored' || status === 'duplicate') {
          runtimeA.outbox.acknowledge(item.eventId);
          syncedCount++;
        }
      }
    }

    // All pending entries acknowledged
    const afterPending = runtimeA.outbox.getPendingEntries(50);
    expect(afterPending).toHaveLength(0);
    expect(syncedCount).toBeGreaterThan(0);
  });

  // ── Step 11 ─────────────────────────────────────────────────────────────────
  it('Step 11: synced events are queryable from server PostgreSQL and Redis stream', async () => {
    // PostgreSQL: events queryable by repositoryId
    const evRes = await serverGet(`/api/v1/events?repositoryId=${REPO_ID}`);
    expect(evRes.status).toBe(200);
    const evBody = (await evRes.json()) as { events: { eventId: string; type: string }[]; count: number };
    expect(evBody.count).toBeGreaterThan(0);
    const fileModified = evBody.events.find((e) => e.type === EventTypes.FILE_MODIFIED);
    expect(fileModified).toBeDefined();

    // Redis stream: events also pushed to stream on ingest
    const streamRes = await serverGet(`/api/v1/live/${REPO_ID}/stream?since=0`);
    expect(streamRes.status).toBe(200);
    const streamBody = (await streamRes.json()) as {
      events: { event: { type: string } }[];
      count: number;
    };
    expect(streamBody.count).toBeGreaterThan(0);
    const streamFileModified = streamBody.events.find((e) => e.event.type === EventTypes.FILE_MODIFIED);
    expect(streamFileModified).toBeDefined();
  });

  // ── Step 12 ─────────────────────────────────────────────────────────────────
  it('Step 12: conflict — Agent A acquires server lease, Agent B attempt returns 409', async () => {
    // Agent A acquires a lease on the shared resource
    const acquireRes = await serverPost('/api/v1/leases', {
      repositoryId: REPO_ID,
      resource: RESOURCE,
      holderId: 'agent-a',
      holderType: 'agent',
      ttlMs: 60000,
    });
    expect(acquireRes.status).toBe(201);
    const acquireBody = (await acquireRes.json()) as { lease: { id: string } };
    serverLeaseId = acquireBody.lease.id;

    // MCP local lease also acquired by Agent A
    const mcpAcquire = await mcpTool(mcpA, 'context.lease', {
      action: 'acquire',
      repositoryId: REPO_ID,
      resource: RESOURCE,
      holderId: 'agent-a',
      ttlMs: 60000,
    });
    expect(mcpAcquire.error).toBeUndefined();
    expect(mcpText(mcpAcquire)).toContain('Lease acquired');

    // Agent B attempts to acquire the same resource → server returns 409 Conflict
    const conflictRes = await serverPost('/api/v1/leases', {
      repositoryId: REPO_ID,
      resource: RESOURCE,
      holderId: 'agent-b',
      holderType: 'agent',
      ttlMs: 60000,
    });
    expect(conflictRes.status).toBe(409);
  });

  // ── Step 13 ─────────────────────────────────────────────────────────────────
  it('Step 13: conflict surfaced — Agent B detects active lease via server resource query', async () => {
    // Live state endpoint returns 200
    const liveRes = await serverGet(`/api/v1/live/${REPO_ID}/state`);
    expect(liveRes.status).toBe(200);

    // Agent B can inspect the active lease on the resource
    const leaseCheckRes = await serverGet(
      `/api/v1/leases/resource?repositoryId=${REPO_ID}&resource=${encodeURIComponent(RESOURCE)}`,
    );
    expect(leaseCheckRes.status).toBe(200);
    const leaseBody = (await leaseCheckRes.json()) as { lease: { holderId: string } };
    expect(leaseBody.lease.holderId).toBe('agent-a');

    // Agent B also detects conflict via the lease list
    const listRes = await serverGet(`/api/v1/leases?repositoryId=${REPO_ID}`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { leases: { holderId: string; resource: string }[]; count: number };
    const conflictLease = listBody.leases.find((l) => l.resource === RESOURCE && l.holderId === 'agent-a');
    expect(conflictLease).toBeDefined();

    // Agent A releases the lease
    expect(serverLeaseId).toBeDefined();
    const releaseRes = await fetch(
      `${SERVER_URL}/api/v1/leases/${serverLeaseId}?holderId=agent-a`,
      { method: 'DELETE' },
    );
    expect(releaseRes.status).toBe(204);
    serverLeaseId = undefined; // cleanup handled

    // After release, Agent B can now acquire the resource
    const acquireB = await serverPost('/api/v1/leases', {
      repositoryId: REPO_ID,
      resource: RESOURCE,
      holderId: 'agent-b',
      holderType: 'agent',
      ttlMs: 5000,
    });
    expect(acquireB.status).toBe(201);
    // Release Agent B's lease too
    const acquireBBody = (await acquireB.json()) as { lease: { id: string } };
    await fetch(`${SERVER_URL}/api/v1/leases/${acquireBBody.lease.id}?holderId=agent-b`, { method: 'DELETE' });
  });

});
