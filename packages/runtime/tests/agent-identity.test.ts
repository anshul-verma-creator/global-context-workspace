import { describe, it, expect } from 'vitest';
import { identityFromSession, nativeSessionId, resolveAgentIdentity } from '../src/agent-identity.js';

describe('resolveAgentIdentity', () => {
  it('builds identity from client name and env', () => {
    const id = resolveAgentIdentity({
      clientName: 'Claude Code',
      env: { CONTEXT_USER: 'anshul', CONTEXT_DEVICE: 'lap1' },
      sessionId: 'abcd1234-0000',
      branch: 'main',
    });
    expect(id).toEqual({
      agentKind: 'claude-code',
      agentId: 'claude-code:anshul@lap1',
      sessionId: 'abcd1234-0000',
      userId: 'anshul',
      deviceId: 'lap1',
      label: 'claude-code (anshul) #abcd',
      branch: 'main',
    });
  });

  it('falls back to unknown-agent and OS values', () => {
    const id = resolveAgentIdentity({ env: {}, sessionId: 's1' });
    expect(id.agentKind).toBe('unknown-agent');
    expect(id.userId.length).toBeGreaterThan(0);
    expect(id.deviceId.length).toBeGreaterThan(0);
    expect('branch' in id).toBe(false);
  });

  it('env CONTEXT_AGENT_KIND overrides the client name', () => {
    expect(
      resolveAgentIdentity({ clientName: 'x', env: { CONTEXT_AGENT_KIND: 'Cursor' }, sessionId: 's' }).agentKind,
    ).toBe('cursor');
  });

  it('a name that slugs to nothing becomes unknown-agent', () => {
    expect(resolveAgentIdentity({ clientName: '***', env: {}, sessionId: 's' }).agentKind).toBe('unknown-agent');
  });
});

describe('nativeSessionId', () => {
  const env = { CLAUDE_CODE_SESSION_ID: 'abc' };

  it('is the Claude Code session when the client is Claude Code', () => {
    expect(nativeSessionId('claude-code', env)).toBe('abc');
  });

  it('is unknown for a client that only inherited the variable from a Claude Code shell', () => {
    expect(nativeSessionId('opencode', env)).toBeUndefined();
    expect(nativeSessionId(undefined, env)).toBeUndefined();
  });

  it('is the chat when the client is VS Code, and not for a client started from its terminal', () => {
    const chat = { COPILOT_AGENT_SESSION_ID: 'chat-1', CLAUDE_CODE_SESSION_ID: 'abc' };
    expect(nativeSessionId('vscode-agent-host', chat)).toBe('chat-1');
    expect(nativeSessionId('claude-code', chat)).toBe('abc');
    expect(nativeSessionId('cursor', chat)).toBeUndefined();
  });

  it('is unknown when the variable is missing or empty', () => {
    expect(nativeSessionId('claude-code', {})).toBeUndefined();
    expect(nativeSessionId('claude-code', { CLAUDE_CODE_SESSION_ID: '' })).toBeUndefined();
  });
});

describe('identityFromSession', () => {
  it('rebuilds the identity the session was opened with', () => {
    const original = resolveAgentIdentity({
      clientName: 'claude-code',
      env: { CONTEXT_USER: 'a:b', CONTEXT_DEVICE: 'lap1' },
      sessionId: 'abcd1234-0000',
      branch: 'main',
    });
    const { sessionId, agentId, userId, deviceId } = original;
    const session = { id: sessionId, agentId, userId, deviceId, capsuleId: 'c', status: 'active' as const, startedAt: 0 };
    expect(identityFromSession(session, 'main')).toEqual(original);
  });

  it.each([
    ['antigravity-client', 'antigravity'],
    ['vscode-agent-host', 'vscode'],
    ['Visual Studio Code', 'vscode'],
    ['some-other-client', 'some-other-client'],
  ])('knows %s as %s', (clientName, kind) => {
    expect(resolveAgentIdentity({ clientName, env: {}, sessionId: 's' }).agentKind).toBe(kind);
  });
});
