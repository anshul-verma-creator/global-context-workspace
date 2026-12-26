import { describe, it, expect } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { resourceKey } from '@context-workspace/shared';
import { CapsulesStore } from '../src/capsules-store.js';
import { LocalDb } from '../src/local-db.js';
import { RepositoriesStore } from '../src/repositories-store.js';
import { SessionsStore } from '../src/sessions-store.js';
import {
  LeasesStore,
  LEASE_MIN_TTL_MS,
  LEASE_MAX_TTL_MS,
  type LeaseRequest,
  type LocalLease,
} from '../src/leases-store.js';

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-lease-test-')), 'test.db');
}
function open(): LocalDb {
  return new LocalDb({ dbPath: tmpFile() });
}
function req(over: Partial<LeaseRequest> = {}): LeaseRequest {
  return {
    repositoryId: 'r1',
    resource: 'src/a.ts',
    sessionId: 's1',
    agentId: 'a1',
    holderLabel: 'A',
    ttlMs: 60_000,
    now: 1_000,
    ...over,
  };
}
const sameKey = (r: LeaseRequest) => (others: LocalLease[]) =>
  others.filter((l) => l.resourceKey === resourceKey(r.resource));

it('listHeldSince names who held what, also after the lease has ended, by the last time it was asked for', () => {
  const db = open();
  const s = new LeasesStore(db.db);
  s.acquire(req({ resource: 'old', now: 1_000 }), () => []);
  s.acquire(req({ resource: 'a', now: 1_000 }), () => []);
  s.acquire(req({ resource: 'a', now: 5_000 }), () => []);
  s.release('r1', 's1', 6_000);
  s.acquire(req({ resource: 'a', sessionId: 's2', now: 7_000 }), () => []);
  const held = s.listHeldSince('r1', 2_000).sort((x, y) => x.at - y.at);
  expect(held).toEqual([
    { sessionId: 's1', resource: 'a', at: 5_000 },
    { sessionId: 's2', resource: 'a', at: 7_000 },
  ]);
  db.close();
});

describe('LeasesStore and killed agents', () => {
  function sessions(): { db: LocalDb; add: (id: string, serverProcess?: string) => void } {
    const db = open();
    new RepositoriesStore(db.db).create({ id: 'r1', workspaceId: 'w', rootPath: '/r', name: 'r' });
    const capsule = new CapsulesStore(db.db).create({ repositoryId: 'r1', name: 'c' });
    const add = (id: string, serverProcess?: string): void => {
      new SessionsStore(db.db).create({ id, capsuleId: capsule.id, userId: 'u', deviceId: 'd', ...(serverProcess !== undefined ? { serverProcess } : {}) });
    };
    return { db, add };
  }

  it('frees the files of a session whose server has ended, and only those', () => {
    const { db, add } = sessions();
    add('killed', 'gone');
    add('working', 'here');
    add('older version');
    const s = new LeasesStore(db.db, (server) => server === 'gone');
    for (const [sessionId, resource] of [['killed', 'a'], ['killed', 'b'], ['working', 'c'], ['older version', 'd']] as const) {
      // Granted while nobody looks whether the server is there.
      new LeasesStore(db.db).acquire(req({ sessionId, resource }), () => []);
    }
    const mine = req({ sessionId: 'me', resource: 'a' });
    expect(s.acquire(mine, sameKey(mine)).granted).toBe(true);
    expect(s.listActive('r1', 1_000).map((l) => l.resource).sort()).toEqual(['a', 'c', 'd']);
    for (const resource of ['c', 'd']) {
      const held = req({ sessionId: 'me', resource });
      expect(s.acquire(held, sameKey(held)).granted).toBe(false);
    }
    db.close();
  });
});

describe('LeasesStore', () => {
  it('grants, then blocks another session on the same key', () => {
    const s = new LeasesStore(open().db);
    expect(s.acquire(req(), sameKey(req())).granted).toBe(true);
    const b = req({ sessionId: 's2', holderLabel: 'B' });
    const out = s.acquire(b, sameKey(b));
    expect(out.granted).toBe(false);
    if (!out.granted) expect(out.blockers.map((l) => l.sessionId)).toEqual(['s1']);
  });
  it('the same session re-acquiring renews instead of duplicating', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req(), sameKey(req()));
    const again = s.acquire(req({ now: 5_000 }), sameKey(req()));
    expect(again).toMatchObject({ granted: true, renewed: true });
    expect(s.listActive('r1', 5_000)).toHaveLength(1);
    expect(s.listActive('r1', 5_000)[0]!.expiresAt).toBe(65_000);
  });
  it('expired lease is not a blocker', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req(), sameKey(req())); // expires at 61_000
    const b = req({ sessionId: 's2', now: 61_001 });
    expect(s.acquire(b, sameKey(b)).granted).toBe(true);
  });
  it('clamps ttl to the allowed range', () => {
    const s = new LeasesStore(open().db);
    const out = s.acquire(req({ ttlMs: 1 }), () => []);
    expect(out.granted).toBe(true);
    if (out.granted) expect(out.lease.expiresAt).toBe(1_000 + LEASE_MIN_TTL_MS);
    const big = s.acquire(req({ resource: 'b.ts', ttlMs: 9e9 }), () => []);
    expect(big.granted).toBe(true);
    if (big.granted) expect(big.lease.expiresAt).toBe(1_000 + LEASE_MAX_TTL_MS);
  });
  it("release only touches the caller's leases", () => {
    const s = new LeasesStore(open().db);
    s.acquire(req(), () => []);
    expect(s.release('r1', 's2', 2_000)).toHaveLength(0);
    expect(s.release('r1', 's1', 2_000)).toHaveLength(1);
    expect(s.listActive('r1', 2_000)).toHaveLength(0);
  });
  it('release with a resource releases only that resource', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req(), () => []);
    s.acquire(req({ resource: 'b.ts' }), () => []);
    expect(s.release('r1', 's1', 2_000, 'SRC/A.ts')).toHaveLength(1);
    expect(s.listActive('r1', 2_000).map((l) => l.resource)).toEqual(['b.ts']);
  });
  it('touchSession extends every active lease of that session by its own ttl', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req(), () => []);
    s.acquire(req({ resource: 'b.ts', ttlMs: 20_000 }), () => []);
    expect(s.touchSession('r1', 's1', 30_000)).toBe(2);
    expect(s.listActive('r1', 30_000).map((l) => l.expiresAt).sort()).toEqual([50_000, 90_000]);
  });
  it('leases are scoped to their repository', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req(), () => []);
    expect(s.listActive('r2', 1_000)).toHaveLength(0);
  });
  it('two connections race: exactly one wins', () => {
    const file = tmpFile();
    const a = new LeasesStore(new LocalDb({ dbPath: file }).db);
    const b = new LeasesStore(new LocalDb({ dbPath: file }).db);
    let wins = 0;
    for (let i = 0; i < 50; i++) {
      const r = `f${i}.ts`;
      const ra = req({ resource: r, sessionId: 'sa' });
      const rb = req({ resource: r, sessionId: 'sb' });
      if (a.acquire(ra, sameKey(ra)).granted) wins++;
      if (b.acquire(rb, sameKey(rb)).granted) wins++;
    }
    expect(wins).toBe(50);
  });
});

describe('LeasesStore, who took the lease', () => {
  const none = (): LocalLease[] => [];

  it('a lease is the agent\'s unless a hook took it', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req({ resource: 'a.ts' }), none);
    s.acquire(req({ resource: 'b.ts', source: 'hook' }), none);
    expect(s.listActive('r1', 2_000).map((l) => l.source)).toEqual(['agent', 'hook']);
  });

  it('a hook renewing an agent lease neither shortens nor takes it over', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req({ ttlMs: 3_600_000 }), none);
    const out = s.acquire(req({ ttlMs: 900_000, now: 10_000, source: 'hook' }), none);
    expect(out).toMatchObject({
      granted: true,
      renewed: true,
      lease: { source: 'agent', ttlMs: 3_600_000, expiresAt: 3_610_000 },
    });
  });

  it('an agent asking for a file its hook claimed gets an ordinary lease', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req({ ttlMs: 900_000, source: 'hook' }), none);
    const out = s.acquire(req({ ttlMs: 60_000, now: 10_000 }), none);
    expect(out).toMatchObject({ granted: true, lease: { source: 'agent', ttlMs: 60_000, expiresAt: 70_000 } });
  });

  it('touchSession leaves hook claims to run out', () => {
    const s = new LeasesStore(open().db);
    s.acquire(req({ resource: 'a.ts' }), none);
    s.acquire(req({ resource: 'b.ts', source: 'hook' }), none);
    expect(s.touchSession('r1', 's1', 31_000)).toBe(1);
    expect(s.listActive('r1', 61_000).map((l) => l.resource)).toEqual(['a.ts']);
  });
});
