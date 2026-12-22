import { describe, expect, it } from 'vitest';
import type { LocalLease } from '@context-workspace/database';
import { leaseBlockers } from '../src/lease-rules.js';

function lease(resource: string): LocalLease {
  return {
    id: resource,
    repositoryId: 'r',
    resource,
    resourceKey: resource,
    sessionId: 's',
    agentId: 'a',
    holderLabel: 'A',
    grantedAt: 0,
    expiresAt: 1,
    ttlMs: 1,
    status: 'active',
    source: 'agent',
  };
}

describe('leaseBlockers', () => {
  const others = ['src/a.ts', 'src', 'src/a.ts#pay', 'src/b.ts'].map(lease);

  it('stops on the same file, its folder and a part of it', () => {
    expect(leaseBlockers('src/a.ts', others, false).map((l) => l.resource)).toEqual(['src/a.ts', 'src', 'src/a.ts#pay']);
  });

  it('stops only on the same file once the developer has confirmed', () => {
    expect(leaseBlockers('src/a.ts', others, true).map((l) => l.resource)).toEqual(['src/a.ts']);
  });
});
