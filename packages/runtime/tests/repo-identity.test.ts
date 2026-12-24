import { describe, it, expect, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canonicalizeRemoteUrl,
  isProjectFolder,
  resolveRepoIdentity,
  repoStorageDir,
  resolveContextHome,
} from '../src/repo-identity.js';

const created: string[] = [];

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
}

function makeRepo(remote?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-repo-id-'));
  created.push(dir);
  git(dir, ['-c', 'init.defaultBranch=main', 'init']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  if (remote) git(dir, ['remote', 'add', 'origin', remote]);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of created.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('canonicalizeRemoteUrl', () => {
  it.each([
    'https://github.com/Acme/App.git',
    'https://user:tok3n@github.com/acme/app',
    'git@github.com:acme/app.git',
    'ssh://git@github.com:22/acme/app.git/',
  ])('canonicalizeRemoteUrl(%j)', (url) => {
    expect(canonicalizeRemoteUrl(url)).toBe('github.com/acme/app');
  });

  it.each([
    'https://user:tok3n@bad host/acme/app',
    'https://user:tok3n@github.com:99999/acme/app',
    'https://user:pa/ss@github.com/a/b',
  ])('drops scheme and credentials from malformed %j', (url) => {
    const out = canonicalizeRemoteUrl(url);
    expect(out).not.toMatch(/tok3n|pa\/ss|user:|@|^https?:\/\//);
  });

  it('never throws and strips credentials from unparseable input', () => {
    expect(canonicalizeRemoteUrl('  Weird:Pass@Thing  ')).toBe('thing');
  });
});

describe('resolveRepoIdentity', () => {
  it('uses the remote when present', () => {
    const r = makeRepo('git@github.com:acme/app.git');
    expect(resolveRepoIdentity(r, {})).toMatchObject({
      repositoryId: 'git:github.com/acme/app',
      source: 'remote',
      remoteUrl: 'github.com/acme/app',
      branch: 'main',
    });
  });

  it('a subdirectory resolves to the same id and root', () => {
    const r = makeRepo('git@github.com:acme/app.git');
    const sub = path.join(r, 'packages', 'web');
    fs.mkdirSync(sub, { recursive: true });
    const a = resolveRepoIdentity(r, {});
    const b = resolveRepoIdentity(sub, {});
    expect(b.repositoryId).toBe(a.repositoryId);
    expect(fs.realpathSync(b.rootPath)).toBe(fs.realpathSync(a.rootPath));
  });

  it('a worktree of a repo with no remote shares the id', () => {
    const r = makeRepo();
    const wt = path.join(os.tmpdir(), `ctx-wt-${Date.now()}`);
    created.push(wt);
    git(r, ['worktree', 'add', wt, '-b', 'feature']);
    const a = resolveRepoIdentity(wt, {});
    const b = resolveRepoIdentity(r, {});
    expect(a.repositoryId).toBe(b.repositoryId);
    expect(a.repositoryId).toMatch(/^local:[0-9a-f]{16}$/);
    expect(a.source).toBe('git-local');
    expect(a.branch).toBe('feature');
    expect(a.remoteUrl).toBeUndefined();
  });

  it('two unrelated repos get different ids', () => {
    expect(resolveRepoIdentity(makeRepo(), {}).repositoryId).not.toBe(
      resolveRepoIdentity(makeRepo(), {}).repositoryId,
    );
  });

  it('a committed .context-workspace.json wins over the remote', () => {
    const r = makeRepo('git@github.com:fork/app.git');
    fs.writeFileSync(path.join(r, '.context-workspace.json'), JSON.stringify({ repositoryId: 'team-app' }));
    expect(resolveRepoIdentity(r, {})).toMatchObject({
      repositoryId: 'team-app',
      source: 'file',
      remoteUrl: 'github.com/fork/app',
    });
  });

  it('malformed or non-string repositoryId in the file is ignored', () => {
    const r = makeRepo('git@github.com:acme/app.git');
    const f = path.join(r, '.context-workspace.json');
    fs.writeFileSync(f, '{not json');
    expect(resolveRepoIdentity(r, {}).source).toBe('remote');
    fs.writeFileSync(f, JSON.stringify({ repositoryId: 42 }));
    expect(resolveRepoIdentity(r, {}).source).toBe('remote');
    fs.writeFileSync(f, JSON.stringify({ repositoryId: '' }));
    expect(resolveRepoIdentity(r, {}).source).toBe('remote');
  });

  it('env wins over everything', () => {
    const r = makeRepo('git@github.com:acme/app.git');
    fs.writeFileSync(path.join(r, '.context-workspace.json'), JSON.stringify({ repositoryId: 'team-app' }));
    expect(resolveRepoIdentity(r, { CONTEXT_REPOSITORY_ID: 'forced' })).toMatchObject({
      repositoryId: 'forced',
      source: 'env',
    });
  });

  it('falls back to the alphabetically first remote when there is no origin', () => {
    const r = makeRepo();
    git(r, ['remote', 'add', 'zeta', 'https://example.com/z/z.git']);
    git(r, ['remote', 'add', 'alpha', 'https://example.com/a/a.git']);
    expect(resolveRepoIdentity(r, {}).repositoryId).toBe('git:example.com/a/a');
  });

  it.each([
    'https://user:tok3n@bad host/acme/app',
    'https://user:tok3n@github.com:99999/acme/app',
    'https://user:pa/ss@github.com/a/b',
  ])('never keeps credentials from a malformed origin %j', (url) => {
    const r = makeRepo(url);
    const id = resolveRepoIdentity(r, {});
    expect(id.source).toBe('remote');
    for (const v of [id.repositoryId, id.remoteUrl ?? '']) {
      expect(v).not.toMatch(/tok3n|pa\/ss|user:|@|https?:\/\//);
    }
  });

  it('omits branch when HEAD is detached', () => {
    const r = makeRepo();
    git(r, ['checkout', '--detach']);
    expect(resolveRepoIdentity(r, {}).branch).toBeUndefined();
  });

  it('a repository in the user folder does not make one project of everything below it', () => {
    const home = makeRepo('https://github.com/me/dotfiles');
    const [one, two, real] = ['one', 'two', 'real'].map((name) => path.join(home, name)) as [string, string, string];
    for (const dir of [one, two, real]) fs.mkdirSync(dir);
    git(real, ['init']);
    expect(resolveRepoIdentity(one).repositoryId).toBe('git:github.com/me/dotfiles');

    vi.spyOn(os, 'homedir').mockReturnValue(home);
    const [a, b, c] = [resolveRepoIdentity(one), resolveRepoIdentity(two), resolveRepoIdentity(real)];
    vi.restoreAllMocks();
    expect(a).toMatchObject({ source: 'directory', rootPath: fs.realpathSync.native(one) });
    expect(a).not.toHaveProperty('remoteUrl');
    expect(b.repositoryId).not.toBe(a.repositoryId);
    expect(c.source).toBe('git-local');
  });

  it('the user folder, a drive and program folders are no projects, unless there is a repository', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-repo-id-'));
    created.push(outside);
    vi.stubEnv('GIT_CEILING_DIRECTORIES', fs.realpathSync.native(outside));
    const programs = path.join(outside, 'Programs');
    const app = path.join(programs, 'Editor');
    fs.mkdirSync(app, { recursive: true });
    const env = { ...process.env, LOCALAPPDATA: outside };
    expect(isProjectFolder(outside, env)).toBe(true);
    expect(isProjectFolder(os.homedir(), env)).toBe(false);
    expect(isProjectFolder(path.parse(outside).root, env)).toBe(false);
    if (process.platform === 'win32') {
      expect(isProjectFolder(app, env)).toBe(false);
      expect(isProjectFolder(programs, env)).toBe(false);
      git(app, ['init']);
      expect(isProjectFolder(app, env)).toBe(true);
    } else {
      expect(isProjectFolder('/usr/share', env)).toBe(false);
    }
  });

  it('a non-git directory falls back to dir:', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nogit-'));
    created.push(d);
    // The OS temp dir may itself sit inside a git repository (e.g. a repo at the home dir).
    vi.stubEnv('GIT_CEILING_DIRECTORIES', fs.realpathSync.native(os.tmpdir()));
    const id = resolveRepoIdentity(d, {});
    expect(id.repositoryId).toMatch(/^dir:[0-9a-f]{16}$/);
    expect(id.source).toBe('directory');
    expect(id.rootPath).toBe(fs.realpathSync.native(d));
  });
});

describe('context home and storage dir', () => {
  it('storage dir is under the context home and filesystem-safe', () => {
    expect(repoStorageDir('/h', 'git:github.com/acme/app')).toMatch(/^[\\/]h[\\/]repos[\\/][0-9a-f]{16}$/);
  });

  it('resolveContextHome prefers CONTEXT_HOME, then RUNTIME_DATA_DIR, then ~/.context-runtime', () => {
    expect(resolveContextHome({ CONTEXT_HOME: '/a', RUNTIME_DATA_DIR: '/b' })).toBe('/a');
    expect(resolveContextHome({ RUNTIME_DATA_DIR: '/b' })).toBe('/b');
    expect(resolveContextHome({})).toBe(path.join(os.homedir(), '.context-runtime'));
  });
});
