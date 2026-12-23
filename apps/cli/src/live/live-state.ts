import { ConflictEngine, identityFromSession } from '@context-workspace/runtime';
import type { RepoStore } from '@context-workspace/runtime';
import { runningSessions } from '../agents.js';

export interface LiveAgent {
  /** Session id. */
  id: string;
  label: string;
  /** False when its client was killed and it still holds something. */
  running: boolean;
  since?: number;
}

export interface LiveWork {
  id: string;
  /** 'lease': the agent holds the file or folder now. 'intent': it said it is going to work on it. */
  kind: 'lease' | 'intent';
  resource: string;
  agent: string;
  /** Of a lease: when its holder last renewed it. Of an intent: when it was declared. */
  lastActive: number;
  expiresAt: number;
  byEditing: boolean;
  /** Another agent claims the same file, or a folder around it. */
  overlaps: boolean;
  note?: string;
}

export interface LiveState {
  agents: LiveAgent[];
  work: LiveWork[];
}

export function liveState(store: RepoStore, now: number): LiveState {
  const { repo, runtime } = store;
  const engine = new ConflictEngine(runtime.leases, runtime.objects);
  const leases = new Map(runtime.leases.listActive(repo.repositoryId, now).map((lease) => [lease.id, lease]));
  const overlapping = new Set(engine.between(repo.repositoryId, now).flatMap(({ a, b }) => [a.id, b.id]));

  const agents = new Map<string, LiveAgent>();
  for (const session of runningSessions(store)) {
    agents.set(session.id, { id: session.id, label: identityFromSession(session).label, running: true, since: session.startedAt });
  }

  const work: LiveWork[] = [];
  for (const claim of engine.claims(repo.repositoryId, now)) {
    const lease = leases.get(claim.id);
    // A plan of an agent that has left says nothing about what happens now; a file it holds is still blocked.
    if (claim.kind === 'intent' && !agents.has(claim.sessionId)) continue;
    if (!agents.has(claim.sessionId)) agents.set(claim.sessionId, { id: claim.sessionId, label: claim.holderLabel, running: false });
    work.push({
      id: claim.id,
      kind: claim.kind,
      resource: claim.resource,
      agent: claim.sessionId,
      lastActive: lease !== undefined ? lease.expiresAt - lease.ttlMs : claim.since,
      expiresAt: claim.expiresAt ?? now,
      byEditing: lease?.source === 'hook',
      overlaps: overlapping.has(claim.id),
      ...(claim.description !== undefined ? { note: claim.description } : {}),
    });
  }
  return { agents: [...agents.values()], work };
}
