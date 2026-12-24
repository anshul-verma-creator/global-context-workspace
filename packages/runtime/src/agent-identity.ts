import os from 'node:os';
import type { LocalSession } from '@context-workspace/database';

export interface AgentIdentity {
  /** Slug: 'claude-code', 'cursor', 'unknown-agent'. */
  agentKind: string;
  /** `${agentKind}:${userId}@${deviceId}` */
  agentId: string;
  /** One per server process. */
  sessionId: string;
  userId: string;
  deviceId: string;
  /** `${agentKind} (${userId}) #${sessionId.slice(0, 4)}` */
  label: string;
  branch?: string;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Clients that do not call themselves what people call them. */
const KNOWN_AS: Record<string, string> = {
  'antigravity-client': 'antigravity',
  'visual-studio-code': 'vscode',
  'visual-studio-code-insiders': 'vscode',
  'vscode-agent-host': 'vscode',
};

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined;
}

function labelFor(agentKind: string, userId: string, sessionId: string): string {
  return `${agentKind} (${userId}) #${sessionId.slice(0, 4)}`;
}

export function resolveAgentIdentity(input: {
  clientName?: string;
  env: NodeJS.ProcessEnv;
  sessionId: string;
  branch?: string;
}): AgentIdentity {
  const { env, sessionId } = input;
  const rawKind = nonEmpty(env['CONTEXT_AGENT_KIND']) ?? nonEmpty(input.clientName) ?? 'unknown-agent';
  const kind = slug(rawKind) || 'unknown-agent';
  const agentKind = KNOWN_AS[kind] ?? kind;
  const userId = nonEmpty(env['CONTEXT_USER']) ?? os.userInfo().username;
  const deviceId = nonEmpty(env['CONTEXT_DEVICE']) ?? os.hostname();

  const identity: AgentIdentity = {
    agentKind,
    agentId: `${agentKind}:${userId}@${deviceId}`,
    sessionId,
    userId,
    deviceId,
    label: labelFor(agentKind, userId, sessionId),
  };
  if (input.branch !== undefined) identity.branch = input.branch;
  return identity;
}

/** The identity a stored session was opened with, for another process that acts for that session. */
export function identityFromSession(session: LocalSession, branch?: string): AgentIdentity {
  const agentKind = session.agentId?.split(':')[0] ?? 'unknown-agent';
  return {
    agentKind,
    agentId: session.agentId ?? `${agentKind}:${session.userId}@${session.deviceId}`,
    sessionId: session.id,
    userId: session.userId,
    deviceId: session.deviceId,
    label: labelFor(agentKind, session.userId, session.id),
    ...(branch !== undefined ? { branch } : {}),
  };
}

/**
 * The client's own id for this session, if it has one we can trust. Any program started from a
 * Claude Code shell inherits CLAUDE_CODE_SESSION_ID, so it only counts when the client is Claude Code.
 * The same goes for VS Code, where every chat has an id of its own.
 */
export function nativeSessionId(clientName: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
  if (clientName === 'claude-code') return nonEmpty(env['CLAUDE_CODE_SESSION_ID']);
  if (clientName === 'vscode-agent-host') return nonEmpty(env['COPILOT_AGENT_SESSION_ID']);
  return undefined;
}
