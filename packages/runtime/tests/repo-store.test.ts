import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openExistingRepoStore, openRepoStore } from '../src/repo-store.js';
import { resolveRepoIdentity } from '../src/repo-identity.js';

describe('repository store', () => {
  let tmp: string;
  let env: NodeJS.ProcessEnv;
  let project: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-repo-store-'));
    project = path.join(tmp, 'project');
    fs.mkdirSync(project);
    env = { CONTEXT_HOME: path.join(tmp, 'home'), CONTEXT_REPOSITORY_ID: 'store-test' };
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('finds nothing, and creates nothing, before any agent has opened the repository', () => {
    expect(openExistingRepoStore(resolveRepoIdentity(project, env), env)).toBeUndefined();
    expect(fs.existsSync(path.join(tmp, 'home'))).toBe(false);
  });

  it('opens the same store an agent opened', () => {
    const agent = openRepoStore({ cwd: project, env });
    const existing = openExistingRepoStore(agent.repo, env);
    try {
      expect(existing?.dbPath).toBe(agent.dbPath);
      expect(existing?.runtime.repositories.getById('store-test')?.rootPath).toBe(agent.repo.rootPath);
    } finally {
      existing?.runtime.db.close();
      agent.runtime.db.close();
    }
  });

  it('uses CONTEXT_DB_PATH when it is set', () => {
    const dbPath = path.join(tmp, 'elsewhere', 'my.db');
    const store = openRepoStore({ cwd: project, env: { ...env, CONTEXT_DB_PATH: dbPath } });
    store.runtime.db.close();
    expect(store.dbPath).toBe(dbPath);
    expect(fs.existsSync(dbPath)).toBe(true);
  });
});
