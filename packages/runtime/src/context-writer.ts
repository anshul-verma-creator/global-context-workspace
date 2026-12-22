import { PROTOCOL_VERSION } from '@context-workspace/protocol';
import type { ContextEvent, ContextObject, EventPayload, EventType } from '@context-workspace/protocol';
import { projectEvent } from '@context-workspace/events';
import type { Projection } from '@context-workspace/events';
import { StorageError, generateId, nowMs } from '@context-workspace/shared';
import type { ContextRuntime } from './runtime.js';
import type { RepoIdentity } from './repo-identity.js';
import type { AgentIdentity } from './agent-identity.js';
import { storedEventToContextEvent } from './sync-client.js';

export type WriteResult =
  | { ok: true; event: ContextEvent; objects: ContextObject[]; redacted: boolean }
  | { ok: false; reason: 'blocked'; detail: string };

/**
 * Event-first writer. Every write is an immutable event that passes the secret
 * filter; context objects are derived from the stored (possibly redacted) event
 * by the deterministic projector. Event, objects, relations and status updates
 * land in one transaction.
 */
export class ContextWriter {
  private readonly workspaceId: string;

  constructor(
    private readonly runtime: ContextRuntime,
    private readonly repo: RepoIdentity,
    private readonly identity: AgentIdentity,
    private readonly capsuleId: string,
  ) {
    this.workspaceId = process.env['CONTEXT_WORKSPACE_ID'] ?? 'local';
  }

  write(type: EventType, payload: EventPayload): WriteResult {
    // Another process may write for the same session (an edit hook), so the number comes from the
    // store, read under the write lock.
    return this.runtime.db.db
      .transaction((): WriteResult => {
        const sequence = this.runtime.rawSessions.getCurrentSequence(this.identity.sessionId) + 1;
        return this.store(this.buildEvent(type, payload, sequence));
      })
      .immediate();
  }

  private buildEvent(type: EventType, payload: EventPayload, clientSequence: number): ContextEvent {
    return {
      eventId: generateId(),
      protocolVersion: PROTOCOL_VERSION,
      workspaceId: this.workspaceId,
      repositoryId: this.repo.repositoryId,
      capsuleId: this.capsuleId,
      sessionId: this.identity.sessionId,
      userId: this.identity.userId,
      deviceId: this.identity.deviceId,
      agentId: this.identity.agentId,
      clientSequence,
      timestamp: nowMs(),
      type,
      visibility: 'repository',
      source: 'mcp',
      payload,
    };
  }

  private store(event: ContextEvent): WriteResult {
    const result = this.runtime.eventLoop.processEvent(event);
    if (result.action === 'block') {
      return { ok: false, reason: 'blocked', detail: result.reason ?? 'blocked by secret filter' };
    }
    if (!result.stored) {
      throw new StorageError(
        `Event ${event.eventId} was not stored (${result.action}${result.reason !== undefined ? `: ${result.reason}` : ''})`,
      );
    }

    const stored = this.runtime.events.getById(event.eventId);
    if (stored === undefined) {
      throw new StorageError(`Event ${event.eventId} missing after insert`);
    }
    const storedEvent = storedEventToContextEvent(stored);
    const objects = this.apply(projectEvent(storedEvent, { label: this.identity.label }), storedEvent);
    return { ok: true, event: storedEvent, objects, redacted: result.action === 'redact' };
  }

  private apply(projection: Projection, event: ContextEvent): ContextObject[] {
    const { objects, relations } = this.runtime;
    const repositoryId = event.repositoryId;

    const created = projection.objects.map(({ id, ...draft }) => objects.create(draft, id));

    for (const update of projection.updates) {
      if (objects.getById(update.id)?.repositoryId !== repositoryId) continue;
      objects.update(update.id, {
        status: update.status,
        ...(update.validUntil !== undefined ? { validUntil: update.validUntil } : {}),
      });
    }

    for (const relation of projection.relations) {
      const bothHere = [relation.fromId, relation.toId].every(
        (id) => objects.getById(id)?.repositoryId === repositoryId,
      );
      if (!bothHere) continue;
      relations.create(relation);
    }

    return created;
  }
}
