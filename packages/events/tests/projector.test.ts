import { describe, it, expect } from 'vitest';
import { derivedId } from '@context-workspace/shared';
import type { ContextEvent } from '@context-workspace/protocol';
import { projectEvent, INTENT_TTL_MS } from '../src/projector.js';

const base = {
  eventId: 'e1',
  protocolVersion: 1,
  workspaceId: 'local',
  repositoryId: 'r1',
  capsuleId: 'c1',
  sessionId: 's1',
  userId: 'u',
  deviceId: 'd',
  agentId: 'claude-code:u@d',
  clientSequence: 1,
  timestamp: 1000,
  visibility: 'repository',
  source: 'mcp',
} as const;
const who = { label: 'claude-code (u) #s1' };
const empty = { objects: [], relations: [], updates: [] };

describe('projectEvent', () => {
  it('intent -> INTENT with resources and a 2h validity', () => {
    const p = projectEvent(
      { ...base, type: 'intent.declared', payload: { kind: 'intent.declared', description: 'queue retry', resources: ['src/a.ts', 'src/b.ts'] } },
      who,
    );
    expect(p.objects).toHaveLength(1);
    expect(p.objects[0]).toMatchObject({
      id: derivedId('e1:0'),
      type: 'INTENT',
      scope: 'capsule',
      status: 'active',
      validFrom: 1000,
      validUntil: 1000 + 7_200_000,
      repositoryId: 'r1',
      capsuleId: 'c1',
      visibility: 'repository',
      authority: 'agent_explicit',
      content: { kind: 'intent', description: 'queue retry', resources: ['src/a.ts', 'src/b.ts'] },
      provenance: { sourceEventIds: ['e1'], sessionId: 's1', capsuleId: 'c1', agentId: 'claude-code:u@d', userId: 'u', deviceId: 'd', description: 'claude-code (u) #s1' },
    });
    expect(INTENT_TTL_MS).toBe(7_200_000);
    expect(p.objects[0]!.resource).toBeUndefined();
  });

  it('intent with exactly one resource sets resource', () => {
    const p = projectEvent({ ...base, type: 'intent.declared', payload: { kind: 'intent.declared', description: 'x', resources: ['src/a.ts'] } }, who);
    expect(p.objects[0]!.resource).toBe('src/a.ts');
  });

  it('authority is deterministic_rule for non-mcp sources', () => {
    const p = projectEvent({ ...base, source: 'cli', type: 'question.declared', payload: { kind: 'question.declared', question: 'q?' } }, who);
    expect(p.objects[0]!.authority).toBe('deterministic_rule');
  });

  it('decision with supersedesId -> relation and status update', () => {
    const p = projectEvent({ ...base, type: 'decision.declared', payload: { kind: 'decision.declared', description: 'use queue', supersedesId: 'old' } }, who);
    expect(p.relations).toEqual([{ repositoryId: 'r1', fromId: derivedId('e1:0'), relationType: 'supersedes', toId: 'old' }]);
    expect(p.updates).toEqual([{ id: 'old', status: 'superseded', validUntil: 1000 }]);
    expect(p.objects[0]).toMatchObject({ type: 'DECISION', scope: 'repository', status: 'active', content: { kind: 'decision', requiresConfirmation: false } });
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
    expect(projectEvent({ ...base, type: 'file.read', payload: { kind: 'file', path: 'a', operation: 'read' } }, who)).toEqual(empty);
  });

  it('a payload whose kind does not match the type projects to nothing', () => {
    expect(projectEvent({ ...base, type: 'decision.declared', payload: { kind: 'question.declared', question: 'q?' } }, who)).toEqual(empty);
    expect(projectEvent({ ...base, type: 'context.resolved', payload: { kind: 'generic', data: {} } }, who)).toEqual(empty);
  });

  it('is deterministic: same event, same ids', () => {
    const ev: ContextEvent = { ...base, type: 'question.declared', payload: { kind: 'question.declared', question: 'q?' } };
    expect(projectEvent(ev, who)).toEqual(projectEvent(ev, who));
  });

  it('question -> QUESTION, blocking defaults to false', () => {
    const p = projectEvent({ ...base, type: 'question.declared', payload: { kind: 'question.declared', question: 'q?' } }, who);
    expect(p.objects[0]).toMatchObject({ type: 'QUESTION', scope: 'capsule', status: 'active', content: { kind: 'question', question: 'q?', blocking: false } });
  });

  it('assumption -> ASSUMPTION', () => {
    const p = projectEvent({ ...base, type: 'assumption.declared', payload: { kind: 'assumption.declared', assumption: 'a', basis: 'b' } }, who);
    expect(p.objects[0]).toMatchObject({ type: 'ASSUMPTION', scope: 'capsule', status: 'active', content: { kind: 'assumption', assumption: 'a', basis: 'b' } });
  });

  it('placeholder by agent declaration is active', () => {
    const p = projectEvent(
      { ...base, type: 'placeholder.declared', payload: { kind: 'placeholder.declared', resource: 'src/x.ts', description: 'stub', detectionMethod: 'agent_declaration' } },
      who,
    );
    expect(p.objects[0]).toMatchObject({
      type: 'PLACEHOLDER',
      scope: 'resource',
      status: 'active',
      resource: 'src/x.ts',
      content: { kind: 'placeholder', placeholderStatus: 'active', resource: 'src/x.ts' },
    });
  });

  it('placeholder found by other detection is a candidate', () => {
    const p = projectEvent(
      { ...base, type: 'placeholder.declared', payload: { kind: 'placeholder.declared', resource: 'src/x.ts', description: 'stub', detectionMethod: 'static_analysis' } },
      who,
    );
    expect(p.objects[0]).toMatchObject({ type: 'PLACEHOLDER', content: { kind: 'placeholder', placeholderStatus: 'candidate' } });
  });

  it('handoff -> HANDOFF', () => {
    const p = projectEvent({ ...base, type: 'handoff.created', payload: { kind: 'handoff.created', summary: 'done', remaining: ['x'] } }, who);
    expect(p.objects[0]).toMatchObject({ type: 'HANDOFF', scope: 'repository', status: 'active', content: { kind: 'handoff', summary: 'done', remaining: ['x'] } });
  });

  it('task.started and task.completed -> TASK with matching status', () => {
    const started = projectEvent({ ...base, type: 'task.started', payload: { kind: 'task', status: 'started', title: 't' } }, who);
    expect(started.objects[0]).toMatchObject({ id: derivedId('e1:0'), type: 'TASK', scope: 'capsule', status: 'active', content: { kind: 'task', title: 't', status: 'active' } });
    const done = projectEvent({ ...base, eventId: 'e2', type: 'task.completed', payload: { kind: 'task', status: 'completed', title: 't' } }, who);
    expect(done.objects[0]).toMatchObject({ id: derivedId('e2:0'), type: 'TASK', scope: 'capsule', status: 'resolved', content: { kind: 'task', status: 'completed' } });
  });
});
