import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { endReplaced, isGone, openAgentSession, openRepoStore, runningProcesses } from '../src/index.js';
import type { ProcessInfo, RepoStore } from '../src/index.js';

const MINUTE = 60_000;
let tmp: string;
let store: RepoStore;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-session-'));
  store = openRepoStore({ cwd: tmp, env: { CONTEXT_HOME: path.join(tmp, 'home') } });
});
afterEach(() => {
  store.runtime.db.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});
const open = (clientName: string): string => openAgentSession(store, { clientName, env: { CONTEXT_USER: 'ann' }, hostPid: process.pid }).session.id;

describe('the session of a program', () => {
  it('is one for all chats of Antigravity, and one for each server of others', () => {
    expect(open('antigravity-client')).toBe(open('antigravity-client'));
    expect(open('cursor')).not.toBe(open('cursor'));
  });
});

describe('a program that was closed, and whose number another one has now', () => {
  let asked: number;
  /** What the system says about the process with our number: that it started so many minutes after now. */
  const system = (startedAt?: number) => (): Map<number, ProcessInfo> => {
    asked += 1;
    return new Map([[process.pid, { pid: process.pid, parent: 1, name: 'x', ...(startedAt !== undefined ? { startedAt } : {}) }]]);
  };
  const look = (minute: number, startedAt?: number): void => {
    endReplaced(store.runtime, store.repo.repositoryId, start + minute * MINUTE, system(startedAt === undefined ? undefined : start + startedAt * MINUTE));
  };
  let start: number;
  let id: string;
  beforeEach(() => {
    asked = 0;
    id = open('antigravity-client');
    start = Date.now();
    store.runtime.rawSessions.noteActivity(id, start);
    store.runtime.leases.acquire({ repositoryId: store.repo.repositoryId, resource: 'a.ts', sessionId: id, agentId: 'a', holderLabel: 'h', ttlMs: 60 * MINUTE, now: start }, () => []);
  });
  const isOver = (): boolean => isGone(store.runtime.rawSessions.requireById(id));

  it('is gone, and its files are free', () => {
    look(5, 3);
    expect(isOver()).toBe(true);
    expect(store.runtime.leases.listActive(store.repo.repositoryId, start + 5 * MINUTE)).toEqual([]);
    expect(store.runtime.rawSessions.requireById(id).lastSeenAt).toBe(start);
  });

  it('is there when the process is older than its last sign of life, or the system does not say', () => {
    look(5, -60);
    look(30);
    expect(isOver()).toBe(false);
  });

  it('is looked at only after a silence, and not every time', () => {
    look(1, 0.5);
    expect(asked).toBe(0);
    look(5, -60);
    look(6, -60);
    expect(asked).toBe(1);
    look(20, -60);
    expect(asked).toBe(2);
  });
});

it('knows the age and the parent of running processes', { timeout: 60_000 }, () => {
  // On a very busy computer the system does not answer in time, and then nothing is known.
  let me: ProcessInfo | undefined;
  for (let i = 0; i < 5 && me === undefined; i++) me = runningProcesses().get(process.pid);
  expect(me).toMatchObject({ parent: process.ppid, name: expect.any(String) as string });
  expect(Math.abs((me?.startedAt ?? 0) - (Date.now() - process.uptime() * 1000))).toBeLessThan(10_000);
});
