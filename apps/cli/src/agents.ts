import os from 'node:os';
import type { ContextRuntime } from '@context-workspace/runtime';
import type { LocalSession } from '@context-workspace/database';

/** Clocks may be corrected a little after the computer has started. */
const BOOT_SLACK_MS = 60_000;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process exists
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A killed agent never closed its session, so this asks whether its client is still there. The
 * process numbers from before the computer last started belong to other programs by now.
 */
export function runningSessions(runtime: ContextRuntime, repositoryId: string): LocalSession[] {
  const booted = Date.now() - os.uptime() * 1000 - BOOT_SLACK_MS;
  return runtime.rawSessions
    .listOpen(repositoryId)
    .filter((session) => session.startedAt > booted && session.hostPid !== undefined && isRunning(session.hostPid));
}
