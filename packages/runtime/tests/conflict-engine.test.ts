import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ContextObjectsStore, LeasesStore } from '@context-workspace/database';
import { normalizeResource } from '@context-workspace/shared';
import { ContextRuntime } from '../src/runtime.js';
import { ConflictEngine, SEVERITY_ACTION, classify } from '../src/conflict-engine.js';

const NOW = 1_000_000;

describe('classify', () => {
  it.each([
    ['lease', 'same', 'critical'],
    ['lease', 'ancestor', 'high'],
    ['lease', 'descendant', 'high'],
    ['lease', 'sibling-symbol', 'low'],
    ['lease', 'none', null],
    ['intent', 'same', 'medium'],
    ['intent', 'ancestor', 'low'],
    ['intent', 'descendant', 'low'],
    ['intent', 'sibling-symbol', null],
    ['intent', 'none', null],
  ] as const)('classify(%s, %s) -> %s', (kind, rel, sev) => {
    expect(classify(kind, rel)).toBe(sev);
  });

  it('maps severity to the spec actions', () => {
    expect(SEVERITY_ACTION).toEqual({ low: 'allow', medium: 'warn', high: 'confirm', critical: 'block' });
  });
});

describe('ConflictEngine and agents that are gone', () => {
  it('claims nothing for their plans, and still for those of agents it does not know', () => {
    const plan = (sessionId: string): object => ({
      id: `plan-${sessionId}`,
      createdAt: NOW,
      validUntil: NOW + 1000,
      provenance: { sourceEventIds: ['e'], sessionId, description: sessionId },
      content: { kind: 'intent', description: 'd', resources: ['a.ts'] },
    });
    const leases = { listActive: () => [] } as unknown as LeasesStore;
    const objects = { list: () => [plan('gone'), plan('unknown')] } as unknown as ContextObjectsStore;
    const here = new ConflictEngine(leases, objects, (sessionId) => (sessionId === 'gone' ? undefined : sessionId));
    expect(here.claims('r1', NOW).map((claim) => claim.sessionId)).toEqual(['unknown']);
    expect(here.evaluate('r1', 'me', ['a.ts'], NOW)).toHaveLength(1);
    expect(here.between('r1', NOW)).toEqual([]);
  });
});

describe('ConflictEngine', () => {
  let tmpDir: string;
  let runtime: ContextRuntime;
  let engine: ConflictEngine;

  function lease(session: string, resource: string, reason?: string, branch?: string): void {
    const res = runtime.leases.acquire(
      {
        repositoryId: 'r1',
        resource,
        sessionId: session,
        agentId: `agent-${session}`,
        holderLabel: `label-${session}`,
        ...(reason !== undefined ? { reason } : {}),
        ...(branch !== undefined ? { branch } : {}),
        ttlMs: 600_000,
        now: NOW,
      },
      () => [],
    );
    expect(res.granted).toBe(true);
  }

  function intent(session: string | undefined, label: string, resources: string[] | undefined, validUntil: number): void {
    runtime.objects.create({
      repositoryId: 'r1',
      type: 'INTENT',
      scope: 'repository',
      status: 'active',
      authority: 'agent_explicit',
      visibility: 'repository',
      provenance: {
        sourceEventIds: ['e'],
        ...(session !== undefined ? { sessionId: session } : {}),
        description: label,
      },
      content: { kind: 'intent', description: 'refactor retry', ...(resources !== undefined ? { resources } : {}) },
      validUntil,
    });
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-conflict-test-'));
    runtime = new ContextRuntime({ dbPath: path.join(tmpDir, 'test.db') });
    runtime.start();
    runtime.repositories.create({ workspaceId: 'ws_1', rootPath: '/proj', name: 'proj', id: 'r1' });
    engine = new ConflictEngine(runtime.leases, runtime.objects);
  });

  afterEach(() => {
    runtime.stop();
    fs.rmSync(tmpDir, { recursive: true });
  });

  it("another session's lease on the same file is critical/block", () => {
    lease('sA', 'src/payment/retry.ts');
    const [c] = engine.evaluate('r1', 'sB', ['src\\payment\\retry.ts'].map((r) => normalizeResource(r)), NOW);
    expect(c).toMatchObject({ severity: 'critical', action: 'block', relation: 'same' });
    expect(c?.message).toContain('holds a lease on src/payment/retry.ts');
  });

  it('a directory lease is high/confirm for a file inside it', () => {
    lease('sA', 'src/payment');
    expect(engine.evaluate('r1', 'sB', ['src/payment/retry.ts'], NOW)[0]).toMatchObject({
      severity: 'high',
      action: 'confirm',
      relation: 'ancestor',
    });
  });

  it('a live intent on the same file is medium/warn', () => {
    intent('sA', 'cursor (bob) #aaaa', ['src/payment/retry.ts'], NOW + 1000);
    const [c] = engine.evaluate('r1', 'sB', ['src/payment/retry.ts'], NOW);
    expect(c).toMatchObject({ severity: 'medium', action: 'warn' });
    expect(c?.message).toBe('cursor (bob) #aaaa intends to change src/payment/retry.ts: refactor retry');
  });

  it('appends the branch to the message', () => {
    lease('sA', 'a.ts', undefined, 'feat/x');
    expect(engine.evaluate('r1', 'sB', ['a.ts'], NOW)[0]?.message).toBe('label-sA holds a lease on a.ts (branch feat/x)');
  });

  it('an intent past validUntil is ignored', () => {
    intent('sA', 'x', ['src/payment/retry.ts'], NOW - 1);
    expect(engine.evaluate('r1', 'sB', ['src/payment/retry.ts'], NOW)).toEqual([]);
  });

  it('an intent with no resources makes no claim; un-normalised resources are normalised', () => {
    intent('sA', 'x', undefined, NOW + 1000);
    intent('sA', 'y', ['src\\a.ts'], NOW + 1000);
    expect(engine.claims('r1', NOW).map((c) => c.resource)).toEqual(['src/a.ts']);
  });

  it('an intent without a session still warns, as an unknown other session', () => {
    intent(undefined, 'x', ['a.ts'], NOW + 1000);
    expect(engine.evaluate('r1', 'sB', ['a.ts'], NOW)).toHaveLength(1);
  });

  it('my own claims never conflict with me', () => {
    lease('sA', 'a.ts');
    intent('sA', 'x', ['a.ts'], NOW + 1000);
    expect(engine.evaluate('r1', 'sA', ['a.ts'], NOW)).toEqual([]);
  });

  it('results are sorted critical first', () => {
    intent('sA', 'x', ['a.ts'], NOW + 1000);
    lease('sC', 'a.ts');
    expect(engine.evaluate('r1', 'sB', ['a.ts'], NOW).map((c) => c.severity)).toEqual(['critical', 'medium']);
  });

  it('between() pairs claims of different sessions only', () => {
    lease('sA', 'a.ts');
    lease('sB', 'a.ts#foo');
    lease('sA', 'b.ts');
    expect(engine.between('r1', NOW)).toHaveLength(1);
  });
});
