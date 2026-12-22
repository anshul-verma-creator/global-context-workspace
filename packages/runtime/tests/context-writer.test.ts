import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContextRuntime } from '../src/runtime.js';
import { ContextWriter } from '../src/context-writer.js';
import type { RepoIdentity } from '../src/repo-identity.js';
import type { AgentIdentity } from '../src/agent-identity.js';

describe('ContextWriter', () => {
  let tmpDir: string;
  let runtime: ContextRuntime;
  let writer: ContextWriter;

  const repo: RepoIdentity = { repositoryId: 'r1', rootPath: '/proj', source: 'env' };
  const identity: AgentIdentity = {
    agentKind: 'claude-code',
    agentId: 'claude-code:u@d',
    sessionId: 'sess-1234',
    userId: 'u',
    deviceId: 'd',
    label: 'claude-code (u) #sess',
  };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-writer-test-'));
    runtime = new ContextRuntime({ dbPath: path.join(tmpDir, 'test.db') });
    runtime.start();
    runtime.repositories.create({ workspaceId: 'local', rootPath: '/proj', name: 'proj', id: repo.repositoryId });
    const capsule = runtime.capsules.create({ repositoryId: repo.repositoryId, name: 'main' });
    writer = new ContextWriter(runtime, repo, identity, capsule.id);
  });

  afterEach(() => {
    runtime.stop();
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('numbers events per session even when two processes write for it', () => {
    const capsule = runtime.capsules.create({ repositoryId: repo.repositoryId, name: 'second writer' });
    const other = new ContextWriter(runtime, repo, identity, capsule.id);
    const sequences = [writer, other, writer].map((w) => {
      const r = w.write('decision.declared', { kind: 'decision.declared', description: 'x' });
      return r.ok ? r.event.clientSequence : undefined;
    });
    expect(sequences).toEqual([1, 2, 3]);
  });

  it('stores one event and one object, linked', () => {
    const r = writer.write('decision.declared', { kind: 'decision.declared', description: 'use queue retry' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(runtime.events.getById(r.event.eventId)).toMatchObject({ userId: identity.userId, agentId: identity.agentId });
    expect(r.objects).toHaveLength(1);
    expect(r.objects[0]!.provenance.sourceEventIds).toEqual([r.event.eventId]);
    expect(r.objects[0]!.provenance).toMatchObject({ agentId: identity.agentId, userId: 'u', deviceId: 'd', description: identity.label });
    expect(runtime.objects.getById(r.objects[0]!.id)).toBeDefined();
    expect(runtime.outbox.getPendingEntries(10).map((e) => e.eventId)).toContain(r.event.eventId);
    expect(r).toMatchObject({ redacted: false });
  });

  // DEFAULT_FILTER_CONFIG defines the AWS Access Key pattern without blockEvent, so the action is 'redact'.
  it('redacts an AWS key before anything is stored', () => {
    const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const r = writer.write('decision.declared', { kind: 'decision.declared', description: `use ${key} for uploads` });
    expect(r).toMatchObject({ ok: true, redacted: true });
    if (!r.ok) return;
    expect(JSON.stringify(r.objects)).not.toContain(key);
    expect(JSON.stringify(runtime.events.getById(r.event.eventId))).not.toContain(key);
    expect(
      runtime.objects
        .searchFts(repo.repositoryId, 'uploads', 5)
        .map((o) => JSON.stringify(o))
        .join(),
    ).not.toContain(key);
    expect(runtime.objects.searchFts(repo.repositoryId, 'uploads', 5)).toHaveLength(1);
  });

  // DEFAULT_FILTER_CONFIG marks the Private Key PEM pattern blockEvent: true, so the action is 'block'.
  it('blocks a private key and stores nothing', () => {
    const before = runtime.events.countByRepository(repo.repositoryId);
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow' + 'IBAAKCAQEA\n-----END RSA PRIVATE KEY-----';
    const r = writer.write('decision.declared', { kind: 'decision.declared', description: pem });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe('blocked');
    expect(r.detail.length).toBeGreaterThan(0);
    expect(runtime.events.countByRepository(repo.repositoryId)).toBe(before);
    expect(runtime.objects.list({ repositoryId: repo.repositoryId })).toHaveLength(0);
    expect(runtime.outbox.getPendingEntries(10)).toHaveLength(0);
  });

  it('superseding marks the old decision superseded and links them', () => {
    const a = writer.write('decision.declared', { kind: 'decision.declared', description: 'A' });
    if (!a.ok) throw new Error('write A failed');
    const oldId = a.objects[0]!.id;
    const b = writer.write('decision.declared', { kind: 'decision.declared', description: 'B', supersedesId: oldId });
    if (!b.ok) throw new Error('write B failed');
    expect(runtime.objects.getById(oldId)!.status).toBe('superseded');
    expect(runtime.relations.listFrom(b.objects[0]!.id, 'supersedes').map((r) => r.toId)).toEqual([oldId]);
  });

  it('skips a status update whose target does not exist, without failing the write', () => {
    const r = writer.write('decision.declared', { kind: 'decision.declared', description: 'B', supersedesId: 'no-such-object' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(runtime.objects.getById(r.objects[0]!.id)).toBeDefined();
    expect(runtime.relations.listAll(r.objects[0]!.id)).toHaveLength(0);
  });

  it('does not touch an object from another repository', () => {
    runtime.repositories.create({ workspaceId: 'local', rootPath: '/other', name: 'other', id: 'r2' });
    const foreign = runtime.objects.create({
      repositoryId: 'r2',
      type: 'DECISION',
      scope: 'repository',
      status: 'active',
      authority: 'agent_explicit',
      visibility: 'repository',
      provenance: { sourceEventIds: ['x'] },
      content: { kind: 'decision', description: 'other repo', requiresConfirmation: false },
    });
    const r = writer.write('context.resolved', { kind: 'context.resolved', objectId: foreign.id });
    expect(r.ok).toBe(true);
    expect(runtime.objects.getById(foreign.id)!.status).toBe('active');
  });

  it('context.resolved resolves an existing object in this repository', () => {
    const a = writer.write('question.declared', { kind: 'question.declared', question: 'q?' });
    if (!a.ok) throw new Error('write failed');
    const r = writer.write('context.resolved', { kind: 'context.resolved', objectId: a.objects[0]!.id });
    expect(r).toMatchObject({ ok: true, objects: [] });
    expect(runtime.objects.getById(a.objects[0]!.id)!.status).toBe('resolved');
  });

  it('clientSequence increases by one per write', () => {
    const a = writer.write('question.declared', { kind: 'question.declared', question: 'a?' });
    const b = writer.write('question.declared', { kind: 'question.declared', question: 'b?' });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.event.clientSequence).toBe(1);
      expect(b.event.clientSequence).toBe(a.event.clientSequence + 1);
    }
  });
});
