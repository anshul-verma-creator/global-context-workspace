import fs from 'node:fs';
import path from 'node:path';
import { repoStorageDir, resolveContextHome, resolveRepoIdentity } from './repo-identity.js';
import type { RepoIdentity } from './repo-identity.js';
import { ContextRuntime } from './runtime.js';

/** The one store all agents of a repository share. The runtime is not started; whoever opened it closes it. */
export interface RepoStore {
  repo: RepoIdentity;
  dbPath: string;
  runtime: ContextRuntime;
}

export function repoStorePath(repo: RepoIdentity, env: NodeJS.ProcessEnv): string {
  const configured = env['CONTEXT_DB_PATH'];
  if (configured !== undefined && configured !== '') return configured;
  return path.join(repoStorageDir(resolveContextHome(env), repo.repositoryId), 'local.db');
}

function readRootPaths(metaPath: string): string[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      const paths = (parsed as Record<string, unknown>)['rootPaths'];
      if (Array.isArray(paths)) return paths.filter((p): p is string => typeof p === 'string');
    }
  } catch {
    // missing or malformed: start again
  }
  return [];
}

/** Best effort: the file only helps a human find which repository a storage directory belongs to. */
function writeRepoMeta(dir: string, repo: RepoIdentity): void {
  try {
    const metaPath = path.join(dir, 'repo.meta');
    const rootPaths = [...new Set([...readRootPaths(metaPath), repo.rootPath])];
    const meta = {
      repositoryId: repo.repositoryId,
      remoteUrl: repo.remoteUrl ?? null,
      rootPaths,
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  } catch {
    // never fail startup over a convenience file
  }
}

function ensureRepositoryRow(runtime: ContextRuntime, repo: RepoIdentity): void {
  if (runtime.repositories.getById(repo.repositoryId) !== undefined) return;
  try {
    runtime.repositories.create({
      id: repo.repositoryId,
      workspaceId: 'local',
      rootPath: repo.rootPath,
      name: path.basename(repo.rootPath) || repo.repositoryId,
      ...(repo.remoteUrl !== undefined ? { remoteUrl: repo.remoteUrl } : {}),
    });
  } catch (err) {
    // Another agent process started at the same moment and created the row first.
    if (runtime.repositories.getById(repo.repositoryId) === undefined) throw err;
  }
}

/** Opens the store of the repository at `cwd`, creating it on first use. */
export function openRepoStore(input: { cwd: string; env: NodeJS.ProcessEnv }): RepoStore {
  const repo = resolveRepoIdentity(input.cwd, input.env);
  const dbPath = repoStorePath(repo, input.env);
  const storageDir = path.dirname(dbPath);
  fs.mkdirSync(storageDir, { recursive: true });
  writeRepoMeta(storageDir, repo);

  const runtime = new ContextRuntime({ dbPath });
  try {
    ensureRepositoryRow(runtime, repo);
  } catch (err) {
    runtime.db.close();
    throw err;
  }
  return { repo, dbPath, runtime };
}

/** Undefined, and nothing is created, when no agent has opened this repository yet. */
export function openExistingRepoStore(repo: RepoIdentity, env: NodeJS.ProcessEnv): RepoStore | undefined {
  const dbPath = repoStorePath(repo, env);
  if (!fs.existsSync(dbPath)) return undefined;
  return { repo, dbPath, runtime: new ContextRuntime({ dbPath }) };
}
