import os from 'node:os';
import type { LocalSession } from '@context-workspace/database';
import { SecretFilter } from '@context-workspace/security';
import { oneLine } from '@context-workspace/shared';
import { identityFromSession } from './agent-identity.js';
import { ConflictEngine } from './conflict-engine.js';
import type { ContextRuntime } from './runtime.js';
import { hasEnded, isRunning } from './server-process.js';

/** Clocks may be corrected a little after the computer has started. */
const BOOT_SLACK_MS = 60_000;

/**
 * A killed agent never closed its session, so this asks whether its client and its server are still there. The
 * process numbers from before the computer last started belong to other programs by now.
 *
 * VS Code connects once when it starts and again for every chat. A connection that never did anything is left out
 * when the same program has another one here.
 */
export function runningSessions(runtime: ContextRuntime, repositoryId: string): LocalSession[] {
  const booted = Date.now() - os.uptime() * 1000 - BOOT_SLACK_MS;
  const running = runtime.rawSessions
    .listOpen(repositoryId)
    .filter((session) => session.startedAt > booted && session.hostPid !== undefined && isRunning(session.hostPid))
    .filter((session) => session.serverProcess === undefined || !hasEnded(session.serverProcess));
  const used = new Set(running.filter((session) => session.activeUntil !== undefined));
  const before = (a: LocalSession, b: LocalSession): boolean => a.startedAt < b.startedAt || (a.startedAt === b.startedAt && a.id < b.id);
  return running.filter(
    (session) =>
      used.has(session) ||
      !running.some(
        (other) => other.hostPid === session.hostPid && other.agentId === session.agentId && (used.has(other) || before(session, other)),
      ),
  );
}

const MAX_TASK = 200;
/** "yes, do it" or "try again" says nothing to others, and must not replace what the agent is working on. */
const MIN_WORDS = 4;
const secrets = new SecretFilter();

/** What a request asks for: its first line that says something, without secrets. Undefined when there is none. */
export function taskOf(request: string): string | undefined {
  const line = request
    .split('\n')
    .map((text) => oneLine(text.replace(/^[\s#>*-]+/, ''), 2000))
    // Clients wrap what they add themselves in tags.
    .find((text) => !text.startsWith('<') && text.split(' ').length >= MIN_WORDS);
  if (line === undefined) return undefined;
  const { blocked, redacted } = secrets.filterContent(line);
  return blocked ? undefined : oneLine(redacted, MAX_TASK);
}

const MOST_AGENTS = 8;
const MOST_FILES = 5;

/** The other agents that work in this repository now, or hold or plan something in it. */
export function othersAtWork(runtime: ContextRuntime, repositoryId: string, mine: string[], now: number): LocalSession[] {
  const claiming = new Set(new ConflictEngine(runtime.leases, runtime.objects).claims(repositoryId, now).map((claim) => claim.sessionId));
  return runningSessions(runtime, repositoryId).filter(
    (session) => !mine.includes(session.id) && (claiming.has(session.id) || !runtime.rawSessions.isIdle(session, now)),
  );
}

/** One line for each of them: who, on what, and where its files are. With `busyOnly`, not those that only are connected. */
export function describeOthers(
  runtime: ContextRuntime,
  input: { repositoryId: string; mine: string[]; folder: string; now: number; busyOnly?: boolean },
): string[] {
  const { repositoryId, mine, folder, now } = input;
  const leases = runtime.leases.listActive(repositoryId, now);
  const others = othersAtWork(runtime, repositoryId, mine, now).filter(
    (session) => input.busyOnly !== true || session.task !== undefined || leases.some((lease) => lease.sessionId === session.id),
  );
  const lines = others.slice(0, MOST_AGENTS).map((session) => {
    const held = leases.filter((lease) => lease.sessionId === session.id).map((lease) => oneLine(lease.resource, 100));
    const more = held.length > MOST_FILES ? ` and ${String(held.length - MOST_FILES)} more` : '';
    return [
      `- ${identityFromSession(session).label}: ${session.task ?? 'has not said what it is working on'}`,
      ...(held.length > 0 ? [`changing ${held.slice(0, MOST_FILES).join(', ')}${more}`] : []),
      ...(session.folder !== undefined && session.folder !== folder ? [`in its own copy of the project, ${session.folder}: read its new code there, and take over finished files with a copy command`] : []),
    ].join('; ');
  });
  return others.length > MOST_AGENTS ? [...lines, `- and ${String(others.length - MOST_AGENTS)} more agents`] : lines;
}
