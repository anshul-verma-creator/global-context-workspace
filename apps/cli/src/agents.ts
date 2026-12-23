import type { RepoStore } from '@context-workspace/runtime';
import type { LocalSession } from '@context-workspace/database';

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process exists
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A killed agent never closed its session, so this asks whether its client is still there. */
export function runningSessions({ repo, runtime }: RepoStore): LocalSession[] {
  return runtime.rawSessions
    .listOpen(repo.repositoryId)
    .filter((session) => session.hostPid !== undefined && isRunning(session.hostPid));
}
