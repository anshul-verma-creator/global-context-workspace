import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnAntigravity } from './helpers/antigravity.js';
import { runContextCli } from './helpers/context-cli.js';
import { gitIn, makeHome, makeRepo, makeScratchDir, removeFixtures } from './helpers/fixtures.js';
import { spawnAgent, type StdioAgent } from './helpers/stdio-agent.js';

/** Git commands that throw away what another agent is working on, as each editor asks beforehand. Run `pnpm build` first. */

let home: string;
let repo: string;
let agents: StdioAgent[];

async function agent(clientName: string, user: string, env: NodeJS.ProcessEnv = {}, cwd = repo): Promise<StdioAgent> {
  const started = await spawnAgent({ cwd, home, user, clientName, env });
  agents.push(started);
  return started;
}
const claude = (id: string, cwd = repo): Promise<StdioAgent> => agent('claude-code', id, { CLAUDE_CODE_SESSION_ID: id }, cwd);

async function hook(args: string[], env: NodeJS.ProcessEnv, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await runContextCli(['hook', ...args], { cwd: repo, env: { CONTEXT_HOME: home, ...env }, stdin: JSON.stringify(input) });
  expect(result).toMatchObject({ code: 0, stderr: '' });
  return result.stdout === '' ? {} : (JSON.parse(result.stdout) as Record<string, unknown>);
}

/** What Claude Code hears before this session runs a command: nothing when it may. */
async function run(session: string, command: string, cwd = repo): Promise<string> {
  const input = { session_id: session, cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } };
  const answer = (await hook(['shell-check'], { CLAUDE_PROJECT_DIR: cwd, CLAUDE_PID: '1' }, input))['hookSpecificOutput'];
  if (answer === undefined) return '';
  const { permissionDecision, permissionDecisionReason } = answer as Record<string, string>;
  return `${permissionDecision ?? ''}: ${permissionDecisionReason ?? ''}`;
}
const hold = async (who: StdioAgent, resource: string): Promise<void> => {
  expect((await who.call('context_lease', { action: 'acquire', resource })).text).toMatch(/^Lease acquired/);
};
const change = (file: string, content = 'half of the work'): void => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};

beforeEach(() => {
  home = makeHome();
  repo = makeRepo();
  agents = [];
});
afterEach(async () => {
  await Promise.all(agents.map((started) => started.stop()));
  removeFixtures();
}, 30_000);

describe('git commands that throw work away', { timeout: 60_000 }, () => {
  it('are refused as long as another agent holds a changed file', async () => {
    const [bob] = await Promise.all([claude('bob'), claude('alice')]);
    await hold(bob, 'README.md');
    // Nothing to lose yet.
    expect(await run('alice', 'git stash')).toBe('');

    change('README.md');
    const answers = await Promise.all(['git stash', 'git checkout .', 'npm test; git reset --hard HEAD', 'npm test\ngit restore README.md'].map((command) => run('alice', command)));
    for (const answer of answers) expect(answer).toMatch(/^deny: BLOCKED: nothing was run, because `git .+` would take away work in progress of claude-code \(bob\) #.{4}: README\.md\./);
    expect(answers[2]).toContain('`git reset --hard HEAD`');

    const allowed = await Promise.all([run('alice', 'git status'), run('alice', 'git stash list'), run('alice', 'git stash push -- other.ts'), run('bob', 'git stash')]);
    expect(allowed).toEqual(['', '', '', '']);

    gitIn(repo, ['commit', '-qam', 'done']);
    expect(await run('alice', 'git stash')).toBe('');
  });

  it('may take the own changes, and new files only when the command does', async () => {
    const [bob, alice] = await Promise.all([claude('bob'), claude('alice')]);
    await hold(alice, 'README.md');
    change('README.md');
    await hold(bob, 'src/new.ts');
    change('src/new.ts');
    expect(await Promise.all([run('alice', 'git stash'), run('alice', 'git reset --hard'), run('alice', 'cd src && git checkout .')])).toEqual(['', '', '']);
    for (const answer of await Promise.all([run('alice', 'git stash -u'), run('alice', 'git clean -fd'), run('alice', 'cd src && git clean -f')])) {
      expect(answer).toMatch(/^deny: .*claude-code \(bob\) #.{4}: src\/new\.ts\./);
    }
  });

  it('do not reach another worktree', async () => {
    const tree = path.join(makeScratchDir('ctx-mcp-tree-'), 'tree');
    gitIn(repo, ['worktree', 'add', '-q', tree]);
    const [bob] = await Promise.all([claude('bob', tree), claude('alice')]);
    await hold(bob, 'README.md');
    fs.writeFileSync(path.join(tree, 'README.md'), 'half of the work');
    change('README.md', 'an older change of alice');
    expect(await run('alice', 'git stash')).toBe('');
    expect(await run('alice', `git -C "${tree}" stash`)).toMatch(/^deny: BLOCKED/);
  });

  it('are a question when another agent holds the folder', async () => {
    const [bob] = await Promise.all([claude('bob'), claude('alice')]);
    change('src/a.ts', 'a');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-qm', 'a']);
    await hold(bob, 'src');
    change('src/a.ts');
    expect(await run('alice', 'git stash')).toMatch(/^ask: claude-code \(bob\) #.{4} holds src, and `git stash` would take away changes in it that are not committed: src\/a\.ts\. Run it anyway\?$/);
  });

  it('are refused in VS Code, OpenCode and Antigravity too', async () => {
    const [bob, antigravity] = await Promise.all([
      claude('bob'),
      spawnAntigravity({ cwd: repo, home, user: 'ann' }),
      agent('vscode-agent-host', 'chat', { COPILOT_AGENT_SESSION_ID: 'chat' }),
    ]);
    agents.push(antigravity);
    await hold(bob, 'README.md');
    change('README.md');

    const vscode = (command: string): Promise<Record<string, unknown>> =>
      hook(['copilot-pre-tool-use'], { COPILOT_PROJECT_DIR: repo }, { sessionId: 'chat', cwd: repo, toolName: 'powershell', toolArgs: { command, description: 'x' } });
    const opencode = (command: string): Promise<Record<string, unknown>> => hook(['opencode'], {}, { pid: 1, directory: repo, event: 'before', tool: 'bash', args: { command } });
    const agy = (CommandLine: string): Promise<Record<string, unknown>> => antigravity.hook('PreToolUse', { toolCall: { id: '1', name: 'run_command', args: { CommandLine, Cwd: repo } } });

    const blocked = expect.stringMatching(/^BLOCKED: nothing was run, because `git stash` .*claude-code \(bob\) #.{4}: README\.md\./) as string;
    expect(await vscode('git stash')).toEqual({ permissionDecision: 'deny', permissionDecisionReason: blocked });
    expect(await opencode('git stash')).toEqual({ deny: blocked });
    expect(await agy('git stash')).toEqual({ decision: 'deny', reason: blocked });
    expect(await Promise.all([vscode('git status'), opencode('npm test'), agy('git log')])).toEqual([{}, {}, { decision: 'allow' }]);
  });
});
