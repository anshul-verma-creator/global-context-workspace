import { openExistingRepoStore, resolveRepoIdentity, taskOf } from '@context-workspace/runtime';
import { mySessions } from './client-sessions.js';
import type { ClientProcess } from './client-sessions.js';

/** Notes that this client was given work, and what in one line, or is done with it. */
export function recordTurn(input: {
  turn: 'started' | 'ended';
  /** What the user asked, when a turn starts. */
  prompt?: string | undefined;
  projectDir: string;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}): void {
  const store = openExistingRepoStore(resolveRepoIdentity(input.projectDir, input.env), input.env);
  if (store === undefined) return;
  try {
    const session = mySessions(store, input.me)[0];
    if (session === undefined) return;
    store.runtime.rawSessions.noteTurn(session.id, input.turn, input.now);
    const task = taskOf(input.prompt ?? '');
    if (task !== undefined) store.runtime.rawSessions.setTask(session.id, task, input.now);
  } finally {
    store.runtime.db.close();
  }
}
