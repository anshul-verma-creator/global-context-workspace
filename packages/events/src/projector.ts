import { derivedId } from '@context-workspace/shared';
import type {
  ContextEvent,
  ContextObject,
  ContextObjectContent,
  ContextObjectScope,
  ContextObjectStatus,
  ContextObjectType,
  ContextObjectProvenance,
  RelationType,
} from '@context-workspace/protocol';

/** A context object before the store stamps createdAt / updatedAt / version. The id is already derived. */
export type ObjectDraft = Omit<ContextObject, 'createdAt' | 'updatedAt' | 'version'>;

export interface RelationDraft {
  repositoryId: string;
  fromId: string;
  relationType: RelationType;
  toId: string;
}

export interface StatusUpdate {
  id: string;
  status: ContextObjectStatus;
  validUntil?: number;
}

export interface Projection {
  objects: ObjectDraft[];
  relations: RelationDraft[];
  updates: StatusUpdate[];
}

/** How long a declared intent stays live (2 h). Lives here because this package cannot import from runtime. */
export const INTENT_TTL_MS = 7_200_000;

function emptyProjection(): Projection {
  return { objects: [], relations: [], updates: [] };
}

/**
 * Derive context objects, relations and status updates from one event.
 *
 * Pure: no clock, no randomness, no I/O. The same event always yields the same
 * projection, ids included. A payload whose kind does not match the event type
 * projects to nothing.
 */
export function projectEvent(event: ContextEvent, author: { label: string }): Projection {
  const { payload } = event;

  const provenance: ContextObjectProvenance = {
    sourceEventIds: [event.eventId],
    ...(event.sessionId !== undefined ? { sessionId: event.sessionId } : {}),
    ...(event.capsuleId !== undefined ? { capsuleId: event.capsuleId } : {}),
    ...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
    userId: event.userId,
    deviceId: event.deviceId,
    description: author.label,
  };

  const draft = (
    index: number,
    type: ContextObjectType,
    scope: ContextObjectScope,
    status: ContextObjectStatus,
    content: ContextObjectContent,
    extra: { resource?: string; validUntil?: number } = {},
  ): ObjectDraft => ({
    id: derivedId(`${event.eventId}:${String(index)}`),
    type,
    scope,
    visibility: 'repository',
    authority: event.source === 'mcp' ? 'agent_explicit' : 'deterministic_rule',
    status,
    repositoryId: event.repositoryId,
    ...(event.capsuleId !== undefined ? { capsuleId: event.capsuleId } : {}),
    ...(extra.resource !== undefined ? { resource: extra.resource } : {}),
    provenance,
    validFrom: event.timestamp,
    ...(extra.validUntil !== undefined ? { validUntil: extra.validUntil } : {}),
    content,
  });

  const single = (object: ObjectDraft): Projection => ({ objects: [object], relations: [], updates: [] });

  switch (event.type) {
    case 'intent.declared': {
      if (payload.kind !== 'intent.declared') return emptyProjection();
      const only = payload.resources?.length === 1 ? payload.resources[0] : undefined;
      return single(
        draft(
          0,
          'INTENT',
          'capsule',
          'active',
          {
            kind: 'intent',
            description: payload.description,
            ...(payload.resources !== undefined ? { resources: payload.resources } : {}),
            ...(payload.confidence !== undefined ? { confidence: payload.confidence } : {}),
          },
          {
            ...(only !== undefined ? { resource: only } : {}),
            validUntil: event.timestamp + INTENT_TTL_MS,
          },
        ),
      );
    }

    case 'decision.declared': {
      if (payload.kind !== 'decision.declared') return emptyProjection();
      const requiresConfirmation = payload.requiresConfirmation ?? false;
      const object = draft(0, 'DECISION', 'repository', requiresConfirmation ? 'candidate' : 'active', {
        kind: 'decision',
        description: payload.description,
        ...(payload.rationale !== undefined ? { rationale: payload.rationale } : {}),
        ...(payload.alternatives !== undefined ? { alternatives: payload.alternatives } : {}),
        ...(payload.resources !== undefined ? { resources: payload.resources } : {}),
        requiresConfirmation,
      });
      if (payload.supersedesId === undefined) return single(object);
      return {
        objects: [object],
        relations: [
          {
            repositoryId: event.repositoryId,
            fromId: object.id,
            relationType: 'supersedes',
            toId: payload.supersedesId,
          },
        ],
        updates: [{ id: payload.supersedesId, status: 'superseded', validUntil: event.timestamp }],
      };
    }

    case 'question.declared': {
      if (payload.kind !== 'question.declared') return emptyProjection();
      return single(
        draft(0, 'QUESTION', 'capsule', 'active', {
          kind: 'question',
          question: payload.question,
          ...(payload.context !== undefined ? { context: payload.context } : {}),
          blocking: payload.blocking ?? false,
        }),
      );
    }

    case 'assumption.declared': {
      if (payload.kind !== 'assumption.declared') return emptyProjection();
      return single(
        draft(0, 'ASSUMPTION', 'capsule', 'active', {
          kind: 'assumption',
          assumption: payload.assumption,
          ...(payload.basis !== undefined ? { basis: payload.basis } : {}),
          ...(payload.confidence !== undefined ? { confidence: payload.confidence } : {}),
        }),
      );
    }

    case 'placeholder.declared': {
      if (payload.kind !== 'placeholder.declared') return emptyProjection();
      const placeholderStatus = payload.detectionMethod === 'agent_declaration' ? 'active' : 'candidate';
      return single(
        draft(
          0,
          'PLACEHOLDER',
          'resource',
          placeholderStatus,
          {
            kind: 'placeholder',
            resource: payload.resource,
            description: payload.description,
            ...(payload.intendedReplacement !== undefined ? { intendedReplacement: payload.intendedReplacement } : {}),
            detectionMethod: payload.detectionMethod,
            ...(payload.markers !== undefined ? { markers: payload.markers } : {}),
            placeholderStatus,
          },
          { resource: payload.resource },
        ),
      );
    }

    case 'handoff.created': {
      if (payload.kind !== 'handoff.created') return emptyProjection();
      return single(
        draft(0, 'HANDOFF', 'repository', 'active', {
          kind: 'handoff',
          summary: payload.summary,
          ...(payload.completed !== undefined ? { completed: payload.completed } : {}),
          ...(payload.remaining !== undefined ? { remaining: payload.remaining } : {}),
          ...(payload.nextStep !== undefined ? { nextStep: payload.nextStep } : {}),
          ...(payload.blockers !== undefined ? { blockers: payload.blockers } : {}),
          ...(payload.placeholderIds !== undefined ? { placeholderIds: payload.placeholderIds } : {}),
          ...(payload.knownIssues !== undefined ? { knownIssues: payload.knownIssues } : {}),
          ...(payload.contextObjectIds !== undefined ? { contextObjectIds: payload.contextObjectIds } : {}),
        }),
      );
    }

    case 'task.started':
    case 'task.completed': {
      if (payload.kind !== 'task') return emptyProjection();
      const status = event.type === 'task.started' ? 'active' : 'completed';
      return single(
        draft(0, 'TASK', 'capsule', status === 'active' ? 'active' : 'resolved', {
          kind: 'task',
          title: payload.title,
          ...(payload.description !== undefined ? { description: payload.description } : {}),
          status,
        }),
      );
    }

    case 'context.resolved': {
      if (payload.kind !== 'context.resolved') return emptyProjection();
      return {
        objects: [],
        relations: [],
        updates: [{ id: payload.objectId, status: 'resolved', validUntil: event.timestamp }],
      };
    }

    default:
      return emptyProjection();
  }
}
