import type { ConflictEngine, ContextRuntime } from '@context-workspace/runtime';
import type { AgentIdentity, RepoIdentity } from '@context-workspace/runtime';
import type { ContextObject, ContextObjectType } from '@context-workspace/protocol';

const MAX_LINES = 6;
const MAX_LINE_LENGTH = 160;
const MAX_TEXT_LENGTH = 100;
const NOTICE_TYPES: ContextObjectType[] = ['DECISION', 'CONSTRAINT', 'HANDOFF', 'PLACEHOLDER'];
/** Only objects that are still in force are news. */
const LIVE_STATUSES: ContextObject['status'][] = ['active', 'candidate', 'confirmed'];

/** The resources this session claims: its active leases and its live intents. */
export function claimedResources(
  conflicts: ConflictEngine,
  repositoryId: string,
  sessionId: string,
  now: number,
): string[] {
  const mine = conflicts.claims(repositoryId, now).filter((claim) => claim.sessionId === sessionId);
  return [...new Set(mine.map((claim) => claim.resource))];
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.slice(0, max);
}

function objectText(obj: ContextObject): string {
  const { content } = obj;
  switch (content.kind) {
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

/**
 * What changed since this agent last looked: conflicts on what it has claimed,
 * and decisions, constraints, handoffs and placeholders written by other sessions.
 */
export class NoticeBoard {
  private cursor: number;
  private readonly reportedConflicts = new Set<string>();
  private readonly reportedObjects = new Set<string>();

  constructor(
    private readonly runtime: ContextRuntime,
    private readonly conflicts: ConflictEngine,
    private readonly repo: RepoIdentity,
    private readonly identity: AgentIdentity,
    startedAt: number,
  ) {
    this.cursor = startedAt;
  }

  /** Each line is at most 160 characters, at most 6 lines in all, conflicts first. Advances the cursor. */
  collect(now: number): string[] {
    const since = this.cursor;
    this.cursor = Math.max(this.cursor, now);

    const lines: { text: string; commit: () => void }[] = [];

    const mine = claimedResources(this.conflicts, this.repo.repositoryId, this.identity.sessionId, now);
    for (const conflict of this.conflicts.evaluate(this.repo.repositoryId, this.identity.sessionId, mine, now)) {
      const key = `${conflict.claim.id}|${conflict.myResource}`;
      if (this.reportedConflicts.has(key)) continue;
      lines.push({
        text: clip(`CONFLICT ${conflict.severity}: ${conflict.message}`, MAX_LINE_LENGTH),
        commit: () => this.reportedConflicts.add(key),
      });
    }

    // The boundary is inclusive and dedupe is by id, so an object written in the same
    // millisecond as the previous collect is neither missed nor reported twice.
    const recent = this.runtime.objects.list({
      repositoryId: this.repo.repositoryId,
      types: NOTICE_TYPES,
      statuses: LIVE_STATUSES,
      updatedAfter: since - 1,
      limit: 50,
    });
    for (const obj of recent) {
      if (obj.provenance.sessionId === this.identity.sessionId) continue;
      if (this.reportedObjects.has(obj.id)) continue;
      const label = obj.provenance.description ?? 'unknown agent';
      const text = `NEW ${obj.type} [${obj.id.slice(0, 8)}] by ${label}: ${clip(objectText(obj), MAX_TEXT_LENGTH)}`;
      lines.push({
        text: clip(text, MAX_LINE_LENGTH),
        commit: () => this.reportedObjects.add(obj.id),
      });
    }

    const reported = lines.slice(0, MAX_LINES);
    for (const line of reported) line.commit();
    return reported.map((line) => line.text);
  }
}
