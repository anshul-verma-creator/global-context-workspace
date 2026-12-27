import fs from 'node:fs';
import path from 'node:path';
import {
  ContextWriter,
  conflictEngine,
  identityFromSession,
  isUserFolder,
  leaseBlockers,
  noteWait,
  openExistingRepoStore,
  resolveRepoIdentity,
  resolveResource,
  stopAtUnfinished,
} from '@context-workspace/runtime';
import type { DetectedConflict, RepoStore } from '@context-workspace/runtime';
import { LEASE_DEFAULT_TTL_MS } from '@context-workspace/database';
import { mySessions } from './client-sessions.js';
import type { ClientProcess } from './client-sessions.js';

export interface EditCheck {
  /** Absolute paths of the files about to change. One patch may change several. */
  files: string[];
  /** Where the client was started; its MCP server uses the same folder. */
  projectDir: string;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}

export type EditVerdict = { kind: 'pass' } | { kind: 'deny' | 'ask'; reason: string };
export type Refusal = Exclude<EditVerdict, { kind: 'pass' }>;

const PASS: EditVerdict = { kind: 'pass' };

export function gitCheckoutOf(file: string): string | undefined {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git')) && !isUserFolder(dir)) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

function isOutsideRepository(resource: string): boolean {
  return resource === '..' || resource.startsWith('../') || path.isAbsolute(resource);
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

/** Whether another agent is in the way of this change. */
function conflictsIn({ repo, runtime }: RepoStore, resource: string, mine: string[], now: number): EditVerdict {
  const conflicts = conflictEngine(runtime).evaluate(repo.repositoryId, mine[0] ?? '', [resource], now);
  return verdictOf(conflicts.filter(({ claim }) => !mine.includes(claim.sessionId)));
}

/** Holds one file for this client's session, unless another agent is in the way. */
export function holdInStore(store: RepoStore, resource: string, me: ClientProcess, now: number): EditVerdict {
  const { repo, runtime } = store;
  const sessions = mySessions(store, me);
  const mine = sessions.map((session) => session.id);
  const verdict = conflictsIn(store, resource, mine, now);
  const session = sessions[0];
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
    (others) => leaseBlockers(resource, others.filter((lease) => !mine.includes(lease.sessionId)), false),
  );
  // Another agent took the file since the check above.
  if (!attempt.granted) return conflictsIn(store, resource, mine, now);

  runtime.rawSessions.noteActivity(session.id, now);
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

/** Once for each unfinished work: the file is a part of it, and this agent has not held it yet. */
function unfinishedIn(store: RepoStore, resource: string, me: ClientProcess, now: number): EditVerdict {
  const { repo, runtime } = store;
  const mine = mySessions(store, me).map((session) => session.id);
  const isHeld = runtime.leases.listActive(repo.repositoryId, now).some((lease) => lease.resource === resource && mine.includes(lease.sessionId));
  if (isHeld) return PASS;
  const reason = stopAtUnfinished(runtime, { repositoryId: repo.repositoryId, mine, nativeSessionId: me.nativeSessionId, folder: repo.rootPath, now }, resource);
  return reason === undefined ? PASS : { kind: 'deny', reason };
}

/** A refusal before a question to the developer. */
function worst(verdicts: EditVerdict[]): Refusal | undefined {
  const refused = verdicts.filter((verdict): verdict is Refusal => verdict.kind !== 'pass');
  return refused.find((verdict) => verdict.kind === 'deny') ?? refused[0];
}

/**
 * May this client change these files now? When nothing is in the way, its session holds them from here on. They are
 * refused as a whole, and then none of them is held.
 */
export function checkEdits({ files, projectDir, me, env, now }: EditCheck): Refusal | undefined {
  const stores = new Map<string, RepoStore | undefined>();
  try {
    const parts = files.flatMap((file) => {
      // The checkout the file is in, so that a file in a worktree has the same name as in the main checkout.
      const checkout = gitCheckoutOf(file) ?? projectDir;
      const store = stores.has(checkout) ? stores.get(checkout) : openExistingRepoStore(resolveRepoIdentity(checkout, env), env);
      stores.set(checkout, store);
      if (store === undefined) return [];
      const resource = resolveResource(file, store.repo.rootPath);
      return isOutsideRepository(resource) ? [] : [{ store, resource }];
    });
    const inTheWay = worst(parts.map(({ store, resource }) => conflictsIn(store, resource, mySessions(store, me).map((session) => session.id), now)));
    if (inTheWay !== undefined) {
      for (const { store } of parts.slice(0, 1)) for (const { id } of mySessions(store, me)) noteWait(store.runtime, id, now);
      return inTheWay;
    }
    // One after the other: what is not said now is said with the next try.
    for (const { store, resource } of parts) {
      const verdict = unfinishedIn(store, resource, me, now);
      if (verdict.kind !== 'pass') return verdict;
    }
    return worst(parts.map(({ store, resource }) => holdInStore(store, resource, me, now)));
  } finally {
    for (const store of stores.values()) store?.runtime.db.close();
  }
}
