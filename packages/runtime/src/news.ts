import type { ContextObject, ContextObjectType } from '@context-workspace/protocol';
import { oneLine } from '@context-workspace/shared';
import { identityFromSession } from './agent-identity.js';
import { othersAtWork, planHolder } from './agents-at-work.js';
import type { ContextRuntime } from './runtime.js';

const NEWS_TYPES: ContextObjectType[] = ['INTENT', 'DECISION', 'CONSTRAINT', 'HANDOFF', 'PLACEHOLDER'];
/** Only objects that are still in force are news. */
const LIVE_STATUSES: ContextObject['status'][] = ['active', 'candidate', 'confirmed'];

function objectText(obj: ContextObject): string {
  const { content } = obj;
  switch (content.kind) {
    case 'intent':
    case 'decision':
    case 'constraint':
    case 'placeholder':
      return content.description;
    case 'handoff':
      return content.summary;
    default:
      return '';
  }
}

/** The plan of an agent that has left is not going to be carried out by it. */
export function isAbandoned(runtime: ContextRuntime, { type, provenance }: ContextObject): boolean {
  return type === 'INTENT' && provenance.sessionId !== undefined && planHolder(runtime, provenance.sessionId) === undefined;
}

/** Plans, decisions, constraints, handoffs and placeholders that others wrote since then, newest first. */
export function objectNews(
  runtime: ContextRuntime,
  input: { repositoryId: string; mine: string[]; since: number; maxText: number },
): { id: string; text: string }[] {
  return runtime.objects
    .list({ repositoryId: input.repositoryId, types: NEWS_TYPES, statuses: LIVE_STATUSES, updatedAfter: input.since - 1, limit: 50 })
    .filter((obj) => obj.provenance.sessionId === undefined || !input.mine.includes(obj.provenance.sessionId))
    .filter((obj) => !isAbandoned(runtime, obj))
    .map((obj) => ({
      id: obj.id,
      text: `NEW ${obj.type} [${obj.id.slice(0, 8)}] by ${obj.provenance.description ?? 'unknown agent'}: ${oneLine(objectText(obj), input.maxText)}`,
    }));
}

/** What other agents were asked to do, for as long as they are at work. */
export function taskNews(
  runtime: ContextRuntime,
  input: { repositoryId: string; mine: string[]; now: number },
): { sessionId: string; task: string; at: number; text: string }[] {
  return othersAtWork(runtime, input.repositoryId, input.mine, input.now).flatMap((session) =>
    session.task === undefined
      ? []
      : [{ sessionId: session.id, task: session.task, at: session.taskAt ?? 0, text: `AT WORK ${identityFromSession(session).label}: ${session.task}` }],
  );
}
