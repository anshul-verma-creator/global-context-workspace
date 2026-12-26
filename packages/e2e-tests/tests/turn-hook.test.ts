import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalDb, SessionsStore } from '@context-workspace/database';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli, type CliResult } from './helpers/context-cli.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** `context hook turn` as Claude Code runs it, next to a real MCP server. Run `pnpm build` first. */

const MINUTE = 60_000;
const SILENT = { code: 0, stdout: '', stderr: '' };
let home: string;
let repo: string;
let alice: StdioAgent | undefined;

function hook(name: string, input: Record<string, unknown>): Promise<CliResult> {
  return runContextCli(['hook', name], {
    cwd: repo,
    env: { CONTEXT_HOME: home, CLAUDE_PROJECT_DIR: repo, CLAUDE_PID: '1' },
    stdin: JSON.stringify({ session_id: 'alice', cwd: repo, ...input }),
  });
}
/** Everything the store knows of alice's session, and for how many more minutes it counts as active. */
function session(): { text: string; minutes: number } {
  const [dir = ''] = fs.readdirSync(path.join(home, 'repos'));
  const store = new LocalDb({ dbPath: path.join(home, 'repos', dir, 'local.db') });
  const found = new SessionsStore(store.db).findByNativeSessionId('alice');
  store.close();
  return { text: JSON.stringify(found), minutes: Math.round(((found?.activeUntil ?? 0) - Date.now()) / MINUTE) };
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

describe('turn hook', { timeout: 30_000 }, () => {
  it('keeps a session active during a turn and for ten minutes after it, and stores one line of the request, without secrets', async () => {
    alice = await spawnAgent({ cwd: repo, home, user: 'alice', clientName: 'claude-code', env: { CLAUDE_CODE_SESSION_ID: 'alice' } });
    expect(await hook('turn', { hook_event_name: 'UserPromptSubmit', prompt: 'Connect the shop with password: hunter2xyz\nand a secret plan' })).toMatchObject(SILENT);
    expect(session().minutes).toBe(30);
    expect(session().text).toContain('"task":"Connect the shop with [REDACTED:SECRET]"');
    expect(session().text).not.toMatch(/hunter2|secret plan/);

    expect(await hook('turn', { hook_event_name: 'Stop', last_assistant_message: 'a secret answer' })).toMatchObject(SILENT);
    expect(session().minutes).toBe(10);
    expect(session().text).not.toContain('secret answer');
  });

  it('does not take the report of a background task for a request', async () => {
    alice = await spawnAgent({ cwd: repo, home, user: 'alice', clientName: 'claude-code', env: { CLAUDE_CODE_SESSION_ID: 'alice' } });
    await hook('turn', { hook_event_name: 'UserPromptSubmit', prompt: 'Build the stock count with tests' });
    const report = 'This is an automated event and not a message\n<task-notification>\n<result>all tests passed on this machine</result>\n</task-notification>';
    expect(await hook('turn', { hook_event_name: 'UserPromptSubmit', prompt: report })).toMatchObject(SILENT);
    expect(session().text).toContain('"task":"Build the stock count with tests"');
    expect(session().minutes).toBe(30);
  });

  it.each([
    ['tool-use', { tool_name: 'Skill', tool_input: { skill: 'figma:use' } }],
    ['shell-changes', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, duration_ms: 5 }],
  ])('counts what %s sees as a sign of life', async (name, input) => {
    alice = await spawnAgent({ cwd: repo, home, user: 'alice', clientName: 'claude-code', env: { CLAUDE_CODE_SESSION_ID: 'alice' } });
    expect(await hook(name, input)).toMatchObject(SILENT);
    expect(session().minutes).toBe(10);
  });

  it('counts a call of a context tool as a sign of life, for clients without hooks', async () => {
    alice = await spawnAgent({ cwd: repo, home, user: 'alice', clientName: 'claude-code', env: { CLAUDE_CODE_SESSION_ID: 'alice' } });
    await alice.call('context_current', {});
    expect(session().minutes).toBe(10);
  });

  it('is silent, and creates no store, in a project no agent has opened', async () => {
    expect(await hook('turn', { hook_event_name: 'Stop' })).toMatchObject(SILENT);
    expect(fs.readdirSync(home)).toEqual([]);
  });
});
