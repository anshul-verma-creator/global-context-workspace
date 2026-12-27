import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli } from './helpers/context-cli.js';
import { gitIn, makeHome, makeRepo, makeScratchDir, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** An agent is killed in the middle of its work, in a git worktree of its own. Run `pnpm build` first. */

const PLAN = 'Supplier returns: 1) the engine, 2) its tests, 3) the dialog';
const TASK = 'Build the supplier returns with a debit note';

let home: string;
let repo: string;
let own: string;
let agents: StdioAgent[];

async function agent(clientName: string, user: string, cwd = repo): Promise<StdioAgent> {
  const started = await spawnAgent({ cwd, home, user, clientName });
  agents.push(started);
  return started;
}

/** The hook of OpenCode. Every server here is a child of the test runner, so with its number the runner is OpenCode. */
async function ask(question: Record<string, unknown>, pid = 1): Promise<{ context?: string; note?: string }> {
  const result = await runContextCli(['hook', 'opencode'], { cwd: repo, env: { CONTEXT_HOME: home }, stdin: JSON.stringify({ pid, directory: repo, ...question }) });
  expect(result).toMatchObject({ code: 0, stderr: '' });
  return JSON.parse(result.stdout) as { context?: string; note?: string };
}

/** Git gets only a moment. On a busy computer that may pass without an answer, and then the agent is told less. */
async function until(good: (text: string) => boolean, get: () => Promise<string | undefined>): Promise<string> {
  let text = '';
  for (let i = 0; i < 8; i++) {
    text = (await get()) ?? '';
    if (good(text)) break;
  }
  return text;
}
const firstMessage = async (): Promise<string | undefined> => (await ask({ event: 'message', prompt: 'continue the unfinished work in this project' })).context;

/** It plans, holds and half writes a file, and is killed without warning. */
async function killedMidway(): Promise<void> {
  const ada = await agent('antigravity-client', 'ada', own);
  await ada.call('context_current', { task: TASK });
  await ada.call('context_report_intent', { intent: PLAN, targetResources: ['engine.ts', 'engine.test.ts'] });
  await ada.call('context_lease', { action: 'acquire', resource: 'engine.ts' });
  fs.writeFileSync(path.join(own, 'engine.ts'), 'export function returnToSupplier() {');
  fs.writeFileSync(path.join(own, 'größe.ts'), 'new');
  ada.kill();
  await ada.exited;
}

/** The folder the text names. Windows has several names for one folder, so only the real ones can be compared. */
function folderIn(text: string | undefined): string {
  return fs.realpathSync.native(/its own copy of the project, (.+?)\. Not committed/.exec(text ?? '')?.[1] ?? 'none named');
}

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  own = path.join(makeScratchDir('ctx-mcp-tree-'), 'returns');
  gitIn(repo, ['worktree', 'add', '-q', '-b', 'returns', own]);
  agents = [];
});
afterEach(async () => {
  await Promise.all(agents.map((a) => a.stop()));
  removeFixtures();
}, 30_000);

describe('work of a killed agent', { timeout: 60_000 }, () => {
  it('reaches OpenCode with its first message and an agent that asks, until somebody closes it', async () => {
    await killedMidway();
    const complete = (text: string): boolean => text.includes('Not committed');
    const context = await until(complete, firstMessage);
    const bob = await agent('opencode', 'bob');
    const asked = await until(complete, async () => (await bob.call('context_current', { task: 'continue the unfinished work in this project' })).text);
    for (const text of [context, asked]) {
      expect(text).toMatch(/- antigravity \(ada\) #.{4}, last seen a moment ago: Build the supplier returns with a debit note\n/);
      expect(text).toContain(`Its plan: ${PLAN}\n`);
      expect(text).toContain('Not committed: engine.ts, größe.ts.');
      expect(folderIn(text)).toBe(fs.realpathSync.native(own));
      expect(text).toContain('take them over with a copy command');
    }
    expect(asked).toContain('No other agent is at work on this project now, but there is unfinished work, see below.');

    // Nobody waits for an agent that is gone. Whoever has read of its work and still begins with one of its files is told again, once.
    const stopped = await until((text) => text.startsWith('NOT YET'), async () => (await bob.call('context_lease', { action: 'acquire', resource: 'engine.ts' })).text);
    expect(stopped).toMatch(/^NOT YET: engine\.ts is part of work that another agent left half-finished/);
    const lease = await bob.call('context_lease', { action: 'acquire', resource: 'engine.ts' });
    expect(lease.text).toMatch(/^Lease acquired/);
    expect(lease.text).not.toContain('antigravity');

    const id = /context_resolve with id (\S+)/.exec(asked)?.[1] ?? '';
    expect((await bob.call('context_handoff', { action: 'create', summary: 'the returns are finished' })).text).toContain(`(id ${id})`);
    expect((await bob.call('context_resolve', { id })).text).toMatch(/^Closed the unfinished work of antigravity \(ada\)/);
    expect((await ask({ event: 'message' })).context ?? '').not.toContain('Unfinished');
    expect((await bob.call('context_current', {})).text).not.toContain('Unfinished');
  });

  it('is over once it was copied to the newcomer, although the worktree still has it', async () => {
    await killedMidway();
    for (const file of ['engine.ts', 'größe.ts']) fs.copyFileSync(path.join(own, file), path.join(repo, file));
    expect(await until((text) => !text.includes('Unfinished'), firstMessage)).not.toContain('Unfinished');
  });

  it('is found in its worktree when the agent named only the main folder, and in another chat of the same program', async () => {
    const vscode = async (): Promise<StdioAgent> => agent('Visual Studio Code', 'ada');
    const first = await vscode();
    await first.call('context_current', { task: TASK });
    await first.call('context_report_intent', { intent: PLAN, targetResources: ['engine.ts', 'engine.test.ts'] });
    fs.writeFileSync(path.join(own, 'engine.ts'), 'half');
    first.kill();
    await first.exited;
    const second = await vscode();
    const found = (text: string): boolean => text.includes('Not committed: engine.ts.');
    const text = await until(found, async () => (await second.call('context_current', { task: 'continue the unfinished work in this project' })).text);
    expect(folderIn(text)).toBe(fs.realpathSync.native(own));
    await second.call('context_handoff', { action: 'create', summary: 'something else' });
    expect(await until(found, firstMessage)).toContain('Not committed: engine.ts.');
  });

  it('stops OpenCode once at the first of its files, also in the middle of a patch, whatever its model has read', async () => {
    const bob = await agent('opencode', 'bob');
    await killedMidway();
    const edit = async (...files: string[]): Promise<string> => {
      const patchText = ['*** Begin Patch', ...files.map((file) => `*** Update File: ${file}`), '*** End Patch'].join('\n');
      const answer = await ask({ event: 'before', tool: 'apply_patch', args: { patchText } }, process.pid);
      return (answer as { deny?: string }).deny ?? '';
    };
    const held = async (): Promise<string> => (await bob.call('context_lease', { action: 'check', resource: 'other.ts' })).text;
    expect(await edit('other.ts', 'engine.ts')).toMatch(/^NOT YET: engine\.ts/);
    expect(await held()).toBe("Free: 'other.ts'");
    expect(await edit('other.ts', 'engine.ts')).toBe('');
    expect(await held()).toMatch(/^Held: you hold/);
  });

  const NEWS = /STOPPED antigravity \(ada\) #.{4} without handing over: Build the supplier returns with a debit note; its files are in .+/g;
  const heard = async (who: StdioAgent): Promise<number> => ((await who.call('context_search', { query: 'x' })).notices?.match(NEWS) ?? []).length;

  it('is news, once, for each agent at work that uses our tools', async () => {
    const [bob, eve] = [await agent('opencode', 'bob'), await agent('claude-code', 'eve')];
    await killedMidway();
    expect([await heard(eve), await heard(eve), await heard(bob), await heard(bob)]).toEqual([1, 0, 1, 0]);
  });

  it('is news, once, for OpenCode without a tool call', async () => {
    const bob = await agent('opencode', 'bob');
    const since = Date.now();
    await killedMidway();
    // A client whose server is not connected yet has only the time to go by.
    expect((await ask({ event: 'after', since })).note?.match(NEWS)).toHaveLength(1);
    expect((await ask({ event: 'after', since: Date.now() + 1000 })).note).toBeUndefined();
    // The clock of the plugin runs a little behind the one of the hook, so the time alone would tell it twice.
    expect((await ask({ event: 'after', since }, process.pid)).note?.match(NEWS)).toHaveLength(1);
    expect((await ask({ event: 'after', since }, process.pid)).note ?? '').not.toContain('STOPPED');
    expect(await heard(bob)).toBe(0);
  });

  it('is no news when the agent hands over and closes', async () => {
    const bob = await agent('opencode', 'bob');
    const ada = await agent('antigravity-client', 'ada', own);
    await ada.call('context_report_intent', { intent: PLAN, targetResources: ['engine.ts'] });
    fs.writeFileSync(path.join(own, 'engine.ts'), 'half');
    await ada.call('context_handoff', { action: 'create', summary: 'the engine is half done' });
    await ada.stop();
    const { notices } = await bob.call('context_search', { query: 'x' });
    expect(notices).toContain('NEW HANDOFF');
    expect(notices).not.toContain('STOPPED');
    expect((await bob.call('context_current', {})).text).not.toContain('Unfinished');
  });
});
