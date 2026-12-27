import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { spawnAntigravity } from './helpers/antigravity.js';
import { runContextCli } from './helpers/context-cli.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** Two agents changed the same files. The last one is told to look at the whole. Run `pnpm build` first. */

let home: string;
let repo: string;
let agents: StdioAgent[];

async function agent(user: string, clientName: string, env: NodeJS.ProcessEnv = {}): Promise<StdioAgent> {
  const started = await spawnAgent({ cwd: repo, home, user, clientName, env });
  agents.push(started);
  return started;
}
async function hook(name: string, env: NodeJS.ProcessEnv, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { code, stdout, stderr } = await runContextCli(['hook', name], { cwd: repo, env: { CONTEXT_HOME: home, ...env }, stdin: JSON.stringify({ cwd: repo, ...input }) });
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
  return stdout === '' ? {} : (JSON.parse(stdout) as Record<string, unknown>);
}
const claude = (id: string, input: Record<string, unknown>, name = 'turn'): Promise<Record<string, unknown>> =>
  hook(name, { CLAUDE_PROJECT_DIR: repo, CLAUDE_PID: '1' }, { session_id: id, ...input });
const claudeEdits = (id: string, file: string): Promise<Record<string, unknown>> =>
  claude(id, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(repo, file) } }, 'pre-tool-use');
const claudeStops = (id: string, more: Record<string, unknown> = {}): Promise<Record<string, unknown>> => claude(id, { hook_event_name: 'Stop', stop_hook_active: false, ...more });
const vscode = (id: string, name: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> => hook(name, { COPILOT_PROJECT_DIR: repo }, { sessionId: id, ...input });

/** Ann plans, changes types.ts and hands over, so that the others are the last ones. */
async function annIsDone(...others: Promise<unknown>[]): Promise<void> {
  const ann = await agent('ann', 'cursor');
  await Promise.all(others);
  await ann.call('context_current', { task: 'Build the cash drawer with a day closing' });
  await ann.call('context_lease', { action: 'acquire', resource: 'types.ts' });
  await ann.call('context_handoff', { action: 'create', summary: 'The drawer is done' });
}

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  agents = [];
});
afterEach(async () => {
  await Promise.all(agents.map((a) => a.stop()));
  removeFixtures();
}, 30_000);

describe('the last of two agents that changed the same file', { timeout: 60_000 }, () => {
  it('is told in Claude Code when its turn ends, once', async () => {
    await annIsDone(agent('bob', 'claude-code', { CLAUDE_CODE_SESSION_ID: 'bob' }), agent('eve', 'claude-code', { CLAUDE_CODE_SESSION_ID: 'eve' }));
    expect(await claudeEdits('bob', 'types.ts')).toEqual({});
    expect(await claudeEdits('eve', 'other.ts')).toEqual({});
    expect(await claudeStops('eve')).toEqual({});
    expect(await claudeStops('bob', { stop_hook_active: true })).toEqual({});
    const told = await claudeStops('bob');
    expect(told).toMatchObject({ decision: 'block', reason: expect.stringMatching(/^BEFORE YOU FINISH.*cursor \(ann\).*You both changed types\.ts\..*The drawer is done/s) as string });
    expect(await claudeStops('bob')).toEqual({});
  });

  it('is told although it had to wait, stopped, and went on with the next message', async () => {
    const [ann] = await Promise.all([agent('ann', 'cursor'), agent('bob', 'claude-code', { CLAUDE_CODE_SESSION_ID: 'bob' })]);
    const ask = (prompt: string): Promise<unknown> => claude('bob', { hook_event_name: 'UserPromptSubmit', prompt });
    await ask('Build a wallet for the customers');
    await ann.call('context_lease', { action: 'acquire', resource: 'types.ts' });
    expect(await claudeEdits('bob', 'types.ts')).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(await claudeStops('bob')).toEqual({});
    await ann.call('context_handoff', { action: 'create', summary: 'The drawer is done' });
    await ask('The file is free now, please go on');
    expect(await claudeEdits('bob', 'types.ts')).toEqual({});
    expect(await claudeStops('bob')).toMatchObject({ decision: 'block' });
  });

  it('is not told when the other one had finished before it was asked, although it was open all the time', async () => {
    await annIsDone(agent('bob', 'claude-code', { CLAUDE_CODE_SESSION_ID: 'bob' }).then(() => claudeEdits('bob', 'other.ts')));
    await claude('bob', { hook_event_name: 'UserPromptSubmit', prompt: 'Extend what is there already' });
    expect(await claudeEdits('bob', 'types.ts')).toEqual({});
    expect(await claudeStops('bob')).toEqual({});
  });

  it('is told in VS Code when its turn ends, once', async () => {
    await annIsDone(agent('bob', 'vscode-agent-host', { COPILOT_AGENT_SESSION_ID: 'bob' }));
    expect(await vscode('bob', 'copilot-pre-tool-use', { toolName: 'edit', toolArgs: { path: path.join(repo, 'types.ts') } })).toEqual({});
    expect(await vscode('bob', 'copilot-turn-ended', { stopReason: 'end_turn' })).toMatchObject({ decision: 'block', reason: expect.stringContaining('BEFORE YOU FINISH') as string });
    expect(await vscode('bob', 'copilot-turn-ended', { stopReason: 'end_turn' })).toEqual({});
  });

  it('is told in Antigravity when its turn ends, once, but not when the user stopped it', async () => {
    const starting = spawnAntigravity({ cwd: repo, home, user: 'bob' });
    await annIsDone(starting.then((bob) => bob.edit('mine.ts')));
    const bob = await starting;
    agents.push(bob);
    await bob.edit('types.ts');
    const end = { fullyIdle: true, error: '', terminationReason: 'NO_TOOL_CALL', continuationActive: false };
    expect(await bob.hook('Stop', { ...end, fullyIdle: false })).toEqual({});
    expect(await bob.hook('Stop', { ...end, terminationReason: 'USER_CANCELED' })).toEqual({});
    expect(await bob.hook('Stop', end)).toMatchObject({ decision: 'continue', reason: expect.stringContaining('BEFORE YOU FINISH') as string });
    expect(await bob.hook('Stop', end)).toEqual({});
  });

  it('is told with its handoff when it uses only our tools, and hears of it before', async () => {
    const starting = agent('bob', 'cursor');
    await annIsDone(starting);
    const bob = await starting;
    const lease = await bob.call('context_lease', { action: 'acquire', resource: 'types.ts' });
    expect(lease.notices).toMatch(/BOTH CHANGED types\.ts: cursor \(ann\)/);
    const { text } = await bob.call('context_handoff', { action: 'create', summary: 'The wallet is done' });
    expect(text).toMatch(/^Handoff created.*LEASES RELEASED: types\.ts.*\n\nBEFORE YOU FINISH/s);
    expect((await bob.call('context_handoff', { action: 'create', summary: 'Both parts work together' })).text).not.toContain('BEFORE YOU FINISH');
  });

  it('hears of it in OpenCode while it works, because nothing can be said at the end', async () => {
    // Its host keeps Ann apart from the test runner, which is OpenCode here.
    const [ann] = await Promise.all([spawnAntigravity({ cwd: repo, home, user: 'ann' }), agent('bob', 'opencode')]);
    agents.push(ann);
    await ann.edit('types.ts');
    await ann.call('context_handoff', { action: 'create', summary: 'The drawer is done' });
    const opencode = (input: Record<string, unknown>): Promise<Record<string, unknown>> => hook('opencode', {}, { pid: process.pid, directory: repo, ...input });
    expect(await opencode({ event: 'before', tool: 'edit', args: { filePath: path.join(repo, 'types.ts') } })).toEqual({});
    expect((await opencode({ event: 'after', since: Date.now() + 1000 }))['note']).toMatch(/^BOTH CHANGED types\.ts: antigravity \(ann\) #.{4} has stopped/);
    expect(await opencode({ event: 'after', since: Date.now() + 1000 })).toEqual({});
  });
});
