import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ContextWriter, identityFromSession, openRepoStore, seamCheck, seamNews, seamsOf, thisProcess } from '../src/index.js';
import type { RepoStore } from '../src/index.js';

const MINUTE = 60_000;
let tmp: string;
let store: RepoStore;
/** All agents here start at this moment. */
let start: number;

function agent(user: string, options: { folder?: string; native?: string; kind?: string } = {}): string {
  const { runtime, repo } = store;
  const capsule = runtime.capsules.create({ repositoryId: repo.repositoryId, name: user });
  const { id } = runtime.rawSessions.create({
    capsuleId: capsule.id,
    userId: user,
    deviceId: 'd',
    agentId: `${options.kind ?? user}:u@d`,
    hostPid: process.pid,
    serverProcess: thisProcess(),
    folder: options.folder ?? tmp,
    ...(options.native !== undefined ? { nativeSessionId: options.native } : {}),
  });
  runtime.db.db.prepare('UPDATE sessions SET started_at = ?, last_seen_at = ? WHERE id = ?').run(start, start, id);
  return id;
}

/** The hook of its client saw this change, so many minutes after the start. */
function change(id: string, at: number, ...files: string[]): void {
  const now = start + at * MINUTE;
  for (const resource of files) {
    store.runtime.leases.acquire({ repositoryId: store.repo.repositoryId, resource, sessionId: id, agentId: 'a', holderLabel: 'h', ttlMs: MINUTE, now, source: 'hook' }, () => []);
  }
  store.runtime.rawSessions.noteActivity(id, now);
}
const turnEnds = (id: string, at: number): void => store.runtime.rawSessions.noteTurn(id, 'ended', start + at * MINUTE);
const at = (id: string, minute: number): { repositoryId: string; mine: string[]; now: number; folder: string } => ({
  repositoryId: store.repo.repositoryId,
  mine: [id],
  now: start + minute * MINUTE,
  folder: tmp,
});
/** With whom this agent has files in common when it finishes then. */
const seams = (id: string, minute: number): string[] => seamsOf(store.runtime, at(id, minute)).map(({ other, files }) => `${other.userId}: ${files.join(',')}`);

beforeEach(() => {
  // Not in the past: an agent from before the computer started counts as gone, and a test machine starts for each run.
  start = Date.now();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-seams-'));
  store = openRepoStore({ cwd: tmp, env: { CONTEXT_HOME: path.join(tmp, 'home') } });
});
afterEach(() => {
  store.runtime.db.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

describe('files that two agents changed at the same time', () => {
  it('are for the last one to check, not for the first', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    change(ada, 1, 'types.ts', 'drawer.ts');
    change(bob, 2, 'wallet.ts');
    turnEnds(ada, 10);
    expect(seams(ada, 10)).toEqual([]);
    change(bob, 11, 'types.ts');
    expect(seams(bob, 12)).toEqual(['ada: types.ts']);
  });

  it('do not count while the other one is still at work', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    change(ada, 1, 'types.ts');
    store.runtime.rawSessions.noteTurn(ada, 'started', start + 1 * MINUTE);
    change(bob, 8, 'types.ts');
    expect(seams(bob, 8)).toEqual([]);
    turnEnds(ada, 9);
    expect(seams(bob, 9)).toEqual(['ada: types.ts']);
  });

  it('do not count when one had finished before the other began', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    change(ada, 1, 'types.ts');
    turnEnds(ada, 5);
    change(bob, 2, 'other.ts');
    store.runtime.rawSessions.setTask(bob, 'the first thing to do', start + 2 * MINUTE);
    // Bob hands over, and something new begins.
    store.runtime.rawSessions.closeWork(bob, start + 6 * MINUTE);
    store.runtime.rawSessions.setTask(bob, 'the second thing to do', start + 20 * MINUTE);
    change(bob, 21, 'types.ts');
    expect(seams(bob, 22)).toEqual([]);
  });

  it('do not count after a long silence, although the session is the same', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    change(bob, 1, 'types.ts');
    change(ada, 2, 'types.ts');
    turnEnds(ada, 3);
    change(bob, 90, 'types.ts');
    expect(seams(bob, 90)).toEqual([]);
  });

  it('count when the one that had to wait goes on with a new message', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    store.runtime.rawSessions.setTask(bob, 'Build the customer wallet', start);
    change(ada, 1, 'types.ts');
    change(bob, 2, 'wallet.ts');
    turnEnds(bob, 3);
    turnEnds(ada, 20);
    store.runtime.rawSessions.noteTurn(bob, 'started', start + 40 * MINUTE);
    store.runtime.rawSessions.setTask(bob, 'the types are free now, go on', start + 40 * MINUTE);
    change(bob, 41, 'types.ts');
    expect(seams(bob, 42)).toEqual(['ada: types.ts']);
  });

  it('are named by the file when one of them held the folder, and by-products are left out', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    change(ada, 1, 'src', 'build.log');
    change(bob, 2, 'src/types.ts', 'build.log');
    turnEnds(ada, 3);
    expect(seams(bob, 4)).toEqual(['ada: src/types.ts']);
  });

  it('do not count when one was only open, and got its first task after the other had finished', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    change(ada, 1, 'types.ts');
    turnEnds(ada, 5);
    store.runtime.rawSessions.setTask(bob, 'extend what is there already', start + 10 * MINUTE);
    change(bob, 11, 'types.ts');
    expect(seams(bob, 12)).toEqual([]);
  });

  it('do not count between two parts of one conversation', () => {
    const [before, now] = [agent('ada', { native: 'chat', kind: 'claude-code' }), agent('ada', { native: 'chat', kind: 'claude-code' })];
    change(before, 1, 'types.ts');
    turnEnds(before, 2);
    change(now, 3, 'types.ts');
    expect(seams(now, 4)).toEqual([]);
  });
});

describe('what the last one is told', () => {
  function shared(folder?: string): [string, string] {
    const [ada, bob] = [agent('ada', folder !== undefined ? { folder } : {}), agent('bob')];
    store.runtime.rawSessions.setTask(ada, 'Build the cash drawer with a day closing', start);
    change(ada, 1, 'types.ts', 'report.ts');
    change(bob, 2, 'types.ts', 'report.ts');
    const session = store.runtime.rawSessions.requireById(ada);
    new ContextWriter(store.runtime, store.repo, identityFromSession(session), session.capsuleId).write('handoff.created', { kind: 'handoff.created', summary: 'The drawer is done' });
    turnEnds(ada, 3);
    return [ada, bob];
  }

  it('says whose part it is, what it was, and what to look for, once', () => {
    const [ada, bob] = shared();
    expect(seamCheck(store.runtime, at(ada, 3))).toBe('');
    const said = seamCheck(store.runtime, at(bob, 4));
    expect(said).toMatch(/^BEFORE YOU FINISH/);
    for (const part of ['ada (ada)', 'Build the cash drawer with a day closing', 'You both changed report.ts, types.ts.', 'It says it did: The drawer is done', 'totals and reports']) {
      expect(said).toContain(part);
    }
    expect(said).not.toContain('another folder');
    expect(seamCheck(store.runtime, at(bob, 5))).toBe('');
    expect(seamNews(store.runtime, at(bob, 5))).toEqual([]);
  });

  it('is said again when the other one has changed something since', () => {
    const [ada, bob] = shared();
    expect(seamCheck(store.runtime, at(bob, 4))).not.toBe('');
    change(ada, 5, 'types.ts');
    turnEnds(ada, 6);
    expect(seamCheck(store.runtime, at(bob, 7))).toContain('You both changed');
  });

  it('is not said again because the other one used our tools for something else', () => {
    const [ada, bob] = [agent('ada'), agent('bob')];
    const lease = { repositoryId: store.repo.repositoryId, resource: 'types.ts', sessionId: ada, agentId: 'a', holderLabel: 'h', ttlMs: 60 * MINUTE, now: start + MINUTE };
    store.runtime.leases.acquire(lease, () => []);
    turnEnds(ada, 2);
    change(bob, 3, 'types.ts');
    expect(seamCheck(store.runtime, at(bob, 4))).not.toBe('');
    store.runtime.leases.touchSession(store.repo.repositoryId, ada, start + 5 * MINUTE);
    turnEnds(ada, 6);
    expect(seamCheck(store.runtime, at(bob, 7))).toBe('');
  });

  it('is not said to the first one when the last one has looked at the whole, unless the first changes more', () => {
    const [ada, bob] = shared();
    expect(seamCheck(store.runtime, at(bob, 4))).not.toBe('');
    change(bob, 5, 'types.ts');
    turnEnds(bob, 6);
    expect(seamCheck(store.runtime, at(ada, 7))).toBe('');
    change(ada, 8, 'types.ts');
    expect(seamCheck(store.runtime, at(ada, 9))).toContain('bob');
  });

  it('names three others at most, and the rest the next time', () => {
    const others = ['ada', 'eve', 'tom', 'kim', 'lea'].map((user) => agent(user));
    const bob = agent('bob');
    for (const id of others) {
      change(id, 1, 'types.ts');
      turnEnds(id, 2);
    }
    change(bob, 3, 'types.ts');
    const count = (minute: number): number => seamCheck(store.runtime, at(bob, minute)).match(/You both changed/g)?.length ?? 0;
    expect([count(4), count(5), count(6)]).toEqual([3, 2, 0]);
  });

  it('is news in one line while it works, and still said in full at the end', () => {
    const [, bob] = shared();
    expect(seamNews(store.runtime, at(bob, 4))).toEqual([expect.stringMatching(/^BOTH CHANGED report\.ts, types\.ts: ada \(ada\) #.{4} has stopped/)]);
    expect(seamNews(store.runtime, at(bob, 5))).toEqual([]);
    expect(seamCheck(store.runtime, at(bob, 6))).toContain('BEFORE YOU FINISH');
  });

  it('says that two copies of the project were not put together yet', () => {
    const own = path.join(tmp, 'own');
    const [, bob] = shared(own);
    expect(seamCheck(store.runtime, at(bob, 4))).toContain(`Its version is in another folder, ${own}`);
  });
});
