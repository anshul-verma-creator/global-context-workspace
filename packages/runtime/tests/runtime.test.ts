import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { LocalDb, RepositoriesStore, CapsulesStore, SessionsStore, EventsStore } from '@context-workspace/database';
import { SessionManager } from '../src/session-manager.js';
import { EventLoop } from '../src/event-loop.js';
import type { ContextEvent } from '@context-workspace/protocol';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function makeTmpDb(): { db: LocalDb; tmpDir: string } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-runtime-test-'));
  const db = new LocalDb({ dbPath: path.join(tmpDir, 'test.db') });
  return { db, tmpDir };
}

function makeEvent(overrides: Partial<ContextEvent> = {}): ContextEvent {
  const id = Math.random().toString(36).slice(2);
  return {
    eventId: `evt-${id}`,
    protocolVersion: '1.0.0',
    type: 'agent.session.started',
    source: 'agent',
    visibility: 'repository',
    repositoryId: 'repo_1',
    agentId: 'agent_a',
    workspaceId: 'ws_1',
    userId: 'user_1',
    deviceId: 'device_1',
    clientSequence: 1,
    timestamp: Date.now(),
    payload: { note: `event-${id}` },
    ...overrides,
  };
}

describe('SessionManager', () => {
  let db: LocalDb;
  let tmpDir: string;
  let sessionStore: SessionsStore;
  let capsuleStore: CapsulesStore;
  let manager: SessionManager;
  let capsuleId: string;

  beforeEach(() => {
    ({ db, tmpDir } = makeTmpDb());
    const repoStore = new RepositoriesStore(db.db);
    repoStore.create({ workspaceId: 'ws_1', rootPath: '/proj', name: 'proj', id: 'repo_1' });
    capsuleStore = new CapsulesStore(db.db);
    const capsule = capsuleStore.create({ repositoryId: 'repo_1', name: 'test-capsule' });
    capsuleId = capsule.id;
    sessionStore = new SessionsStore(db.db);
    manager = new SessionManager(sessionStore, capsuleStore);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('creates a new session and returns RuntimeSession', () => {
    const rts = manager.open({
      capsuleId,
      userId: 'user_1',
      deviceId: 'device_1',
      agentId: 'agent_a',
    });

    expect(rts.isActive).toBe(true);
    expect(rts.session.capsuleId).toBe(capsuleId);
    expect(rts.capsule.id).toBe(capsuleId);
  });

  it('closes a session', () => {
    const rts = manager.open({ capsuleId, userId: 'u', deviceId: 'd' });
    const id = rts.session.id;

    manager.close(id);

    expect(rts.isActive).toBe(false);
    expect(sessionStore.requireById(id).status).toBe('ended');
  });

  it('attaches to an existing session by ID', () => {
    const rts1 = manager.open({ capsuleId, userId: 'u', deviceId: 'd' });
    // Simulate a new process re-attaching
    const manager2 = new SessionManager(sessionStore, capsuleStore);
    const rts2 = manager2.open({ capsuleId, userId: 'u', deviceId: 'd', existingSessionId: rts1.session.id });

    expect(rts2.session.id).toBe(rts1.session.id);
    expect(rts2.isActive).toBe(true);
  });

  it('throws when attaching to non-existent session', () => {
    expect(() =>
      manager.open({ capsuleId, userId: 'u', deviceId: 'd', existingSessionId: 'does-not-exist' }),
    ).toThrow();
  });
});

describe('EventLoop', () => {
  let db: LocalDb;
  let tmpDir: string;
  let eventStore: EventsStore;
  let loop: EventLoop;

  beforeEach(() => {
    ({ db, tmpDir } = makeTmpDb());
    const repoStore = new RepositoriesStore(db.db);
    repoStore.create({ workspaceId: 'ws_1', rootPath: '/proj', name: 'proj', id: 'repo_1' });
    eventStore = new EventsStore(db.db);
    loop = new EventLoop(eventStore);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('stores an event', () => {
    const event = makeEvent();
    const result = loop.processEvent(event);

    expect(result.stored).toBe(true);
    expect(result.action).toBe('allow');

    expect(eventStore.getById(event.eventId)).toBeDefined();
  });

  it('drops a duplicate event (same eventId)', () => {
    const event = makeEvent();
    loop.processEvent(event);

    // Second call with same event ID
    const result = loop.processEvent(event);
    expect(result.stored).toBe(false);
    expect(result.action).toBe('duplicate');
  });
});
