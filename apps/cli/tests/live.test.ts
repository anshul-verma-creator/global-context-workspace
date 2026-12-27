import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ContextWriter, identityFromSession, openRepoStore } from '@context-workspace/runtime';
import type { RepoStore } from '@context-workspace/runtime';
import { liveState } from '../src/live/live-state.js';
import { ProjectWatcher } from '../src/live/projects.js';
import { startLiveServer } from '../src/live/server.js';
import type { LiveServer } from '../src/live/server.js';

/** No process ever has this number. That of one that has just ended is soon given to another. */
const NOBODY = 2_000_000_000;

let tmp: string;
let root: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-live-'));
  root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  env = { CONTEXT_HOME: path.join(tmp, 'home'), CONTEXT_REPOSITORY_ID: 'live-test' };
  // The temporary folder may itself be inside a git checkout, such as a home folder kept in git.
  vi.stubEnv('GIT_CEILING_DIRECTORIES', fs.realpathSync.native(tmp));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

function agent(store: RepoStore, user: string, hostPid: number): { identity: ReturnType<typeof identityFromSession>; writer: ContextWriter } {
  const { runtime, repo } = store;
  const capsule = runtime.capsules.create({ repositoryId: repo.repositoryId, name: user });
  const identity = identityFromSession(
    runtime.rawSessions.create({ capsuleId: capsule.id, userId: user, deviceId: 'd', agentId: `claude-code:${user}@d`, hostPid }),
  );
  return { identity, writer: new ContextWriter(runtime, repo, identity, capsule.id) };
}
function lease(store: RepoStore, who: ReturnType<typeof identityFromSession>, resource: string, now: number): void {
  store.runtime.leases.acquire(
    { repositoryId: store.repo.repositoryId, resource, sessionId: who.sessionId, agentId: who.agentId, holderLabel: who.label, ttlMs: 60_000, now, source: 'hook' },
    () => [],
  );
}

describe('liveState', () => {
  it('tells who runs, what each one holds or plans, and which claims overlap', () => {
    const now = Date.now();
    const store = openRepoStore({ cwd: root, env });
    const alice = agent(store, 'alice', process.pid);
    const bob = agent(store, 'bob', process.pid);
    const gone = agent(store, 'gone', NOBODY);
    lease(store, alice.identity, 'src/a.ts', now);
    lease(store, gone.identity, 'src/left.ts', now);
    bob.writer.write('intent.declared', { kind: 'intent.declared', description: 'tidy up', resources: ['src'] });
    const state = liveState({ repositoryId: store.repo.repositoryId, runtime: store.runtime }, now);
    store.runtime.db.close();

    const running = (label: string): boolean | undefined => state.agents.find((a) => a.label === label)?.running;
    expect(running(alice.identity.label)).toBe(true);
    expect(running(bob.identity.label)).toBe(true);
    expect(running(gone.identity.label)).toBe(false);
    expect(state.work).toContainEqual({
      id: expect.any(String) as string, kind: 'lease', resource: 'src/a.ts', agent: alice.identity.sessionId,
      lastActive: now, expiresAt: now + 60_000, byEditing: true, overlaps: true,
    });
    expect(state.work.find((w) => w.kind === 'intent')).toMatchObject({ resource: 'src', agent: bob.identity.sessionId, note: 'tidy up', overlaps: true });
  });

  it('leaves out a connection that was never used when the same program has another one', () => {
    const now = Date.now();
    const store = openRepoStore({ cwd: root, env });
    const shown = (): string[] => liveState({ repositoryId: store.repo.repositoryId, runtime: store.runtime }, now).agents.map((a) => a.id);
    const start = agent(store, 'alice', process.pid).identity.sessionId;
    const elsewhere = agent(store, 'alice', process.ppid).identity.sessionId;
    expect(shown().sort()).toEqual([start, elsewhere].sort());

    const chat = agent(store, 'alice', process.pid).identity.sessionId;
    store.runtime.rawSessions.noteActivity(chat, now);
    expect(shown().sort()).toEqual([chat, elsewhere].sort());

    store.runtime.rawSessions.noteActivity(start, now);
    expect(shown().sort()).toEqual([start, chat, elsewhere].sort());
    store.runtime.db.close();
  });

  it('leaves out an idle agent until it is active again, unless it holds or plans something', () => {
    const started = Date.now();
    const later = started + 11 * 60_000;
    const store = openRepoStore({ cwd: root, env });
    const [quiet, holder, planner] = ['quiet', 'holder', 'planner'].map((user) => agent(store, user, process.pid));
    if (quiet === undefined || holder === undefined || planner === undefined) throw new Error('no agents');
    planner.writer.write('intent.declared', { kind: 'intent.declared', description: 'tidy up', resources: ['src'] });
    lease(store, holder.identity, 'a.ts', later - 1000);
    const shown = (now: number): string[] =>
      liveState({ repositoryId: store.repo.repositoryId, runtime: store.runtime }, now)
        .agents.filter((a) => a.running)
        .map((a) => a.label)
        .sort();
    const [q, h, p] = [quiet, holder, planner].map((a) => a.identity.label);
    expect(shown(started)).toEqual([h, p, q].sort());
    expect(shown(later)).toEqual([h, p].sort());
    store.runtime.rawSessions.noteTurn(quiet.identity.sessionId, 'started', later);
    expect(shown(later)).toEqual([h, p, q].sort());
    store.runtime.db.close();
  });

  it('tells a working agent from one that only is there', () => {
    const now = Date.now();
    const store = openRepoStore({ cwd: root, env });
    const [quiet, busy] = [agent(store, 'quiet', process.pid), agent(store, 'busy', process.ppid)];
    store.runtime.rawSessions.noteTurn(busy.identity.sessionId, 'started', now);
    const working = (): (boolean | undefined)[] => {
      const { agents } = liveState({ repositoryId: store.repo.repositoryId, runtime: store.runtime }, now);
      return [quiet, busy].map((one) => agents.find((a) => a.id === one.identity.sessionId)?.working);
    };
    expect(working()).toEqual([false, true]);
    store.runtime.rawSessions.noteTurn(busy.identity.sessionId, 'ended', now);
    expect(working()).toEqual([false, false]);
    store.runtime.db.close();
  });

  it('names the plugins an agent used in the last ten minutes, newest first', () => {
    const now = Date.now();
    const store = openRepoStore({ cwd: root, env });
    const { sessionId } = agent(store, 'alice', process.pid).identity;
    const used = (name: string, at: number): void => {
      store.runtime.pluginUses.record(sessionId, { name, kind: 'plugin' }, at);
    };
    used('old', now - 11 * 60_000);
    used('figma', now - 5000);
    used('superpowers', now - 1000);
    used('figma', now - 9000);
    const [alice] = liveState({ repositoryId: store.repo.repositoryId, runtime: store.runtime }, now).agents;
    store.runtime.db.close();
    expect(alice?.plugins).toEqual([
      { name: 'superpowers', kind: 'plugin', lastUsedAt: now - 1000 },
      { name: 'figma', kind: 'plugin', lastUsedAt: now - 5000 },
    ]);
  });

  it('takes no program for an agent that was there before the computer started', () => {
    const store = openRepoStore({ cwd: root, env });
    agent(store, 'alice', process.pid);
    vi.spyOn(os, 'uptime').mockReturnValue(-3600);
    const state = liveState({ repositoryId: store.repo.repositoryId, runtime: store.runtime }, Date.now());
    vi.restoreAllMocks();
    store.runtime.db.close();
    expect(state.agents).toEqual([]);
  });

  it('leaves out an agent that is gone and holds nothing', () => {
    const store = openRepoStore({ cwd: root, env });
    agent(store, 'gone', NOBODY);
    const state = liveState({ repositoryId: store.repo.repositoryId, runtime: store.runtime }, Date.now());
    store.runtime.db.close();
    expect(state).toEqual({ agents: [], work: [] });
  });
});

describe('ProjectWatcher', () => {
  let watcher: ProjectWatcher;
  beforeEach(() => {
    delete env['CONTEXT_REPOSITORY_ID'];
    watcher = new ProjectWatcher(env);
  });
  afterEach(() => {
    watcher.close();
  });
  function project(name: string): RepoStore {
    fs.mkdirSync(path.join(tmp, name), { recursive: true });
    return openRepoStore({ cwd: path.join(tmp, name), env });
  }
  const names = (now = Date.now()): string[] => watcher.look(now).map((p) => p.name).sort();

  it('shows a project as soon as an agent starts in it, and no longer once all have left', () => {
    expect(names()).toEqual([]);
    const shop = project('shop');
    expect(names()).toEqual([]);
    const alice = agent(shop, 'alice', process.pid);
    expect(names()).toEqual(['shop']);
    const app = project('app');
    agent(app, 'bob', process.pid);
    expect(names()).toEqual(['app', 'shop']);
    shop.runtime.rawSessions.updateStatus(alice.identity.sessionId, 'ended');
    expect(names()).toEqual(['app']);
    agent(shop, 'carol', process.pid);
    expect(names()).toEqual(['app', 'shop']);
    shop.runtime.db.close();
    app.runtime.db.close();
  });

  it('takes a project away while its agents are idle, and shows it again at the next sign of life', () => {
    const shop = project('shop');
    const { sessionId } = agent(shop, 'alice', process.pid).identity;
    const later = Date.now() + 11 * 60_000;
    expect(names()).toEqual(['shop']);
    expect(names(later)).toEqual([]);
    shop.runtime.rawSessions.noteActivity(sessionId, later);
    expect(names(later + 1000)).toEqual(['shop']);
    shop.runtime.db.close();
  });

  it('names a project after its repository, also when a worktree opened it first', () => {
    const inWorktree = path.join('shop', '.claude', 'worktrees', 'fix-cart');
    const store = project(inWorktree);
    agent(store, 'alice', process.pid);
    const real = fs.realpathSync.native(path.join(tmp, 'shop'));
    expect(watcher.look(Date.now())[0]).toMatchObject({ name: 'shop', path: real });
    store.runtime.db.db.prepare('UPDATE repositories SET remote_url = ? WHERE id = ?').run('github.com/acme/web-shop', store.repo.repositoryId);
    expect(names()).toEqual(['web-shop']);
    store.runtime.db.close();
  });

  it('shows the other projects when one store is damaged', () => {
    const shop = project('shop');
    agent(shop, 'alice', process.pid);
    const broken = path.join(tmp, 'home', 'repos', 'broken');
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, 'local.db'), 'this is not a database, but it is long enough to look like a file header');
    const warned = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(names()).toEqual(['shop']);
    expect(names()).toEqual(['shop']);
    const reports = warned.mock.calls.filter(([text]) => String(text).includes('could not be read'));
    warned.mockRestore();
    expect(reports.length).toBe(1);
    // Its file is not kept open either.
    fs.unlinkSync(path.join(broken, 'local.db'));
    shop.runtime.db.close();
  });
});

// Each test starts a server, which is slow on a busy Windows machine.
describe('startLiveServer', { timeout: 20_000 }, () => {
  let server: LiveServer;
  beforeEach(async () => {
    server = await startLiveServer({ env, port: 0 });
  });
  afterEach(async () => {
    await server.close();
  });
  function get(pathname: string, options: http.RequestOptions = {}): Promise<{ status?: number; headers: http.IncomingHttpHeaders; body: string }> {
    return new Promise((resolve, reject) => {
      const request = http.request(new URL(pathname, server.url), options, (response) => {
        let body = '';
        response.on('data', (chunk: Buffer) => (body += chunk.toString()));
        response.on('end', () => {
          resolve({ ...(response.statusCode !== undefined ? { status: response.statusCode } : {}), headers: response.headers, body });
        });
      });
      request.on('error', reject).end();
    });
  }

  it('listens on this computer only', () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it('serves the page and its files, and nothing else', async () => {
    const page = await get('/');
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    for (const [, file] of page.body.matchAll(/(?:src|href)="([^"]+)"/g)) expect((await get(`/${String(file)}`)).status).toBe(200);
    for (const other of ['/package.json', '/../package.json', '/%2e%2e/package.json', '/api/map']) expect((await get(other)).status).toBe(404);
  });

  it('serves a state that follows the stores without ever creating one', async () => {
    expect(JSON.parse((await get('/api/state')).body)).toMatchObject({ projects: [] });
    expect(fs.existsSync(path.join(tmp, 'home'))).toBe(false);

    const store = openRepoStore({ cwd: root, env });
    const alice = agent(store, 'alice', process.pid);
    lease(store, alice.identity, 'src/a.ts', Date.now());
    store.runtime.db.close();
    expect(JSON.parse((await get('/api/state')).body)).toMatchObject({
      projects: [{ id: 'live-test', name: 'project', agents: [{ label: alice.identity.label }], work: [{ resource: 'src/a.ts' }] }],
    });
  });

  it('refuses another host name, so that a web page cannot read it through DNS, and any change', async () => {
    expect((await get('/api/state', { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await get('/api/state', { method: 'POST' })).status).toBe(405);
  });

  it('takes the next free port when the usual one is in use', async () => {
    const port = Number(new URL(server.url).port);
    const second = await startLiveServer({ env, port });
    expect(Number(new URL(second.url).port)).toBeGreaterThan(port);
    await second.close();
  });
});
