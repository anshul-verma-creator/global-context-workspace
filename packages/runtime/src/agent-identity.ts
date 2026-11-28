import os from 'node:os';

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

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined;
}

export function resolveAgentIdentity(input: {
  clientName?: string;
  env: NodeJS.ProcessEnv;
  sessionId: string;
  branch?: string;
}): AgentIdentity {
  const { env, sessionId } = input;
  const rawKind = nonEmpty(env['CONTEXT_AGENT_KIND']) ?? nonEmpty(input.clientName) ?? 'unknown-agent';
  const agentKind = slug(rawKind) || 'unknown-agent';
  const userId = nonEmpty(env['CONTEXT_USER']) ?? os.userInfo().username;
  const deviceId = nonEmpty(env['CONTEXT_DEVICE']) ?? os.hostname();

  const identity: AgentIdentity = {
    agentKind,
    agentId: `${agentKind}:${userId}@${deviceId}`,
    sessionId,
    userId,
    deviceId,
    label: `${agentKind} (${userId}) #${sessionId.slice(0, 4)}`,
  };
  if (input.branch !== undefined) identity.branch = input.branch;
  return identity;
}
