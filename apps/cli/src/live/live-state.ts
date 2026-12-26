import { ConflictEngine, identityFromSession, runningSessions } from '@context-workspace/runtime';
import type { ContextRuntime } from '@context-workspace/runtime';
import type { PluginUse } from '@context-workspace/database';

/** A plugin that was not used for longer than this is no longer shown. */
const PLUGIN_SHOWN_MS = 10 * 60_000;

export interface LiveAgent {
  /** Session id. */
  id: string;
  label: string;
  /** False when its client was killed and it still holds something. */
  running: boolean;
  since?: number;
  /** In a turn, or it used a tool a moment ago. */
  working: boolean;
  /** What it was asked to do. */
  task?: string;
  /** Plugins, connectors and skills it used lately, newest first. */
  plugins: PluginUse[];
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

export function liveState({ repositoryId, runtime }: { repositoryId: string; runtime: ContextRuntime }, now: number): LiveState {
  const engine = new ConflictEngine(runtime.leases, runtime.objects);
  const leases = new Map(runtime.leases.listActive(repositoryId, now).map((lease) => [lease.id, lease]));
  const overlapping = new Set(engine.between(repositoryId, now).flatMap(({ a, b }) => [a.id, b.id]));

  const claims = engine.claims(repositoryId, now);
  // An idle agent that still holds or plans something can be in the way of others, so it stays in sight.
  const claiming = new Set(claims.map((claim) => claim.sessionId));

  const agents = new Map<string, LiveAgent>();
  for (const session of runningSessions(runtime, repositoryId)) {
    if (runtime.rawSessions.isIdle(session, now) && !claiming.has(session.id)) continue;
    agents.set(session.id, {
      id: session.id,
      label: identityFromSession(session).label,
      running: true,
      since: session.startedAt,
      working: runtime.rawSessions.isWorking(session, now),
      ...(session.task !== undefined ? { task: session.task } : {}),
      plugins: runtime.pluginUses.listSince(session.id, now - PLUGIN_SHOWN_MS),
    });
  }

  const work: LiveWork[] = [];
  for (const claim of claims) {
    const lease = leases.get(claim.id);
    // A plan of an agent that has left says nothing about what happens now; a file it holds is still blocked.
    if (claim.kind === 'intent' && !agents.has(claim.sessionId)) continue;
    if (!agents.has(claim.sessionId)) agents.set(claim.sessionId, { id: claim.sessionId, label: claim.holderLabel, running: false, working: false, plugins: [] });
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
