import fs from 'node:fs';
import path from 'node:path';
import {
  ConflictEngine,
  ContextWriter,
  identityFromSession,
  leaseBlockers,
  openExistingRepoStore,
  resolveRepoIdentity,
  resolveResource,
} from '@context-workspace/runtime';
import type { DetectedConflict, RepoStore } from '@context-workspace/runtime';
import { LEASE_DEFAULT_TTL_MS } from '@context-workspace/database';
import type { LocalSession } from '@context-workspace/database';

/** What the hook knows about the client it runs for. Either value is enough to find its session. */
export interface ClientProcess {
  nativeSessionId?: string;
  hostPid?: number;
}

export interface EditCheck {
  /** Absolute path of the file about to change. */
  file: string;
  /** Where the client was started; its MCP server uses the same folder. */
  projectDir: string;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}

export type EditVerdict = { kind: 'pass' } | { kind: 'deny' | 'ask'; reason: string };

const PASS: EditVerdict = { kind: 'pass' };

function gitCheckoutOf(file: string): string | undefined {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

function isOutsideRepository(resource: string): boolean {
  return resource === '..' || resource.startsWith('../') || path.isAbsolute(resource);
}

/**
 * The open sessions of this client, the one to act for first. The session id changes on /clear while
 * the client's process stays the same; behind a wrapper such as `cmd /c` it is the other way round.
 */
function mySessions(store: RepoStore, me: ClientProcess): LocalSession[] {
  const open = store.runtime.rawSessions.listOpen(store.repo.repositoryId);
  const byProcess = open.filter((s) => s.hostPid !== undefined && s.hostPid === me.hostPid);
  const byId = open.filter((s) => s.nativeSessionId !== undefined && s.nativeSessionId === me.nativeSessionId);
  return [...new Set([...byProcess, ...byId])];
}

function verdictOf(conflicts: DetectedConflict[]): EditVerdict {
  const worst = conflicts[0]; // evaluate() sorts by severity
  if (worst?.action === 'block') {
    const { expiresAt } = worst.claim;
    const until = expiresAt === undefined ? '' : `, until ${new Date(expiresAt).toISOString()} at the latest if it goes idle`;
    return {
      kind: 'deny',
      reason:
        `BLOCKED: ${worst.message}${until}. Do not change ${worst.myResource} in any other way either, such as a shell command. ` +
        'Work on something else, or tell the developer.',
    };
  }
  if (worst?.action === 'confirm') {
    return { kind: 'ask', reason: `${worst.message}. Change ${worst.myResource} anyway?` };
  }
  return PASS;
}

function checkInStore(store: RepoStore, resource: string, me: ClientProcess, now: number): EditVerdict {
  const { repo, runtime } = store;
  const mine = mySessions(store, me);
  const isMine = (claim: { sessionId: string }): boolean => mine.some((s) => s.id === claim.sessionId);
  const engine = new ConflictEngine(runtime.leases, runtime.objects);
  const evaluate = (): EditVerdict =>
    verdictOf(engine.evaluate(repo.repositoryId, mine[0]?.id ?? '', [resource], now).filter((c) => !isMine(c.claim)));

  const verdict = evaluate();
  const session = mine[0];
  // Without a running MCP server there is no session to hold the file for, or to free it at the end.
  if (verdict.kind !== 'pass' || session === undefined) return verdict;

  const identity = identityFromSession(session, repo.branch);
  const attempt = runtime.leases.acquire(
    {
      repositoryId: repo.repositoryId,
      resource,
      sessionId: session.id,
      agentId: identity.agentId,
      holderLabel: identity.label,
      reason: 'editing',
      ...(identity.branch !== undefined ? { branch: identity.branch } : {}),
      ttlMs: LEASE_DEFAULT_TTL_MS,
      now,
      source: 'hook',
    },
    (others) => leaseBlockers(resource, others.filter((lease) => !isMine(lease)), false),
  );
  // Another agent took the file since the check above.
  if (!attempt.granted) return evaluate();

  if (!attempt.renewed) {
    new ContextWriter(runtime, repo, identity, session.capsuleId).write('lease.acquired', {
      kind: 'lease',
      leaseId: attempt.lease.id,
      resource,
      scope: 'resource',
      operation: 'acquired',
    });
  }
  return PASS;
}

/** May this client change this file now? When nothing is in the way, its session holds the file from here on. */
export function checkEdit(input: EditCheck): EditVerdict {
  const { file, projectDir, me, env, now } = input;
  // The checkout the file is in, so that a file in a worktree has the same name as in the main checkout.
  const repo = resolveRepoIdentity(gitCheckoutOf(file) ?? projectDir, env);
  const resource = resolveResource(file, repo.rootPath);
  if (isOutsideRepository(resource)) return PASS;

  const store = openExistingRepoStore(repo, env);
  if (store === undefined) return PASS;
  try {
    return checkInStore(store, resource, me, now);
  } finally {
    store.runtime.db.close();
  }
}
