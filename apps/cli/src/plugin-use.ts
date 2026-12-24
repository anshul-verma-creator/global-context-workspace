import type { PluginKind } from '@context-workspace/database';
import { openExistingRepoStore, resolveRepoIdentity } from '@context-workspace/runtime';
import { mySessions } from './client-sessions.js';
import type { ClientProcess } from './client-sessions.js';

/** Notes for `context live` that this client uses a plugin. Without a registered session there is nobody to note it for. */
export function recordPluginUse(input: {
  use: { name: string; kind: PluginKind };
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
    store.runtime.pluginUses.record(session.id, input.use, input.now);
    store.runtime.rawSessions.noteActivity(session.id, input.now);
  } finally {
    store.runtime.db.close();
  }
}
