import {
  ConflictEngine,
  identityFromSession,
  openExistingRepoStore,
  repoStorePath,
  resolveRepoIdentity,
} from '@context-workspace/runtime';
import type { RepoStore } from '@context-workspace/runtime';

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process exists
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function section(title: string, lines: string[]): string {
  return [`${title} (${String(lines.length)})`, ...lines.map((line) => `  ${line}`)].join('\n');
}

function sections({ repo, runtime }: RepoStore, now: number): string[] {
  const agents = runtime.rawSessions
    .listOpen(repo.repositoryId)
    // A killed agent never closed its session, so ask whether its client is still there.
    .filter((session) => session.hostPid !== undefined && isRunning(session.hostPid))
    .map((session) => `${identityFromSession(session).label}  since ${iso(session.startedAt)}`);

  const leases = runtime.leases
    .listActive(repo.repositoryId, now)
    .map(
      (lease) =>
        `${lease.resource}  ${lease.holderLabel}  until ${iso(lease.expiresAt)}${lease.source === 'hook' ? '  (taken by editing)' : ''}`,
    );

  const intents = new ConflictEngine(runtime.leases, runtime.objects)
    .claims(repo.repositoryId, now)
    .filter((claim) => claim.kind === 'intent')
    .map((claim) => `${claim.resource}  ${claim.holderLabel}: ${claim.description ?? ''}`);

  return [section('Agents running', agents), section('Leases', leases), section('Intents', intents)];
}

export function statusText(input: { cwd: string; env: NodeJS.ProcessEnv; now: number }): string {
  const repo = resolveRepoIdentity(input.cwd, input.env);
  const head = `Repository: ${repo.repositoryId}\nStore:      ${repoStorePath(repo, input.env)}`;
  const store = openExistingRepoStore(repo, input.env);
  if (store === undefined) return `${head}\n\nNo agent has opened this repository yet.\n`;
  try {
    return `${[head, ...sections(store, input.now)].join('\n\n')}\n`;
  } finally {
    store.runtime.db.close();
  }
}
