import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli } from './helpers/context-cli.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** `context hook opencode` as our plugin runs it, next to real MCP servers. Run `pnpm build` first. */

let home: string;
let repo: string;
let agents: StdioAgent[];

async function agent(clientName: string, user: string): Promise<StdioAgent> {
  const started = await spawnAgent({ cwd: repo, home, user, clientName });
  agents.push(started);
  return started;
}
interface Answer {
  connected?: boolean;
  context?: string;
  deny?: string;
  note?: string;
}
/** All servers here are children of the test runner, so for the hook the runner is OpenCode, and so are the others. */
async function ask(question: Record<string, unknown>, pid = process.pid): Promise<Answer> {
  const result = await runContextCli(['hook', 'opencode'], { cwd: repo, env: { CONTEXT_HOME: home }, stdin: JSON.stringify({ pid, directory: repo, ...question }) });
  expect(result).toMatchObject({ code: 0, stderr: '' });
  return JSON.parse(result.stdout) as Answer;
}
const STRANGER = 1;

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  agents = [];
});
afterEach(async () => {
  await Promise.all(agents.map((a) => a.stop()));
  removeFixtures();
}, 30_000);

describe('opencode hook', { timeout: 60_000 }, () => {
  it('announces what the user asked, and the next agent hears it with its first question', async () => {
    await agent('opencode', 'ann');
    expect(await ask({ event: 'message', prompt: 'Build the screens for partial returns.\n- a dialog' })).toMatchObject({ connected: true });
    const bob = await agent('antigravity-client', 'bob');
    const first = (await bob.call('context_current', { task: 'Build the posting logic for partial returns' })).text;
    expect(first).toMatch(/Other agents at work on this project now:\n- opencode \(ann\) #.{4}: Build the screens for partial returns\.\n/);
    expect(first).toContain('They are told that you are working on: Build the posting logic for partial returns');
    expect(first).toContain('Never make a second version');
    expect(first).not.toContain('steno:v1');
  });

  it('refuses an edit of a held file, and brings news without being asked', async () => {
    const bob = await agent('antigravity-client', 'bob');
    const since = Date.now();
    await bob.call('context_current', { task: 'Build the posting logic for partial returns' });
    await bob.call('context_lease', { action: 'acquire', resource: 'engine.ts' });
    await bob.call('context_report_decision', { decision: 'Returns are posted with postReturn' });

    expect((await ask({ event: 'before', tool: 'edit', args: { filePath: path.join(repo, 'engine.ts') } }, STRANGER)).deny).toMatch(/^BLOCKED: antigravity \(bob\)/);
    expect(await ask({ event: 'before', tool: 'write', args: { filePath: path.join(repo, 'view.tsx') } }, STRANGER)).toEqual({});
    expect(await ask({ event: 'before', tool: 'read', args: { filePath: path.join(repo, 'engine.ts') } }, STRANGER)).toEqual({});

    const { note } = await ask({ event: 'after', since }, STRANGER);
    expect(note).toMatch(/AT WORK antigravity \(bob\) #.{4}: Build the posting logic for partial returns\n/);
    expect(note).toMatch(/NEW DECISION \[.{8}\] by antigravity \(bob\) #.{4}: Returns are posted with postReturn/);
    expect(await ask({ event: 'after', since: Date.now() + 1000 }, STRANGER)).toEqual({});
    const { connected, context } = await ask({ event: 'message', prompt: 'Build the screens for partial returns' }, STRANGER);
    expect(connected).toBe(false);
    expect(context).toMatch(/Other agents at work now:\n- antigravity \(bob\) #.{4}: Build the posting logic for partial returns; changing engine\.ts/);
  });

  it('is silent, and creates no store, in a project no agent has opened', async () => {
    for (const question of [{ event: 'message', prompt: 'Build the screens for returns' }, { event: 'after', since: 0, command: 'ls', durationMs: 5 }, { event: 'idle' }]) {
      expect(await ask(question)).not.toHaveProperty('context');
    }
    expect(await ask({ event: 'before', tool: 'write', args: { filePath: 'a.ts' } })).toEqual({});
    expect(fs.readdirSync(home)).toEqual([]);
  });
});
