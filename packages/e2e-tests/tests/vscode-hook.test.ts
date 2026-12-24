import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli, type CliResult } from './helpers/context-cli.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** `context hook copilot-...` as the Copilot agent of VS Code runs it, next to real MCP servers. Run `pnpm build` first. */

let home: string;
let repo: string;
let agents: StdioAgent[];

/** A chat in VS Code: its MCP server, started with the id VS Code gives the chat. */
async function chat(id: string): Promise<StdioAgent> {
  const agent = await spawnAgent({ cwd: repo, home, user: id, clientName: 'vscode-agent-host', env: { COPILOT_AGENT_SESSION_ID: id } });
  agents.push(agent);
  return agent;
}
function hook(name: string, chatId: string, input: Record<string, unknown> = {}): Promise<CliResult> {
  return runContextCli(['hook', name], {
    cwd: repo,
    env: { CONTEXT_HOME: home, COPILOT_PROJECT_DIR: repo },
    stdin: JSON.stringify({ sessionId: chatId, timestamp: Date.now(), cwd: repo, ...input }),
  });
}
const patch = (...files: string[]): string =>
  ['*** Begin Patch', ...files.flatMap((file) => [`*** Update File: ${file}`, '@@', '-a', '+*** Update File: not/a/file']), '*** End Patch'].join('\n');

/** What VS Code is told about one edit: nothing means it goes ahead as usual. */
async function edit(chatId: string, toolName: string, toolArgs: unknown): Promise<{ permissionDecision?: string; permissionDecisionReason?: string }> {
  const result = await hook('copilot-pre-tool-use', chatId, { toolName, toolArgs });
  expect(result).toMatchObject({ code: 0, stderr: '' });
  return result.stdout === '' ? {} : (JSON.parse(result.stdout) as Awaited<ReturnType<typeof edit>>);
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

describe('VS Code hooks', { timeout: 60_000 }, () => {
  it('holds what a chat edits and refuses it to others, also to another chat of the same window', async () => {
    const [one, two] = [await chat('one'), await chat('two')];
    expect(await edit('one', 'apply_patch', patch(path.join(repo, 'a.ts'), 'src/b.ts'))).toEqual({});
    expect(await edit('one', 'edit', { path: path.join(repo, 'a.ts'), old_str: 'a', new_str: 'b' })).toEqual({});

    const refused = await edit('two', 'edit', { path: path.join(repo, 'src', 'b.ts'), old_str: 'a', new_str: 'b' });
    expect(refused).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringMatching(/^BLOCKED: vscode \(one\)/) as string });
    expect((await two.call('context_lease', { action: 'acquire', resource: 'a.ts' })).text).toMatch(/^BLOCKED: vscode \(one\)/);
    expect((await one.call('context_lease', { action: 'check', resource: 'src/b.ts' })).text).toMatch(/^Held: you hold/);
  });

  it('refuses a patch as a whole and then holds none of its files', async () => {
    const [one, two] = [await chat('one'), await chat('two')];
    await one.call('context_lease', { action: 'acquire', resource: 'b.ts' });
    expect(await edit('two', 'apply_patch', patch('a.ts', 'b.ts'))).toMatchObject({ permissionDecision: 'deny' });
    expect((await one.call('context_lease', { action: 'check', resource: 'a.ts' })).text).toBe("Free: 'a.ts'");
    expect(await edit('two', 'create', { path: path.join(repo, 'a.ts'), file_text: 'x' })).toEqual({});
  });

  it('lets a chat without a session edit, unless another agent holds the file', async () => {
    const one = await chat('one');
    await one.call('context_lease', { action: 'acquire', resource: 'b.ts' });
    expect(await edit('unknown', 'create', { path: 'a.ts' })).toEqual({});
    expect(await edit('unknown', 'create', { path: 'b.ts' })).toMatchObject({ permissionDecision: 'deny' });
  });

  it('tells a new chat how to work with the others and what they are doing', async () => {
    const one = await chat('one');
    await chat('two');
    await one.call('context_lease', { action: 'acquire', resource: 'b.ts' });
    const { additionalContext } = JSON.parse((await hook('copilot-session-start', 'two', { source: 'new' })).stdout) as { additionalContext: string };
    expect(additionalContext).toContain('reserved for you automatically');
    expect(additionalContext).toMatch(/b\.ts {2}held by vscode \(one\)/);
  });

  it('is silent, and creates no store, in a project no agent has opened', async () => {
    for (const name of ['copilot-session-start', 'copilot-turn-started', 'copilot-turn-ended']) {
      expect(await hook(name, 'one', { prompt: 'x' })).toMatchObject({ code: 0, stdout: '', stderr: '' });
    }
    expect(await edit('one', 'create', { path: 'a.ts' })).toEqual({});
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('lets the edit through when it cannot read its input', async () => {
    const result = await runContextCli(['hook', 'copilot-pre-tool-use'], { cwd: repo, env: { CONTEXT_HOME: home }, stdin: 'not json' });
    expect(result).toMatchObject({ code: 0, stdout: '' });
  });
});
