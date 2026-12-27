import type { LocalCapsule, LocalSession } from '@context-workspace/database';
import { identityFromSession, nativeSessionId, resolveAgentIdentity } from './agent-identity.js';
import type { AgentIdentity } from './agent-identity.js';
import { isGone } from './agents-at-work.js';
import { ContextWriter } from './context-writer.js';
import { relativeOf } from './process-tree.js';
import type { RepoStore } from './repo-store.js';
import { processName, thisProcess } from './server-process.js';

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined;
}

const ANTIGRAVITY = 'antigravity';

export interface AgentSession {
  identity: AgentIdentity;
  session: LocalSession;
  capsuleId: string;
}

interface Client {
  clientName?: string;
  env: NodeJS.ProcessEnv;
  /** The program of the agent. */
  hostPid: number;
}

/**
 * Antigravity uses one server for all its chats and projects, so all its chats count as one agent, with one session in
 * each project. That server learns of a project only from a tool call, so a hook may come first and open the session.
 * It lasts as long as the program, whatever becomes of the server.
 */
export function isOfProgram(session: LocalSession): boolean {
  return identityFromSession(session).agentKind === ANTIGRAVITY;
}

/** The program may start its server and its hooks from two processes. Asked only when another one is at work here. */
function sessionOfProgram({ repo, runtime }: RepoStore, agentKind: string, hostPid: number): LocalSession | undefined {
  const running = runtime.rawSessions.listOpen(repo.repositoryId).filter((session) => identityFromSession(session).agentKind === agentKind && !isGone(session));
  const own = running.find((session) => session.hostPid === hostPid);
  if (own !== undefined || running.length === 0) return own;
  const relative = relativeOf(hostPid, running.flatMap((session) => session.hostPid ?? []));
  return running.find((session) => relative !== undefined && session.hostPid === relative);
}

/** Opens a session for this client in this repository, or finds the one that its program has here already. */
export function openAgentSession(store: RepoStore, input: Client): AgentSession {
  const { repo, runtime } = store;
  const { env, hostPid } = input;
  const identityInput = {
    ...(input.clientName !== undefined ? { clientName: input.clientName } : {}),
    env,
    ...(repo.branch !== undefined ? { branch: repo.branch } : {}),
  };
  // agentId does not depend on the session id, so a provisional identity gives the session row its agent.
  const provisional = resolveAgentIdentity({ ...identityInput, sessionId: 'pending' });

  // An agent killed before this one came is no news to it.
  runtime.rawSessions.endKilled(repo.repositoryId, Date.now());
  const isShared = provisional.agentKind === ANTIGRAVITY;
  const known = isShared ? sessionOfProgram(store, provisional.agentKind, hostPid) : undefined;
  const { session, capsule, isNew } = runtime.db.db
    .transaction((): { session: LocalSession; capsule: LocalCapsule; isNew: boolean } => {
      // The hook and the server may come at the same moment.
      const isOwn = (other: LocalSession): boolean => other.id === known?.id || (other.hostPid === hostPid && identityFromSession(other).agentKind === provisional.agentKind);
      const open = isShared ? runtime.rawSessions.listOpen(repo.repositoryId).find(isOwn) : undefined;
      if (open !== undefined) return { ...runtime.sessions.open({ ...open, existingSessionId: open.id }), isNew: false };
      const capsule = runtime.capsules.create({
        repositoryId: repo.repositoryId,
        name: nonEmpty(env['CONTEXT_CAPSULE_NAME']) ?? `${provisional.agentKind} ${new Date().toISOString().slice(0, 16)}`,
      });
      // An edit hook runs in its own process and finds this session by the client's own id or its process.
      const nativeId = nativeSessionId(input.clientName, env);
      const opened = runtime.sessions.open({
        capsuleId: capsule.id,
        userId: provisional.userId,
        deviceId: provisional.deviceId,
        agentId: provisional.agentId,
        hostPid,
        serverProcess: isShared ? processName(hostPid) : thisProcess(),
        folder: repo.rootPath,
        ...(nativeId !== undefined ? { nativeSessionId: nativeId } : {}),
      });
      return { ...opened, isNew: true };
    })
    .immediate();

  // The identity's session id must be the id of the session row. One that was found keeps the name others know it by.
  const identity = isNew ? resolveAgentIdentity({ ...identityInput, sessionId: session.id }) : identityFromSession(session, repo.branch);
  if (isNew) new ContextWriter(runtime, repo, identity, capsule.id).write('session.started', { kind: 'session.started', capsuleName: capsule.name });
  return { identity, session, capsuleId: capsule.id };
}
