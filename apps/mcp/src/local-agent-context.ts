import fs from 'node:fs';
import path from 'node:path';
import {
  ConflictEngine,
  ContextRuntime,
  ContextWriter,
  repoStorageDir,
  resolveAgentIdentity,
  resolveContextHome,
  resolveRepoIdentity,
} from '@context-workspace/runtime';
import type { AgentIdentity, RepoIdentity } from '@context-workspace/runtime';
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

function readRootPaths(metaPath: string): string[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      const paths = (parsed as Record<string, unknown>)['rootPaths'];
      if (Array.isArray(paths)) return paths.filter((p): p is string => typeof p === 'string');
    }
  } catch {
    // missing or malformed: start again
  }
  return [];
}

/** Best effort: the file only helps a human find which repository a storage directory belongs to. */
function writeRepoMeta(dir: string, repo: RepoIdentity): void {
  try {
    const metaPath = path.join(dir, 'repo.meta');
    const rootPaths = [...new Set([...readRootPaths(metaPath), repo.rootPath])];
    const meta = {
      repositoryId: repo.repositoryId,
      remoteUrl: repo.remoteUrl ?? null,
      rootPaths,
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  } catch {
    // never fail startup over a convenience file
  }
}

function ensureRepositoryRow(runtime: ContextRuntime, repo: RepoIdentity): void {
  if (runtime.repositories.getById(repo.repositoryId) !== undefined) return;
  try {
    runtime.repositories.create({
      id: repo.repositoryId,
      workspaceId: 'local',
      rootPath: repo.rootPath,
      name: path.basename(repo.rootPath) || repo.repositoryId,
      ...(repo.remoteUrl !== undefined ? { remoteUrl: repo.remoteUrl } : {}),
    });
  } catch (err) {
    // Another agent process started at the same moment and created the row first.
    if (runtime.repositories.getById(repo.repositoryId) === undefined) throw err;
  }
}

export function openLocalAgentContext(input: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  clientName?: string;
}): LocalAgentContext {
  const { cwd, env } = input;
  const repo = resolveRepoIdentity(cwd, env);

  const configuredDb = nonEmpty(env['CONTEXT_DB_PATH']);
  const dbPath =
    configuredDb ?? path.join(repoStorageDir(resolveContextHome(env), repo.repositoryId), 'local.db');
  const storageDir = path.dirname(dbPath);
  fs.mkdirSync(storageDir, { recursive: true });
  writeRepoMeta(storageDir, repo);

  const legacyStore = path.join(repo.rootPath, '.context', 'context.db');
  if (fs.existsSync(legacyStore)) {
    process.stderr.write(`[MCP] ignoring unused legacy store ${legacyStore}; shared context now lives in ${dbPath}\n`);
  }

  const runtime = new ContextRuntime({ dbPath });
  runtime.start();

  try {
    ensureRepositoryRow(runtime, repo);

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

    const opened = runtime.sessions.open({
      capsuleId: capsule.id,
      userId: provisional.userId,
      deviceId: provisional.deviceId,
      agentId: provisional.agentId,
    });
    // The identity's session id must be the id of the session row.
    const identity = resolveAgentIdentity({ ...identityInput, sessionId: opened.session.id });

    const writer = new ContextWriter(runtime, repo, identity, capsule.id);
    const conflicts = new ConflictEngine(runtime.leases, runtime.objects);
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
        // Leases that could not be released expire on their own TTL; the runtime must still stop.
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
