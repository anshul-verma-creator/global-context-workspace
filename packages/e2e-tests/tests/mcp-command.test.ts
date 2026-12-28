import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONTEXT_CLI } from './helpers/context-cli.js';
import { makeHome, makeRepo, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** Directories of MCP servers start a package by its name, so the command has to be able to be the server. */
describe('context mcp', () => {
  let agent: StdioAgent;

  beforeEach(async () => {
    agent = await spawnAgent({ cwd: makeRepo(), home: makeHome(), user: 'ann', clientName: 'cursor', started: [CONTEXT_CLI, 'mcp'] });
  });
  afterEach(async () => {
    await agent.stop();
    removeFixtures();
  });

  it('is the server, and writes nothing but its messages', async () => {
    const lease = await agent.call('context_lease', { action: 'acquire', resource: 'a.ts' });
    expect(lease.text).toMatch(/^Lease acquired/);
    expect(agent.nonJsonStdout).toEqual([]);
  });
});
