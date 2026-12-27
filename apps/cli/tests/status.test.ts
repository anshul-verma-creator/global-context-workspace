import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContextWriter, identityFromSession, openRepoStore } from '@context-workspace/runtime';
import { statusText } from '../src/status.js';

/** No process ever has this number. That of one that has just ended is soon given to another. */
const NOBODY = 2_000_000_000;

let tmp: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-status-'));
  env = { CONTEXT_HOME: path.join(tmp, 'home'), CONTEXT_REPOSITORY_ID: 'status-test' };
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('context status', () => {
  it('says so when no agent has opened the repository, and creates nothing', () => {
    const text = statusText({ cwd: tmp, env, now: Date.now() });
    expect(text).toContain('Repository: status-test');
    expect(text).toContain('No agent has opened this repository yet');
    expect(fs.existsSync(path.join(tmp, 'home'))).toBe(false);
  });

  it('lists running agents, leases and intents, and leaves out an agent whose client is gone', () => {
    const now = Date.now();
    const { runtime, repo, dbPath } = openRepoStore({ cwd: tmp, env });
    const capsule = runtime.capsules.create({ repositoryId: repo.repositoryId, name: 'c' });
    const session = (user: string, hostPid: number): ReturnType<typeof identityFromSession> =>
      identityFromSession(
        runtime.rawSessions.create({ capsuleId: capsule.id, userId: user, deviceId: 'd', agentId: `claude-code:${user}@d`, hostPid }),
      );
    const alice = session('alice', process.pid);
    const gone = session('gone', NOBODY);
    const lease = { repositoryId: repo.repositoryId, agentId: alice.agentId, holderLabel: alice.label, sessionId: alice.sessionId, ttlMs: 60_000, now };
    runtime.leases.acquire({ ...lease, resource: 'src/asked.ts' }, () => []);
    runtime.leases.acquire({ ...lease, resource: 'src/edited.ts', source: 'hook' }, () => []);
    new ContextWriter(runtime, repo, alice, capsule.id).write('intent.declared', {
      kind: 'intent.declared',
      description: 'rewrite retries',
      resources: ['src/retry.ts'],
    });
    runtime.db.close();

    const text = statusText({ cwd: tmp, env, now });
    const until = new Date(now + 60_000).toISOString();
    expect(text).toContain(`Store:      ${dbPath}`);
    expect(text).toContain(`Agents running (1)\n  ${alice.label}`);
    expect(text).not.toContain(gone.label);
    expect(text).toContain(`Leases (2)\n  src/asked.ts  ${alice.label}  until ${until}\n  src/edited.ts  ${alice.label}  until ${until}  (taken by editing)`);
    expect(text).toContain(`Intents (1)\n  src/retry.ts  ${alice.label}: rewrite retries`);
  });
});
