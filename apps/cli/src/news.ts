import { objectNews, openExistingRepoStore, resolveRepoIdentity, seamNews, stopNews, taskNews } from '@context-workspace/runtime';
import { mySessions } from './client-sessions.js';
import type { ClientProcess } from './client-sessions.js';

const MOST_NEWS = 6;

/** What other agents did since then, in a few lines, for a client that does not ask. */
export function newsSince(input: { projectDir: string; me: ClientProcess; env: NodeJS.ProcessEnv; now: number }, since: number): string[] {
  const { projectDir, me, env, now } = input;
  const repo = resolveRepoIdentity(projectDir, env);
  const store = openExistingRepoStore(repo, env);
  if (store === undefined) return [];
  try {
    const { runtime } = store;
    const at = { repositoryId: repo.repositoryId, mine: mySessions(store, me).map((session) => session.id), now };
    const tasks = taskNews(runtime, at).filter((task) => task.at >= since);
    const others = [...tasks, ...objectNews(runtime, { ...at, since, maxText: 300 })].map((item) => item.text);
    return [...stopNews(runtime, { ...at, folder: repo.rootPath, since }), ...seamNews(runtime, at), ...others].slice(0, MOST_NEWS);
  } finally {
    store.runtime.db.close();
  }
}
