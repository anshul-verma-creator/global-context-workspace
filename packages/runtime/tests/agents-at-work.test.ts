import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeOthers, openRepoStore, taskNews, taskOf } from '../src/index.js';
import type { RepoStore } from '../src/index.js';

describe('taskOf', () => {
  it('is the first line that says something', () => {
    expect(taskOf('Build the posting logic for returns.\n\n- never more than was sold')).toBe('Build the posting logic for returns.');
    expect(taskOf('hi there\n\n## Add a search box to the list\nplease')).toBe('Add a search box to the list');
    expect(taskOf('<task-notification>one two three four</task-notification>\nFix the login on small screens')).toBe('Fix the login on small screens');
    expect(taskOf(`Explain ${'very '.repeat(100)}long`)).toHaveLength(200);
  });

  it.each(['', 'yes', 'yes, do it', 'try again', '<command-name>/clear now for all</command-name>'])('is nothing for "%s"', (request) => {
    expect(taskOf(request)).toBeUndefined();
  });

  it.each([
    ['sk-or-v1-0123456789abcdef0123456789abcdef', 'an OpenRouter key'],
    ['sk-proj-abcDEF0123456789_-abcDEF01', 'an OpenAI project key'],
    ['AIzaSyA0123456789abcdefghijklmnopqrstu', 'a Google key'],
    ['github_pat_11ABCDEFG0123456789_abcdef', 'a GitHub token'],
    ['password is hunter2x', 'a password'],
    ['password: hunter2xyz', 'a password with a colon'],
  ])('leaves out %s, %s', (secret) => {
    const task = taskOf(`Connect the shop with ${secret} and test the login`);
    expect(task).toMatch(/^Connect the shop with \[REDACTED:/);
    expect(task).not.toContain(secret.slice(-6));
  });

  it('keeps ordinary words about passwords', () => {
    expect(taskOf('Make sure the password is validated on the server')).toBe('Make sure the password is validated on the server');
  });
});

describe('others at work', () => {
  let tmp: string;
  let store: RepoStore;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-work-'));
    fs.mkdirSync(path.join(tmp, 'shop'));
    store = openRepoStore({ cwd: path.join(tmp, 'shop'), env: { CONTEXT_HOME: path.join(tmp, 'home'), CONTEXT_REPOSITORY_ID: 'shop' } });
  });
  afterEach(() => {
    store.runtime.db.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  });
  function agent(user: string, folder = '/shop'): string {
    const { runtime, repo } = store;
    const capsule = runtime.capsules.create({ repositoryId: repo.repositoryId, name: user });
    return runtime.rawSessions.create({ capsuleId: capsule.id, userId: user, deviceId: 'd', agentId: `cursor:${user}@d`, hostPid: process.pid, folder }).id;
  }
  const others = (mine: string, now = Date.now()): string[] =>
    describeOthers(store.runtime, { repositoryId: store.repo.repositoryId, mine: [mine], folder: '/shop', now });

  it('says who works on what, on which files, and where another copy of the project is', () => {
    const [me, ada, bob] = [agent('me'), agent('ada', '/worktrees/returns'), agent('bob')];
    const now = Date.now();
    store.runtime.rawSessions.setTask(ada, 'Build the posting logic', now);
    store.runtime.leases.acquire(
      { repositoryId: store.repo.repositoryId, resource: 'src/engine.ts', sessionId: ada, agentId: 'a', holderLabel: 'ada', ttlMs: 60_000, now },
      () => [],
    );
    const lines = others(me, now);
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.includes('(ada)'))).toMatch(
      /^- cursor \(ada\) #.{4}: Build the posting logic; changing src\/engine\.ts; in its own copy of the project, \/worktrees\/returns: read its new code there, and take over finished files with a copy command$/,
    );
    expect(lines.find((line) => line.includes('(bob)'))).toMatch(/: has not said what it is working on$/);
    expect(others(bob).join()).not.toContain('(bob)');
  });

  it('leaves out who has been idle, and repeats no task as new', () => {
    const [me, ada] = [agent('me'), agent('ada')];
    const now = Date.now();
    expect(others(me, now + 11 * 60_000)).toEqual([]);
    const news = (): unknown[] => taskNews(store.runtime, { repositoryId: store.repo.repositoryId, mine: [me], now }).map((t) => [t.task, t.at]);
    store.runtime.rawSessions.setTask(ada, 'Build the posting logic', now);
    store.runtime.rawSessions.setTask(ada, 'Build the posting logic', now + 5000);
    expect(news()).toEqual([['Build the posting logic', now]]);
    store.runtime.rawSessions.setTask(ada, 'Write the tests for it', now + 9000);
    expect(news()).toEqual([['Write the tests for it', now + 9000]]);
  });
});
