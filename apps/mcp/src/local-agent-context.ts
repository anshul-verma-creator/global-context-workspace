import fs from 'node:fs';
import path from 'node:path';
import {
  ContextWriter,
  conflictEngine,
  nativeSessionId,
  openRepoStore,
  resolveAgentIdentity,
  thisProcess,
} from '@context-workspace/runtime';
import type { AgentIdentity, ConflictEngine, ContextRuntime, RepoIdentity } from '@context-workspace/runtime';
import { LeaseWatch } from './lease-watch.js';
import { NoticeBoard } from './notices.js';

export interface LocalAgentContext {
  repo: RepoIdentity;
  identity: AgentIdentity;
  runtime: ContextRuntime;
  capsuleId: string;
  writer: ContextWriter;
  conflicts: ConflictEngine;
  notices: NoticeBoard;
  leaseWatch: LeaseWatch;
  /** Release my leases, write session.ended, close the session, stop the runtime. */
  close(): void;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined;
}

export function openLocalAgentContext(input: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  clientName?: string;
}): LocalAgentContext {
  const { cwd, env } = input;
  const { repo, dbPath, runtime } = openRepoStore({ cwd, env });

  const legacyStore = path.join(repo.rootPath, '.context', 'context.db');
  if (fs.existsSync(legacyStore)) {
    process.stderr.write(`[MCP] ignoring unused legacy store ${legacyStore}; shared context now lives in ${dbPath}\n`);
  }

  runtime.start();

  try {
    // An agent killed before this one came is no news to it.
    runtime.rawSessions.endKilled(repo.repositoryId, Date.now());

    const identityInput = {
      ...(input.clientName !== undefined ? { clientName: input.clientName } : {}),
      env,
      ...(repo.branch !== undefined ? { branch: repo.branch } : {}),
    };
    // agentId does not depend on the session id, so a provisional identity gives the session row its agent.
    const provisional = resolveAgentIdentity({ ...identityInput, sessionId: 'pending' });

    const capsuleName =
      nonEmpty(env['CONTEXT_CAPSULE_NAME']) ?? `${provisional.agentKind} ${new Date().toISOString().slice(0, 16)}`;
    const capsule = runtime.capsules.create({ repositoryId: repo.repositoryId, name: capsuleName });

    // An edit hook runs in its own process and finds this session by these two values.
    const nativeId = nativeSessionId(input.clientName, env);
    const opened = runtime.sessions.open({
      capsuleId: capsule.id,
      userId: provisional.userId,
      deviceId: provisional.deviceId,
      agentId: provisional.agentId,
      hostPid: process.ppid,
      serverProcess: thisProcess(),
      folder: repo.rootPath,
      ...(nativeId !== undefined ? { nativeSessionId: nativeId } : {}),
    });
    // The identity's session id must be the id of the session row.
    const identity = resolveAgentIdentity({ ...identityInput, sessionId: opened.session.id });

    const writer = new ContextWriter(runtime, repo, identity, capsule.id);
    const conflicts = conflictEngine(runtime);
    const notices = new NoticeBoard(runtime, conflicts, repo, identity, opened.session.startedAt);

    const leaseWatch = new LeaseWatch(runtime, repo.repositoryId, identity.sessionId);

    writer.write('session.started', { kind: 'session.started', capsuleName });

    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      try {
        const released = runtime.leases.release(repo.repositoryId, identity.sessionId, Date.now());
        for (const lease of released) {
          writer.write('lease.released', {
            kind: 'lease',
            leaseId: lease.id,
            resource: lease.resource,
            scope: 'resource',
            operation: 'released',
          });
        }
        writer.write('session.ended', { kind: 'session.ended', reason: 'shutdown' });
        runtime.sessions.close(identity.sessionId);
      } catch (err) {
        // Leases that could not be released end once this process has; the runtime must still stop.
        process.stderr.write(`[MCP] shutdown did not complete cleanly: ${String(err)}\n`);
      } finally {
        runtime.stop();
      }
    };

    return { repo, identity, runtime, capsuleId: capsule.id, writer, conflicts, notices, leaseWatch, close };
  } catch (err) {
    runtime.stop();
    throw err;
  }
}
