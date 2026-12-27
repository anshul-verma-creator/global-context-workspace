import { objectNews, seamNews, stopNews, taskNews } from '@context-workspace/runtime';
import type { ConflictEngine, ContextRuntime } from '@context-workspace/runtime';
import type { AgentIdentity, RepoIdentity } from '@context-workspace/runtime';
import { oneLine } from '@context-workspace/shared';

const MAX_LINES = 6;
const MAX_LINE_LENGTH = 160;
const MAX_TEXT_LENGTH = 100;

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

/**
 * What changed since this agent last looked: agents that stopped, conflicts on what it has claimed,
 * and plans, decisions, constraints, handoffs and placeholders written by other sessions. A plan is news even
 * when it names none of my files: two agents that start together may be building the same thing.
 */
export class NoticeBoard {
  private cursor: number;
  private readonly reportedConflicts = new Set<string>();
  private readonly reportedObjects = new Set<string>();
  /** Per session: the task of it that this agent knows. */
  private readonly knownTasks = new Map<string, string>();

  constructor(
    private readonly runtime: ContextRuntime,
    private readonly conflicts: ConflictEngine,
    private readonly repo: RepoIdentity,
    private readonly identity: AgentIdentity,
    startedAt: number,
  ) {
    this.cursor = startedAt;
  }

  private newTasks(now: number): ReturnType<typeof taskNews> {
    return taskNews(this.runtime, { repositoryId: this.repo.repositoryId, mine: [this.identity.sessionId], now }).filter(
      ({ sessionId, task }) => this.knownTasks.get(sessionId) !== task,
    );
  }

  /** The agent has just been told what the others are working on. */
  tasksShown(now: number): void {
    for (const { sessionId, task } of this.newTasks(now)) this.knownTasks.set(sessionId, task);
  }

  private stops(now: number): string[] {
    const { sessionId } = this.identity;
    const folder = this.runtime.rawSessions.getById(sessionId)?.folder ?? this.repo.rootPath;
    return stopNews(this.runtime, { repositoryId: this.repo.repositoryId, mine: [sessionId], folder, now });
  }

  /**
   * At most 6 lines: first the agents that stopped, whose folder is named in full, and the files that one of them
   * changed too, then the conflicts. Every other line is at most 160 characters. Advances the cursor.
   */
  collect(now: number): string[] {
    const since = this.cursor;
    this.cursor = Math.max(this.cursor, now);

    const seams = seamNews(this.runtime, { repositoryId: this.repo.repositoryId, mine: [this.identity.sessionId], now });
    const lines: { text: string; commit: () => void }[] = [...this.stops(now), ...seams].map((text) => ({ text, commit: () => undefined }));

    const mine = claimedResources(this.conflicts, this.repo.repositoryId, this.identity.sessionId, now);
    for (const conflict of this.conflicts.evaluate(this.repo.repositoryId, this.identity.sessionId, mine, now)) {
      // This line says what the plan is, so it is not told again as news below.
      if (conflict.claim.kind === 'intent') this.reportedObjects.add(conflict.claim.id);
      const key = `${conflict.claim.id}|${conflict.myResource}`;
      if (this.reportedConflicts.has(key)) continue;
      lines.push({
        text: oneLine(`CONFLICT ${conflict.severity}: ${conflict.message}`, MAX_LINE_LENGTH),
        commit: () => this.reportedConflicts.add(key),
      });
    }

    for (const { sessionId, task, text } of this.newTasks(now)) {
      lines.push({ text: oneLine(text, MAX_LINE_LENGTH), commit: () => this.knownTasks.set(sessionId, task) });
    }

    // The boundary is inclusive and dedupe is by id, so an object written in the same
    // millisecond as the previous collect is neither missed nor reported twice.
    const mineOnly = [this.identity.sessionId];
    for (const { id, text } of objectNews(this.runtime, { repositoryId: this.repo.repositoryId, mine: mineOnly, since, maxText: MAX_TEXT_LENGTH })) {
      if (this.reportedObjects.has(id)) continue;
      lines.push({ text: oneLine(text, MAX_LINE_LENGTH), commit: () => this.reportedObjects.add(id) });
    }

    const reported = lines.slice(0, MAX_LINES);
    for (const line of reported) line.commit();
    return reported.map((line) => line.text);
  }
}
