import { describe, it, expect } from 'vitest';
import { resolveAgentIdentity } from '../src/agent-identity.js';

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
