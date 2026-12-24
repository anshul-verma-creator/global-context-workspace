import { openExistingRepoStore, resolveRepoIdentity } from '@context-workspace/runtime';
import { mySessions } from './client-sessions.js';
import type { ClientProcess } from './client-sessions.js';

/** Notes for `context live` that this client was given work, or is done with it. */
export function recordTurn(input: {
  turn: 'started' | 'ended';
  projectDir: string;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}): void {
  const store = openExistingRepoStore(resolveRepoIdentity(input.projectDir, input.env), input.env);
  if (store === undefined) return;
  try {
    const session = mySessions(store, input.me)[0];
    if (session !== undefined) store.runtime.rawSessions.noteTurn(session.id, input.turn, input.now);
  } finally {
    store.runtime.db.close();
  }
}
