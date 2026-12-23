import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli, type CliResult } from './helpers/context-cli.js';
import { gitIn, makeHome, makeRepo, makeScratchDir, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/**
 * `context hook session-start` as Claude Code runs it: a separate process, next to real MCP server
 * processes sharing one CONTEXT_HOME. Run `pnpm build` first.
 */

const DECISION = 'All money amounts are integer cents';

let home: string;
let repo: string;
let agents: StdioAgent[];

async function claude(session: string): Promise<StdioAgent> {
  const agent = await spawnAgent({
    cwd: repo,
    home,
    user: session,
    clientName: 'claude-code',
    env: { CLAUDE_CODE_SESSION_ID: session },
  });
  agents.push(agent);
  return agent;
}

function start(session: string, opts: { source?: string; projectDir?: string; env?: NodeJS.ProcessEnv; stdin?: string } = {}): Promise<CliResult> {
  const projectDir = opts.projectDir ?? repo;
  return runContextCli(['hook', 'session-start'], {
    cwd: projectDir,
    env: { CONTEXT_HOME: home, CLAUDE_PROJECT_DIR: projectDir, CLAUDE_PID: '1', ...opts.env },
    stdin:
      opts.stdin ??
      JSON.stringify({
        session_id: session,
        cwd: projectDir,
        hook_event_name: 'SessionStart',
        source: opts.source ?? 'startup',
      }),
  });
}

function contextOf(result: CliResult): string {
  expect(result.code).toBe(0);
  const out = JSON.parse(result.stdout) as { hookSpecificOutput?: { hookEventName: string; additionalContext: string } };
  expect(out.hookSpecificOutput?.hookEventName).toBe('SessionStart');
  return out.hookSpecificOutput?.additionalContext ?? '';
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

describe('session-start hook', { timeout: 30_000 }, () => {
  it("gives a new session another agent's decision before its own MCP server has started", async () => {
    const alice = await claude('alice');
    await alice.call('context_report_decision', { decision: DECISION, rationale: 'floats lose cents' });
    const context = contextOf(await start('bob'));
    expect(context).toContain(DECISION);
    expect(context).toContain('floats lose cents');
    expect(context).not.toContain('This session is');
  });

  it.each(['startup', 'resume', 'clear', 'compact', 'fork'])('answers when the session starts by %s', async (source) => {
    await (await claude('alice')).call('context_report_decision', { decision: DECISION });
    expect(contextOf(await start('bob', { source }))).toContain(DECISION);
  });

  it('works in a worktree of the same repository', async () => {
    await (await claude('alice')).call('context_report_decision', { decision: DECISION });
    const worktree = path.join(makeScratchDir('ctx-start-wt-'), 'wt');
    gitIn(repo, ['worktree', 'add', '-b', 'other', worktree]);
    expect(contextOf(await start('bob', { projectDir: worktree }))).toContain(DECISION);
    gitIn(repo, ['worktree', 'remove', '--force', worktree]);
  });

  it('tells a registered session which leases are its own', async () => {
    const alice = await claude('alice');
    await alice.call('context_lease', { action: 'acquire', resource: 'src/pay.ts' });
    const context = contextOf(await start('alice', { source: 'compact' }));
    const label = /src\/pay\.ts {2}held by (.+) until /.exec(context)?.[1] ?? 'no holder';
    expect(context).toContain(`This session is ${label}.`);
  });

  it('is silent, and creates no store, in a repository no agent has opened', async () => {
    expect(await start('bob')).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('is silent when there is nothing to say', async () => {
    await claude('alice');
    expect(await start('bob')).toMatchObject({ code: 0, stdout: '' });
  });
});

describe('session-start hook, when it cannot do its job', { timeout: 30_000 }, () => {
  function expectOnlyWarning(result: CliResult): void {
    expect(result.code).toBe(0);
    const out = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(out).not.toHaveProperty('hookSpecificOutput');
    expect(out['systemMessage']).toMatch(/started without the shared context/);
    expect(result.stderr).toMatch(/started without the shared context/);
  }

  it('lets the session start and says so when the store is damaged', async () => {
    const broken = path.join(home, 'broken.db');
    fs.writeFileSync(broken, 'this is not a database, but it is long enough to look like a file header');
    expectOnlyWarning(await start('bob', { env: { CONTEXT_DB_PATH: broken } }));
  });

  it('lets the session start and says so when it cannot read its input', async () => {
    expectOnlyWarning(await start('bob', { stdin: 'not json' }));
  });
});
