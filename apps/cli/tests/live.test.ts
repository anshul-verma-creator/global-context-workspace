import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ContextWriter, identityFromSession, openRepoStore } from '@context-workspace/runtime';
import type { RepoStore } from '@context-workspace/runtime';
import { projectMap } from '../src/live/project-map.js';
import type { ImportCache, ProjectMap } from '../src/live/project-map.js';
import { liveState } from '../src/live/live-state.js';
import { startLiveServer } from '../src/live/server.js';
import type { LiveServer } from '../src/live/server.js';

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

function given(files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
}
function linksOf(map: ProjectMap): string[] {
  const files = map.blocks.flatMap((block) => block.files);
  return map.links.map(([from, to]) => `${String(files[from])} > ${String(files[to])}`).sort();
}

describe('projectMap', () => {
  it('makes a block of each folder, and of each folder inside one that only holds folders', () => {
    given({ 'README.md': '', 'docs/a.md': '', 'apps/web/a.ts': '', 'apps/api/src/b.ts': '', 'lib/deep/c.ts': '' });
    expect(projectMap(root).blocks).toEqual([
      { id: '.', files: ['README.md'], hidden: 0 },
      { id: 'apps/api', files: ['apps/api/src/b.ts'], hidden: 0 },
      { id: 'apps/web', files: ['apps/web/a.ts'], hidden: 0 },
      { id: 'docs', files: ['docs/a.md'], hidden: 0 },
      { id: 'lib', files: ['lib/deep/c.ts'], hidden: 0 },
    ]);
  });

  it('splits a folder that holds most of the project', () => {
    const many = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`src/${i % 2 === 0 ? 'ui' : 'db'}/f${String(i)}.ts`, '']));
    given({ ...many, 'src/main.ts': '', 'docs/a.md': '' });
    expect(projectMap(root).blocks.map((block) => block.id)).toEqual(['docs', 'src', 'src/db', 'src/ui']);
  });

  it('links files by their imports, across packages too', () => {
    given({
      'apps/web/package.json': '{"name":"@x/web"}',
      'apps/web/src/main.ts': "import { a } from './a.js';\nimport { api } from '@x/api';\nimport fs from 'node:fs';\nconst b = await import('./b');",
      'apps/web/src/a.ts': "export * from './missing.js';",
      'apps/web/src/b/index.tsx': '',
      'apps/api/package.json': '{"name":"@x/api"}',
      'apps/api/src/index.ts': '',
      'tool/run.py': 'from .helpers import x\nimport tool.other',
      'tool/helpers.py': '',
      'tool/other.py': '',
    });
    expect(linksOf(projectMap(root))).toEqual([
      'apps/web/src/main.ts > apps/api/src/index.ts',
      'apps/web/src/main.ts > apps/web/src/a.ts',
      'apps/web/src/main.ts > apps/web/src/b/index.tsx',
      'tool/run.py > tool/helpers.py',
      'tool/run.py > tool/other.py',
    ]);
  });

  it('reads a file again only after it changed', () => {
    given({ 'a/x.ts': "import './y'", 'a/y.ts': '', 'a/z.ts': '' });
    const seen: ImportCache = new Map();
    const read = vi.spyOn(fs, 'readFileSync');
    expect(linksOf(projectMap(root, seen))).toEqual(['a/x.ts > a/y.ts']);
    expect(read).toHaveBeenCalledTimes(3);
    expect(linksOf(projectMap(root, seen))).toEqual(['a/x.ts > a/y.ts']);
    expect(read).toHaveBeenCalledTimes(3);
    given({ 'a/x.ts': "import './y'; import './z'" });
    expect(linksOf(projectMap(root, seen))).toEqual(['a/x.ts > a/y.ts', 'a/x.ts > a/z.ts']);
    expect(read).toHaveBeenCalledTimes(4);
    read.mockRestore();
  });

  it('leaves out what git ignores, and without git the usual generated folders', () => {
    given({ 'a.ts': '', 'node_modules/x/index.js': '', 'dist/a.js': '', '.gitignore': 'secret/\nnode_modules/\ndist/\n', 'secret/key.ts': '' });
    expect(projectMap(root).blocks.flatMap((block) => block.files)).toEqual(['a.ts', 'secret/key.ts']);
    spawnSync('git', ['init', '-q'], { cwd: root });
    expect(projectMap(root).blocks.flatMap((block) => block.files)).toEqual(['.gitignore', 'a.ts']);
  });

  it('shows a limited number of files of one folder and says how many are left out', () => {
    given(Object.fromEntries(Array.from({ length: 170 }, (_, i) => [`a/f${String(i)}.txt`, ''])));
    given({ 'a/z.ts': "import './y'", 'a/y.ts': '' });
    const [block] = projectMap(root).blocks;
    expect(block?.files.length).toBe(150);
    expect(block?.hidden).toBe(22);
    expect(linksOf(projectMap(root))).toEqual(['a/z.ts > a/y.ts']);
  });

  it('gathers the smallest folders when there are very many', () => {
    given(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`d${String(i)}/a.txt`, ''])));
    given({ 'big/1.txt': '', 'big/2.txt': '' });
    const { blocks } = projectMap(root);
    expect(blocks.length).toBe(40);
    expect(blocks.map((block) => block.id)).toContain('big');
    expect(blocks.find((block) => block.id === '*')?.files.length).toBe(12);
  });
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
    const gone = agent(store, 'gone', spawnSync(process.execPath, ['-e', '0']).pid);
    lease(store, alice.identity, 'src/a.ts', now);
    lease(store, gone.identity, 'src/left.ts', now);
    bob.writer.write('intent.declared', { kind: 'intent.declared', description: 'tidy up', resources: ['src'] });
    const state = liveState(store, now);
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

  it('leaves out an agent that is gone and holds nothing', () => {
    const store = openRepoStore({ cwd: root, env });
    agent(store, 'gone', spawnSync(process.execPath, ['-e', '0']).pid);
    const state = liveState(store, Date.now());
    store.runtime.db.close();
    expect(state).toEqual({ agents: [], work: [] });
  });
});

// Each test starts a server and git, which is slow on a busy Windows machine.
describe('startLiveServer', { timeout: 20_000 }, () => {
  let server: LiveServer;
  beforeEach(async () => {
    given({ 'src/a.ts': "import './b'", 'src/b.ts': '' });
    server = await startLiveServer({ cwd: root, env, port: 0 });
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
    for (const other of ['/package.json', '/../package.json', '/%2e%2e/package.json', '/src/a.ts']) expect((await get(other)).status).toBe(404);
  });

  it('serves the map, and a state that follows the store without ever creating it', async () => {
    expect(JSON.parse((await get('/api/map')).body)).toMatchObject({ name: 'project', links: [[0, 1]] });
    expect(JSON.parse((await get('/api/state')).body)).toMatchObject({ agents: [], work: [] });
    expect(fs.existsSync(path.join(tmp, 'home'))).toBe(false);

    const store = openRepoStore({ cwd: root, env });
    const alice = agent(store, 'alice', process.pid);
    lease(store, alice.identity, 'src/a.ts', Date.now());
    store.runtime.db.close();
    expect(JSON.parse((await get('/api/state')).body)).toMatchObject({ agents: [{ label: alice.identity.label }], work: [{ resource: 'src/a.ts' }] });
  });

  it('refuses another host name, so that a web page cannot read it through DNS, and any change', async () => {
    expect((await get('/api/state', { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await get('/api/state', { method: 'POST' })).status).toBe(405);
  });

  it('takes the next free port when the usual one is in use', async () => {
    const port = Number(new URL(server.url).port);
    const second = await startLiveServer({ cwd: root, env, port });
    expect(Number(new URL(second.url).port)).toBeGreaterThan(port);
    await second.close();
  });
});
