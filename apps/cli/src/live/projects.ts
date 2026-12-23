import fs from 'node:fs';
import path from 'node:path';
import type { LocalRepository } from '@context-workspace/database';
import { ContextRuntime, resolveContextHome } from '@context-workspace/runtime';
import { liveState } from './live-state.js';
import type { LiveState } from './live-state.js';

export interface LiveProject extends LiveState {
  /** Repository id. */
  id: string;
  name: string;
  path: string;
}

/** A store nobody seemed to use is opened again this often, in case its files did not show the change. */
const RECHECK_MS = 15_000;

/** The main checkout: worktrees that Claude Code makes lie inside it. */
function mainFolder(rootPath: string): string {
  return rootPath.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '');
}

function projectName(repository: LocalRepository): string {
  const address = repository.remoteUrl ?? mainFolder(repository.rootPath).replace(/\\/g, '/');
  return path.posix.basename(address) || repository.name;
}

function stampOf(dbPath: string): string | undefined {
  const [db, wal] = [dbPath, `${dbPath}-wal`].map((file) => fs.statSync(file, { throwIfNoEntry: false }));
  if (db === undefined) return undefined;
  return [db, wal].map((stat) => `${String(stat?.mtimeMs)} ${String(stat?.size)}`).join(' ');
}

interface Watched {
  /** Kept open only while an agent is there, so that hundreds of old projects cost nothing. */
  runtime?: ContextRuntime;
  stamp?: string | undefined;
  checkedAt: number;
}

/** Every project on this computer in which an agent runs or still holds a file. */
export class ProjectWatcher {
  private readonly stores = new Map<string, Watched>();

  constructor(private readonly env: NodeJS.ProcessEnv) {}

  private dbPaths(): string[] {
    const configured = this.env['CONTEXT_DB_PATH'];
    if (configured !== undefined && configured !== '') return fs.existsSync(configured) ? [configured] : [];
    const repos = path.join(resolveContextHome(this.env), 'repos');
    if (!fs.existsSync(repos)) return [];
    return fs
      .readdirSync(repos)
      .map((dir) => path.join(repos, dir, 'local.db'))
      .filter((file) => fs.existsSync(file));
  }

  look(now: number): LiveProject[] {
    const dbPaths = this.dbPaths();
    for (const [dbPath, { runtime }] of this.stores) {
      if (dbPaths.includes(dbPath)) continue;
      runtime?.db.close();
      this.stores.delete(dbPath);
    }
    return dbPaths.flatMap((dbPath) => this.lookInto(dbPath, now)).sort((a, b) => a.id.localeCompare(b.id));
  }

  private lookInto(dbPath: string, now: number): LiveProject[] {
    const watched = this.stores.get(dbPath) ?? { checkedAt: 0 };
    this.stores.set(dbPath, watched);
    if (watched.runtime === undefined && now - watched.checkedAt < RECHECK_MS && stampOf(dbPath) === watched.stamp) return [];
    watched.checkedAt = now;

    let projects: LiveProject[] = [];
    try {
      const runtime = (watched.runtime ??= new ContextRuntime({ dbPath }));
      projects = runtime.repositories
        .list()
        .map((repository) => ({
          id: repository.id,
          name: projectName(repository),
          path: mainFolder(repository.rootPath),
          ...liveState({ repositoryId: repository.id, runtime }, now),
        }))
        .filter((project) => project.agents.length > 0);
    } catch (err) {
      // One damaged store must not hide the other projects.
      process.stderr.write(`context: ${dbPath} could not be read: ${String(err)}\n`);
    }
    if (projects.length === 0) {
      watched.runtime?.db.close();
      delete watched.runtime;
      // Closing the last connection changes the files, so this is read afterwards.
      watched.stamp = stampOf(dbPath);
    }
    return projects;
  }

  close(): void {
    for (const { runtime } of this.stores.values()) runtime?.db.close();
    this.stores.clear();
  }
}
