import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli, type CliResult } from './helpers/context-cli.js';
import { gitIn, makeHome, makeRepo, makeScratchDir, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/**
 * `context hook pre-tool-use` as Claude Code runs it: a separate process for every edit, next to real
 * MCP server processes sharing one CONTEXT_HOME. Run `pnpm build` first.
 */

const FILE = 'src/pay.ts';
/** All servers here are children of the test runner; a hook that does not name it is matched by session id only. */
const RUNNER_PID = String(process.pid);
const OTHER_PID = '1';

let home: string;
let repo: string;
let agents: StdioAgent[];

/** A Claude Code session: its MCP server, started with the session id Claude Code gives it. */
async function claude(session: string, cwd: string = repo, clientName = 'claude-code'): Promise<StdioAgent> {
  const agent = await spawnAgent({ cwd, home, user: session, clientName, env: { CLAUDE_CODE_SESSION_ID: session } });
  agents.push(agent);
  return agent;
}

interface HookOptions {
  pid?: string;
  tool?: string;
  input?: Record<string, unknown>;
  projectDir?: string;
  env?: NodeJS.ProcessEnv;
}

function edit(session: string, file: string, opts: HookOptions = {}): Promise<CliResult> {
  const projectDir = opts.projectDir ?? repo;
  return runContextCli(['hook', 'pre-tool-use'], {
    cwd: projectDir,
    env: { CONTEXT_HOME: home, CLAUDE_PROJECT_DIR: projectDir, CLAUDE_PID: opts.pid ?? OTHER_PID, ...opts.env },
    stdin: JSON.stringify({
      session_id: session,
      cwd: projectDir,
      hook_event_name: 'PreToolUse',
      tool_name: opts.tool ?? 'Edit',
      tool_input: opts.input ?? { file_path: path.resolve(projectDir, file), old_string: 'a', new_string: 'b' },
    }),
  });
}

function decision(result: CliResult): { kind: string; reason: string } {
  expect(result.code).toBe(0);
  if (result.stdout === '') return { kind: 'none', reason: '' };
  const out = JSON.parse(result.stdout) as {
    hookSpecificOutput?: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
  };
  expect(out.hookSpecificOutput?.hookEventName).toBe('PreToolUse');
  return {
    kind: out.hookSpecificOutput?.permissionDecision ?? '',
    reason: out.hookSpecificOutput?.permissionDecisionReason ?? '',
  };
}

async function lease(agent: StdioAgent, resource: string): Promise<void> {
  expect((await agent.call('context_lease', { action: 'acquire', resource })).text).toMatch(/^Lease acquired/);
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

describe('edit hook, leases the agents asked for', { timeout: 30_000 }, () => {
  it("denies an edit of another agent's file and says who, what and until when", async () => {
    await lease(await claude('alice'), FILE);
    await claude('bob');
    const { kind, reason } = decision(await edit('bob', FILE));
    expect(kind).toBe('deny');
    expect(reason).toContain('claude-code (alice)');
    expect(reason).toContain(FILE);
    expect(reason).toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d/);
  });

  it('has no opinion on an edit of my own file', async () => {
    await lease(await claude('alice'), FILE);
    expect(decision(await edit('alice', FILE)).kind).toBe('none');
  });

  it('still knows me by my process after /clear gave me a new session id', async () => {
    await lease(await claude('alice'), FILE);
    expect(decision(await edit('alice-after-clear', FILE, { pid: RUNNER_PID })).kind).toBe('none');
    expect(decision(await edit('alice-after-clear', FILE)).kind).toBe('deny');
  });

  it('does not take another client for me because it was started from my shell', async () => {
    await lease(await claude('alice', repo, 'opencode'), FILE);
    expect(decision(await edit('alice', FILE)).kind).toBe('deny');
  });

  it('asks when another agent holds the folder', async () => {
    await lease(await claude('alice'), 'src');
    const { kind, reason } = decision(await edit('bob', FILE));
    expect(kind).toBe('ask');
    expect(reason).toContain('claude-code (alice)');
  });

  it("has no opinion when another agent only declared an intent, so the user's own permission prompt stays", async () => {
    const alice = await claude('alice');
    await alice.call('context_report_intent', { intent: 'rewrite', targetResources: [FILE] });
    expect(await edit('bob', FILE)).toMatchObject({ code: 0, stdout: '' });
  });

  it('checks Write and NotebookEdit too', async () => {
    const alice = await claude('alice');
    await lease(alice, FILE);
    await lease(alice, 'n.ipynb');
    const written = await edit('bob', FILE, { tool: 'Write' });
    const notebook = await edit('bob', '', { tool: 'NotebookEdit', input: { notebook_path: path.join(repo, 'n.ipynb') } });
    expect([decision(written).kind, decision(notebook).kind]).toEqual(['deny', 'deny']);
  });

  it('names a file in a worktree like the same file in the main checkout', async () => {
    const worktree = path.join(makeScratchDir('ctx-hook-wt-'), 'wt');
    gitIn(repo, ['worktree', 'add', '-b', 'other', worktree]);
    await lease(await claude('alice'), 'README.md');
    // The session started in the main checkout and moved into the worktree.
    const moved = await edit('bob', '', { input: { file_path: path.join(worktree, 'README.md') } });
    expect(decision(moved).kind).toBe('deny');
    gitIn(repo, ['worktree', 'remove', '--force', worktree]);
  });
});

describe('edit hook, agents that never call a tool', { timeout: 60_000 }, () => {
  it('the first to edit holds the file until its session ends', async () => {
    const alice = await claude('alice');
    await claude('bob');
    expect(decision(await edit('alice', FILE)).kind).toBe('none');
    expect(decision(await edit('alice', FILE)).kind).toBe('none');
    expect(decision(await edit('bob', FILE)).kind).toBe('deny');
    await alice.stop();
    expect(decision(await edit('bob', FILE)).kind).toBe('none');
  });

  it('lets exactly one of two simultaneous first edits through', async () => {
    await claude('alice');
    await claude('bob');
    for (let round = 0; round < 5; round++) {
      const file = `src/race-${String(round)}.ts`;
      const kinds = (await Promise.all([edit('alice', file), edit('bob', file)])).map((r) => decision(r).kind);
      expect(kinds.sort()).toEqual(['deny', 'none']);
    }
  });

  it('claims nothing for a file outside the repository', async () => {
    await claude('alice');
    const bob = await claude('bob');
    const outside = path.join(makeScratchDir('ctx-hook-out-'), 'note.md');
    expect(decision(await edit('alice', outside)).kind).toBe('none');
    const seen = JSON.parse((await bob.call('context_conflicts', {})).text) as { activeLeases: unknown[] };
    expect(seen.activeLeases).toEqual([]);
  });
});

describe('edit hook, when it cannot do its job', { timeout: 30_000 }, () => {
  function expectOpenGate(result: CliResult): void {
    expect(result.code).toBe(0);
    const out = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(out).not.toHaveProperty('hookSpecificOutput');
    expect(out['systemMessage']).toMatch(/not checked/);
    expect(result.stderr).toMatch(/not checked/);
  }

  it('lets the edit through and says so when the store is damaged', async () => {
    const broken = path.join(home, 'broken.db');
    fs.writeFileSync(broken, 'this is not a database, but it is long enough to look like a file header');
    expectOpenGate(await edit('alice', FILE, { env: { CONTEXT_DB_PATH: broken } }));
  });

  it('lets the edit through and says so when it cannot read its input', async () => {
    const opts = { cwd: repo, env: { CONTEXT_HOME: home, CLAUDE_PROJECT_DIR: repo } };
    expectOpenGate(await runContextCli(['hook', 'pre-tool-use'], { ...opts, stdin: 'not json' }));
    expectOpenGate(await edit('alice', FILE, { input: { something: 'else' } }));
  });

  it('is silent, and creates no store, in a repository no agent has opened', async () => {
    const result = await edit('alice', FILE);
    expect(result).toMatchObject({ code: 0, stdout: '' });
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('ignores hook events it does not know', async () => {
    const opts = { cwd: repo, env: { CONTEXT_HOME: home }, stdin: '{}' };
    expect(await runContextCli(['hook', 'post-tool-use'], opts)).toMatchObject({ code: 0, stdout: '' });
  });

  it('protects a project without git below a user folder that has a .git', async () => {
    const user = makeRepo();
    const [one, two] = ['one', 'two'].map((name) => path.join(user, name)) as [string, string];
    for (const dir of [one, two]) fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    const env = { HOME: user, USERPROFILE: user };
    const alice = await spawnAgent({ cwd: one, home, user: 'alice', clientName: 'claude-code', env });
    agents.push(alice);
    await lease(alice, FILE);
    expect(decision(await edit('bob', FILE, { projectDir: one, env })).kind).toBe('deny');
    // The same path in the next folder is another project.
    expect(decision(await edit('bob', FILE, { projectDir: two, env })).kind).toBe('none');
  });
});
