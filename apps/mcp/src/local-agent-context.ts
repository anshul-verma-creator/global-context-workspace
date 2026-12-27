import fs from 'node:fs';
import path from 'node:path';
import {
  ContextWriter,
  conflictEngine,
  isOfProgram,
  isRunning,
  openAgentSession,
  openRepoStore,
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
    const { identity, session, capsuleId } = openAgentSession(
      { repo, dbPath, runtime },
      { env, hostPid: process.ppid, ...(input.clientName !== undefined ? { clientName: input.clientName } : {}) },
    );

    const writer = new ContextWriter(runtime, repo, identity, capsuleId);
    const conflicts = conflictEngine(runtime);
    const notices = new NoticeBoard(runtime, conflicts, repo, identity, session.startedAt);

    const leaseWatch = new LeaseWatch(runtime, repo.repositoryId, identity.sessionId);

    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      // Its chats go on without this server, and their hooks use the session.
      if (isOfProgram(session) && isRunning(process.ppid)) {
        runtime.stop();
        return;
      }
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

    return { repo, identity, runtime, capsuleId, writer, conflicts, notices, leaseWatch, close };
  } catch (err) {
    runtime.stop();
    throw err;
  }
}
