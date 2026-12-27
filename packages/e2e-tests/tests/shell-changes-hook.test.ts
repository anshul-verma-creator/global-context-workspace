import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runContextCli } from './helpers/context-cli.js';
import { gitIn, makeHome, makeRepo, makeScratchDir, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** `context hook shell-changes` as Claude Code runs it after a terminal command. Run `pnpm build` first. */

let home: string;
let repo: string;
let agents: StdioAgent[];

async function claude(session: string, cwd = repo): Promise<StdioAgent> {
  const agent = await spawnAgent({ cwd, home, user: session, clientName: 'claude-code', env: { CLAUDE_CODE_SESSION_ID: session } });
  agents.push(agent);
  return agent;
}

/** The hook after a command that has just ended. */
async function ranCommand(session: string, over: { cwd?: string; projectDir?: string; durationMs?: number } = {}): Promise<string> {
  const projectDir = over.projectDir ?? repo;
  const result = await runContextCli(['hook', 'shell-changes'], {
    cwd: projectDir,
    env: { CONTEXT_HOME: home, CLAUDE_PROJECT_DIR: projectDir, CLAUDE_PID: '1' },
    stdin: JSON.stringify({
      session_id: session,
      cwd: over.cwd ?? projectDir,
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'node build.js' },
      duration_ms: over.durationMs ?? 500,
    }),
  });
  expect(result).toMatchObject({ code: 0, stderr: '' });
  if (result.stdout === '') return '';
  return (JSON.parse(result.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
}

function write(file: string, ageMs = 0): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'new');
  const time = new Date(Date.now() - ageMs);
  fs.utimesSync(file, time, time);
}
const check = async (agent: StdioAgent, resource: string): Promise<string> => (await agent.call('context_lease', { action: 'check', resource })).text;

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  agents = [];
});
afterEach(async () => {
  await Promise.all(agents.map((agent) => agent.stop()));
  removeFixtures();
}, 30_000);

describe('shell-changes hook', { timeout: 30_000 }, () => {
  it('holds the changed and new files for the session, not older or ignored ones or what a compiler leaves behind', async () => {
    await claude('alice');
    const bob = await claude('bob');
    write(path.join(repo, '.gitignore'), 60_000);
    fs.writeFileSync(path.join(repo, '.gitignore'), 'logs/\n');
    fs.utimesSync(path.join(repo, '.gitignore'), new Date(0), new Date(0));
    write(path.join(repo, 'README.md'));
    write(path.join(repo, 'src/new file.ts'));
    write(path.join(repo, 'src/old.ts'), 60_000);
    write(path.join(repo, 'logs/run.txt'));
    write(path.join(repo, 'tsconfig.tsbuildinfo'));

    expect(await ranCommand('alice')).toBe('');
    expect(await check(bob, 'README.md')).toContain('claude-code (alice)');
    expect(await check(bob, 'src/new file.ts')).toContain('claude-code (alice)');
    for (const free of ['src/old.ts', 'logs/run.txt', '.gitignore', 'tsconfig.tsbuildinfo']) expect(await check(bob, free)).toMatch(/^Free/);
  });

  it('claims nothing that a commit or a checkout brought', async () => {
    await claude('alice');
    const bob = await claude('bob');
    write(path.join(repo, 'src/a.ts'));
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'a']);
    expect(await ranCommand('alice')).toBe('');
    expect(await check(bob, 'src/a.ts')).toMatch(/^Free/);
  });

  it('tells the agent when it changed a file that another one holds, unless that one was at work on it', async () => {
    await claude('alice');
    const bob = await claude('bob');
    await bob.call('context_lease', { action: 'acquire', resource: 'src/held.ts' });
    write(path.join(repo, 'src/held.ts'));
    // Bob took it while this command ran.
    expect(await ranCommand('alice', { durationMs: 60_000 })).toBe('');

    // Long enough that Bob's lease lies before the command, also when the hook starts late on a busy computer.
    await new Promise((resolve) => setTimeout(resolve, 6000));
    write(path.join(repo, 'src/held.ts'));
    const told = await ranCommand('alice', { durationMs: 3000 });
    expect(told).toContain('src/held.ts');
    expect(told).toContain('`node build.js`');
  });

  it('works in a folder without git, and passes over its dependencies', async () => {
    const plain = makeScratchDir('ctx-plain-');
    fs.writeFileSync(path.join(plain, '.context-workspace.json'), JSON.stringify({ repositoryId: 'plain' }));
    fs.utimesSync(path.join(plain, '.context-workspace.json'), new Date(0), new Date(0));
    await claude('alice', plain);
    const bob = await claude('bob', plain);
    write(path.join(plain, 'site/index.html'));
    write(path.join(plain, 'node_modules/x/index.js'));
    expect(await ranCommand('alice', { projectDir: plain })).toBe('');
    expect(await check(bob, 'site/index.html')).toContain('claude-code (alice)');
    expect(await check(bob, 'node_modules/x/index.js')).toMatch(/^Free/);
  });

  it('is silent, and creates no store, in a project no agent has opened', async () => {
    write(path.join(repo, 'README.md'));
    expect(await ranCommand('alice')).toBe('');
    expect(fs.readdirSync(home)).toEqual([]);
  });
});
