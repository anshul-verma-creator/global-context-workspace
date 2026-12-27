import { hadToWait, openExistingRepoStore, resolveRepoIdentity, seamCheck, taskOf } from '@context-workspace/runtime';
import { mySessions } from './client-sessions.js';
import type { ClientProcess } from './client-sessions.js';

/**
 * Notes that this client was given work, and what in one line, or is done with it. Returns what it has to do before
 * it may finish, for a client that can be made to go on. Mostly that is nothing.
 */
export function recordTurn(input: {
  turn: 'started' | 'ended';
  /** What the user asked, when a turn starts. */
  prompt?: string | undefined;
  /** At the end of a turn: whether the client gives the agent another one when we ask for it. */
  canGoOn?: boolean;
  projectDir: string;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}): string {
  const { projectDir, me, env, now } = input;
  const store = openExistingRepoStore(resolveRepoIdentity(projectDir, env), env);
  if (store === undefined) return '';
  try {
    const { repo, runtime } = store;
    const mine = mySessions(store, me).map((session) => session.id);
    const [id] = mine;
    if (id === undefined) return '';
    const toDo = input.canGoOn === true ? seamCheck(runtime, { repositoryId: repo.repositoryId, mine, folder: repo.rootPath, now }) : '';
    if (toDo !== '') {
      runtime.rawSessions.noteActivity(id, now);
      return toDo;
    }
    runtime.rawSessions.noteTurn(id, input.turn, now);
    const task = taskOf(input.prompt ?? '');
    if (task === undefined) return '';
    // After it had to wait for a file, the next message only tells it to go on.
    if (!hadToWait(runtime, id) && runtime.rawSessions.getById(id)?.task !== task) runtime.rawSessions.beginWork(id, now);
    runtime.rawSessions.setTask(id, task, now);
    return '';
  } finally {
    store.runtime.db.close();
  }
}
