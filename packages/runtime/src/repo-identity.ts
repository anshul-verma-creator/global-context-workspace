import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface RepoIdentity {
  /** 'git:github.com/acme/app' | 'local:<16 hex>' | 'dir:<16 hex>' | env/file value verbatim */
  repositoryId: string;
  /** Worktree top level, or cwd when not in git. */
  rootPath: string;
  source: 'env' | 'file' | 'remote' | 'git-local' | 'directory';
  /** Canonical form, no credentials. */
  remoteUrl?: string;
  branch?: string;
}

const CONFIG_FILE = '.context-workspace.json';

function sha16(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function runGit(cwd: string, args: string[]): string | undefined {
  try {
    const out = execFileSync('git', args, {
      cwd,
      // On a busy computer it takes seconds. Without its answer the folder would count as another project.
      timeout: 10_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.toString('utf8').trim();
  } catch {
    return undefined;
  }
}

function realpath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** `host/path`, lower-cased, without scheme, credentials, port, `.git` or trailing `/`. Never throws. */
export function canonicalizeRemoteUrl(url: string): string {
  const trimmed = url.trim();
  let host: string | undefined;
  let repoPath: string | undefined;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      host = u.hostname;
      repoPath = u.pathname;
    } catch {
      // fall through to the unparseable fallback
    }
  } else {
    const scp = /^(?:[^@/:]+@)?([^@/:]+):([^@]+)$/.exec(trimmed);
    if (scp?.[1] !== undefined && scp[2] !== undefined) {
      host = scp[1];
      repoPath = scp[2];
    }
  }

  if (host !== undefined && host !== '' && repoPath !== undefined) {
    const cleanPath = repoPath
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
      .replace(/\.git$/i, '')
      .replace(/\/+$/, '');
    return `${host}/${cleanPath}`.toLowerCase();
  }
  // Unparseable: drop the scheme and everything up to the LAST '@' (userinfo may contain '/').
  // Losing part of a malformed path is acceptable; keeping a secret is not.
  return trimmed
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^.*@/s, '')
    .toLowerCase();
}

function readFileId(rootPath: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(rootPath, CONFIG_FILE), 'utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      const id = (parsed as Record<string, unknown>)['repositoryId'];
      if (typeof id === 'string' && id.length > 0) return id;
    }
  } catch {
    // unreadable or malformed: ignore
  }
  return undefined;
}

function findRemote(cwd: string): string | undefined {
  const names = (runGit(cwd, ['remote']) ?? '')
    .split(/\r?\n/)
    .map((n) => n.trim())
    .filter(Boolean)
    .sort();
  const name = names.includes('origin') ? 'origin' : names[0];
  if (name === undefined) return undefined;
  const raw = runGit(cwd, ['remote', 'get-url', name]);
  return raw !== undefined && raw !== '' ? canonicalizeRemoteUrl(raw) : undefined;
}

/**
 * A `git init` run by mistake in the user's own folder, or one that keeps dotfiles, would make a single
 * project of everything below it.
 */
export function isUserFolder(dir: string): boolean {
  return realpath(dir) === realpath(os.homedir());
}

/** Where programs are installed. An app that starts its servers before a project is chosen often does so there. */
function programFolders(env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== 'win32') return ['/Applications', '/Library', '/System', '/bin', '/opt', '/snap', '/usr'];
  const local = env['LOCALAPPDATA'];
  return [
    ...(local !== undefined ? [path.join(local, 'Programs')] : []),
    ...['ProgramFiles', 'ProgramFiles(x86)', 'SystemRoot'].flatMap((name) => env[name] ?? []),
  ];
}

/** False for the user folder, the top of a drive and program folders, unless there is a repository. */
export function isProjectFolder(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (resolveRepoIdentity(dir, env).source !== 'directory') return true;
  const folder = realpath(dir);
  if (isUserFolder(folder) || path.dirname(folder) === folder) return false;
  return !programFolders(env).some((programs) => {
    const inside = path.relative(realpath(programs), folder);
    return !inside.startsWith('..') && !path.isAbsolute(inside);
  });
}

let remembered: Map<string, RepoIdentity> | undefined;

/** For a process that lives for a single question, such as a hook. Asking git again takes longer than all the rest. */
export function rememberRepoIdentities(): void {
  remembered ??= new Map();
}

export function resolveRepoIdentity(cwd: string, env: NodeJS.ProcessEnv = process.env): RepoIdentity {
  const key = `${env['CONTEXT_REPOSITORY_ID'] ?? ''}\n${cwd}`;
  const repo = remembered?.get(key) ?? askGit(cwd, env);
  remembered?.set(key, repo);
  return repo;
}

function askGit(cwd: string, env: NodeJS.ProcessEnv): RepoIdentity {
  const topLevel = runGit(cwd, ['rev-parse', '--show-toplevel']);
  const inGit = topLevel !== undefined && topLevel.length > 0 && !isUserFolder(path.resolve(cwd, topLevel));
  const rootPath = inGit ? realpath(path.resolve(cwd, topLevel)) : realpath(cwd);

  const base: { rootPath: string; remoteUrl?: string; branch?: string } = { rootPath };
  if (inGit) {
    const remote = findRemote(cwd);
    if (remote !== undefined) base.remoteUrl = remote;
    const branch = runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch !== undefined && branch !== '' && branch !== 'HEAD') base.branch = branch;
  }

  const envId = env['CONTEXT_REPOSITORY_ID'];
  if (envId !== undefined && envId !== '') return { ...base, repositoryId: envId, source: 'env' };

  const fileId = readFileId(rootPath);
  if (fileId !== undefined) return { ...base, repositoryId: fileId, source: 'file' };

  if (base.remoteUrl !== undefined) return { ...base, repositoryId: `git:${base.remoteUrl}`, source: 'remote' };

  if (inGit) {
    const common = runGit(cwd, ['rev-parse', '--git-common-dir']);
    if (common !== undefined && common !== '') {
      return {
        ...base,
        repositoryId: `local:${sha16(realpath(path.resolve(cwd, common)))}`,
        source: 'git-local',
      };
    }
  }

  return { ...base, repositoryId: `dir:${sha16(realpath(cwd))}`, source: 'directory' };
}

/** CONTEXT_HOME ?? RUNTIME_DATA_DIR ?? ~/.context-runtime */
export function resolveContextHome(env: NodeJS.ProcessEnv = process.env): string {
  const pick = (v: string | undefined): string | undefined => (v !== undefined && v !== '' ? v : undefined);
  return pick(env['CONTEXT_HOME']) ?? pick(env['RUNTIME_DATA_DIR']) ?? path.join(os.homedir(), '.context-runtime');
}

/** `<home>/repos/<first 16 hex of sha256(repositoryId)>` */
export function repoStorageDir(contextHome: string, repositoryId: string): string {
  return path.join(contextHome, 'repos', sha16(repositoryId));
}
