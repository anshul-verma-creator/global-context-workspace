import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalDb } from '@context-workspace/database';
import fs from 'node:fs';
import path from 'node:path';
import { spawnAntigravity, type Antigravity } from './helpers/antigravity.js';
import { runContextCli } from './helpers/context-cli.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/**
 * `context hook antigravity`, started through a shell by a stand-in for Antigravity that also started a real server of
 * ours. Run `pnpm build` first.
 */

const ALLOWED = { decision: 'allow' };
let home: string;
let repo: string;
let agents: StdioAgent[];

async function antigravity(user: string): Promise<Antigravity> {
  const started = await spawnAntigravity({ cwd: repo, home, user });
  agents.push(started);
  return started;
}
async function claude(user: string): Promise<StdioAgent> {
  const started = await spawnAgent({ cwd: repo, home, user, clientName: 'claude-code', env: { CLAUDE_CODE_SESSION_ID: user } });
  agents.push(started);
  return started;
}
const lease = async (agent: StdioAgent, resource: string): Promise<string> => (await agent.call('context_lease', { action: 'acquire', resource })).text;
const message = (agent: Antigravity, lastUserInput: string, chat?: string): Promise<unknown> =>
  agent.hook('PreInvocation', { invocationNum: 0, initialNumSteps: 1, lastUserInput }, chat).then((answer) => JSON.stringify(answer['injectSteps'] ?? ''));

/** What the store says of the only session in it. */
function status(): string | undefined {
  const [dir = ''] = fs.readdirSync(path.join(home, 'repos'));
  const store = new LocalDb({ dbPath: path.join(home, 'repos', dir, 'local.db') });
  const row = store.db.prepare<[], { status: string }>('SELECT status FROM sessions').get();
  store.close();
  return row?.status;
}

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  agents = [];
});
afterEach(async () => {
  await Promise.all(agents.map((agent) => agent.stop()));
  removeFixtures();
}, 30_000);

describe('Antigravity hook', { timeout: 60_000 }, () => {
  it('reserves the files it creates and tells the others its task, although its model never calls our tools', async () => {
    const [ag, bob] = await Promise.all([antigravity('ann'), claude('bob')]);
    expect(await message(ag, 'Build the cash drawer with a day closing')).toContain('reserved for you automatically');
    expect(await ag.edit('src/new.ts')).toEqual(ALLOWED);
    expect(await lease(bob, 'src/new.ts')).toMatch(/^BLOCKED: antigravity \(ann\)/);
    expect((await bob.call('context_current', {})).text).toMatch(/antigravity \(ann\) #.{4}: Build the cash drawer with a day closing; changing src\/new\.ts/);

    // The model's own calls go to the same session.
    expect((await ag.call('context_lease', { action: 'check', resource: 'src/new.ts' })).text).toMatch(/^Held: you hold/);
    await ag.stop();
    expect(await lease(bob, 'src/new.ts')).toMatch(/^Lease acquired/);
  });

  it('refuses a file that another agent holds, and asks the user about a folder', async () => {
    const [ag, bob] = await Promise.all([antigravity('ann'), claude('bob')]);
    await lease(bob, 'a.ts');
    await lease(bob, 'src');
    expect(await ag.edit('a.ts')).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/^BLOCKED: claude-code \(bob\)/) as string });
    expect(await ag.edit('src/b.ts')).toMatchObject({ decision: 'force_ask' });
    expect(await ag.edit('c.ts')).toEqual(ALLOWED);
  });

  it('reserves what a terminal command changed, and brings news with its result', async () => {
    const [ag, bob] = await Promise.all([antigravity('ann'), claude('bob')]);
    await message(ag, 'Build the cash drawer with a day closing');
    await bob.call('context_report_decision', { decision: 'Amounts are in paise' });
    const toolCall = { id: 'run-1', name: 'run_command', args: { CommandLine: 'node make.js' } };
    expect(await ag.hook('PreToolUse', { toolCall })).toEqual(ALLOWED);
    fs.writeFileSync(path.join(repo, 'made.ts'), 'x');
    const { overwriteResult } = await ag.hook('PostToolUse', { toolCall, result: 'exit code 0', error: '' });
    expect(overwriteResult).toMatch(/^exit code 0\n\n.*\nNEW DECISION \[.{8}\] by claude-code \(bob\).*Amounts are in paise$/s);
    expect(await lease(bob, 'made.ts')).toMatch(/^BLOCKED: antigravity \(ann\)/);
    expect(await ag.hook('PostToolUse', { toolCall, result: 'x', error: '' })).toEqual({});
  });

  it('tells two Antigravities that run at the same time apart', async () => {
    const [one, two] = await Promise.all([antigravity('ann'), antigravity('tom')]);
    expect(await one.edit('a.ts', 'chat-1')).toEqual(ALLOWED);
    expect(await two.edit('a.ts', 'chat-2')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('antigravity (ann)') as string });
    expect(await one.edit('a.ts', 'chat-3')).toEqual(ALLOWED);
  });

  it('keeps its files when our server stops or starts again, for as long as the program runs', async () => {
    const [ag, bob] = await Promise.all([antigravity('ann'), claude('bob')]);
    await ag.edit('a.ts');
    await ag.call('context_current', {});
    await ag.restartServer();
    expect(await lease(bob, 'a.ts')).toMatch(/^BLOCKED: antigravity \(ann\)/);
    expect(await ag.edit('a.ts')).toEqual(ALLOWED);
    ag.kill();
    await ag.exited;
    expect(await lease(bob, 'a.ts')).toMatch(/^Lease acquired/);
  });

  it('reserves files in every project of the window', async () => {
    const other = makeRepo();
    const [ag, bob] = await Promise.all([antigravity('ann'), spawnAgent({ cwd: other, home, user: 'bob', clientName: 'cursor' })]);
    agents.push(bob);
    const toolCall = { id: 'call', name: 'write_file', args: { Path: path.join(other, 'b.ts') } };
    expect(await ag.hook('PreToolUse', { toolCall, workspacePaths: [repo, other] })).toEqual(ALLOWED);
    expect(await lease(bob, 'b.ts')).toMatch(/^BLOCKED: antigravity \(ann\)/);
  });

  it('is at work until the last of its chats has ended its turn', async () => {
    const ag = await antigravity('ann');
    const end = { fullyIdle: true, error: '', terminationReason: 'NO_TOOL_CALL' };
    await message(ag, 'Build the cash drawer with a day closing', 'one');
    await message(ag, 'What does this project do at all?', 'two');
    await ag.hook('Stop', end, 'two');
    expect(status()).toBe('active');
    await ag.hook('Stop', end, 'one');
    expect(status()).toBe('idle');
  });

  it('does not take the request of a helper for a new task, nor its end for the end of the work', async () => {
    const [ag, bob] = await Promise.all([antigravity('ann'), claude('bob')]);
    await message(ag, 'Build the cash drawer with a day closing');
    const helper = { rootConversationId: 'chat-1', invocationNum: 0, initialNumSteps: 1, lastUserInput: 'Read all the files of this project' };
    expect(await ag.hook('PreInvocation', helper, 'helper')).toEqual({});
    expect(await ag.hook('Stop', { ...helper, fullyIdle: true, error: '', terminationReason: 'NO_TOOL_CALL' }, 'helper')).toEqual({});
    expect((await bob.call('context_current', {})).text).toContain('Build the cash drawer');
  });

  /** Without our server: the hook alone, as a child of the test runner. */
  const alone = async (input: Record<string, unknown>): Promise<unknown> => {
    const stdin = JSON.stringify({ conversationId: 'c', cwd: repo, workspacePaths: [repo], ...input });
    const { code, stdout, stderr } = await runContextCli(['hook', 'antigravity'], { cwd: repo, env: { CONTEXT_HOME: home, CONTEXT_USER: 'ann' }, stdin });
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    return JSON.parse(stdout) as unknown;
  };
  const toolCall = { id: '1', name: 'write_file', args: {} };

  it('reserves files although our server is not connected', async () => {
    expect(await alone({ hookEventName: 'PreToolUse', toolCall: { ...toolCall, args: { Path: path.join(repo, 'a.ts') } } })).toEqual(ALLOWED);
    expect(await lease(await claude('bob'), 'a.ts')).toMatch(/^BLOCKED: antigravity \(ann\)/);
  });

  it('has no opinion when it cannot find out which program it belongs to', async () => {
    const stdin = JSON.stringify({ conversationId: 'c', cwd: repo, workspacePaths: [repo], hookEventName: 'PreToolUse', toolCall: { ...toolCall, args: { Path: path.join(repo, 'a.ts') } } });
    const env = Object.fromEntries(Object.keys(process.env).filter((name) => /^path$/i.test(name)).map((name) => [name, '']));
    expect(await runContextCli(['hook', 'antigravity'], { cwd: repo, env: { ...env, CONTEXT_HOME: home }, stdin })).toEqual({ code: 0, stdout: '{"decision":"allow"}', stderr: '' });
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('has no opinion, and creates no store, when the chat has no project or nothing changes', async () => {
    expect(await alone({ hookEventName: 'PreToolUse', toolCall, workspacePaths: [] })).toEqual(ALLOWED);
    expect(await alone({ hookEventName: 'PreInvocation', invocationNum: 3 })).toEqual({});
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('lets the edit through when it cannot read its input', async () => {
    const result = await runContextCli(['hook', 'antigravity'], { cwd: repo, env: { CONTEXT_HOME: home }, stdin: 'not json' });
    expect(result).toMatchObject({ code: 0, stdout: '{"decision":"allow"}' });
  });
});
