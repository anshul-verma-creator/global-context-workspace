import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalDb, PluginUsesStore, SessionsStore } from '@context-workspace/database';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli, type CliResult } from './helpers/context-cli.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** `context hook tool-use` as Claude Code runs it, next to a real MCP server. Run `pnpm build` first. */

let home: string;
let repo: string;
let alice: StdioAgent | undefined;

function use(session: string, over: { stdin?: string } = {}): Promise<CliResult> {
  return runContextCli(['hook', 'tool-use'], {
    cwd: repo,
    env: { CONTEXT_HOME: home, CLAUDE_PROJECT_DIR: repo, CLAUDE_PID: '1' },
    stdin:
      over.stdin ??
      JSON.stringify({ session_id: session, cwd: repo, tool_name: 'Skill', tool_input: { skill: 'figma:use', args: 'a secret plan' } }),
  });
}

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  alice = undefined;
});
afterEach(async () => {
  await alice?.stop();
  removeFixtures();
}, 30_000);

describe('tool-use hook', { timeout: 30_000 }, () => {
  it('notes the name of the plugin for the session, and nothing of what it was asked', async () => {
    alice = await spawnAgent({ cwd: repo, home, user: 'alice', clientName: 'claude-code', env: { CLAUDE_CODE_SESSION_ID: 'alice' } });
    expect(await use('alice')).toMatchObject({ code: 0, stdout: '', stderr: '' });

    const [dir = ''] = fs.readdirSync(path.join(home, 'repos'));
    const store = new LocalDb({ dbPath: path.join(home, 'repos', dir, 'local.db') });
    const session = new SessionsStore(store.db).findByNativeSessionId('alice');
    const uses = new PluginUsesStore(store.db).listSince(session?.id ?? '', 0);
    store.close();
    expect(uses).toEqual([{ name: 'figma', kind: 'plugin', lastUsedAt: expect.any(Number) as number }]);
    expect(JSON.stringify(uses)).not.toContain('secret');
  });

  it('is silent, and creates no store, in a project no agent has opened', async () => {
    expect(await use('bob')).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('is silent when it cannot read its input', async () => {
    expect(await use('bob', { stdin: 'not json' })).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });
});
