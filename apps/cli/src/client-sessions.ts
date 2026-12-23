import type { RepoStore } from '@context-workspace/runtime';
import type { LocalSession } from '@context-workspace/database';

/** What a hook knows about the client it runs for. Either value is enough to find its session. */
export interface ClientProcess {
  nativeSessionId?: string;
  hostPid?: number;
}

/**
 * The open sessions of this client, the one to act for first. The session id changes on /clear while
 * the client's process stays the same; behind a wrapper such as `cmd /c` it is the other way round.
 */
export function mySessions(store: RepoStore, me: ClientProcess): LocalSession[] {
  const open = store.runtime.rawSessions.listOpen(store.repo.repositoryId);
  const byProcess = open.filter((s) => s.hostPid !== undefined && s.hostPid === me.hostPid);
  const byId = open.filter((s) => s.nativeSessionId !== undefined && s.nativeSessionId === me.nativeSessionId);
  return [...new Set([...byProcess, ...byId])];
}
