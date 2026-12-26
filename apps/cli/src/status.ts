import {
  ConflictEngine,
  identityFromSession,
  openExistingRepoStore,
  repoStorePath,
  resolveRepoIdentity,
  runningSessions,
} from '@context-workspace/runtime';
import type { RepoStore } from '@context-workspace/runtime';

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function section(title: string, lines: string[]): string {
  return [`${title} (${String(lines.length)})`, ...lines.map((line) => `  ${line}`)].join('\n');
}

function sections(store: RepoStore, now: number): string[] {
  const { repo, runtime } = store;
  const agents = runningSessions(runtime, repo.repositoryId).map(
    (session) => `${identityFromSession(session).label}  since ${iso(session.startedAt)}${session.task !== undefined ? `  ${session.task}` : ''}`,
  );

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
