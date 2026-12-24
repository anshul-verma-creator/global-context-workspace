import os from 'node:os';
import { hasEnded, isRunning } from '@context-workspace/runtime';
import type { ContextRuntime } from '@context-workspace/runtime';
import type { LocalSession } from '@context-workspace/database';

/** Clocks may be corrected a little after the computer has started. */
const BOOT_SLACK_MS = 60_000;

/**
 * A killed agent never closed its session, so this asks whether its client and its server are still there. The
 * process numbers from before the computer last started belong to other programs by now.
 *
 * VS Code connects once when it starts and again for every chat. A connection that never called a tool is left out
 * when the same program has another one here.
 */
export function runningSessions(runtime: ContextRuntime, repositoryId: string): LocalSession[] {
  const booted = Date.now() - os.uptime() * 1000 - BOOT_SLACK_MS;
  const running = runtime.rawSessions
    .listOpen(repositoryId)
    .filter((session) => session.startedAt > booted && session.hostPid !== undefined && isRunning(session.hostPid))
    .filter((session) => session.serverProcess === undefined || !hasEnded(session.serverProcess));
  const used = new Set(running.filter((session) => runtime.pluginUses.listSince(session.id, 0).length > 0));
  const before = (a: LocalSession, b: LocalSession): boolean => a.startedAt < b.startedAt || (a.startedAt === b.startedAt && a.id < b.id);
  return running.filter(
    (session) =>
      used.has(session) ||
      !running.some(
        (other) => other.hostPid === session.hostPid && other.agentId === session.agentId && (used.has(other) || before(session, other)),
      ),
  );
}
