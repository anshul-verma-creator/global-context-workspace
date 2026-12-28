import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hookSettingsFile, installHooks } from '../src/install-hooks.js';

const CLI = 'E:/tools/context-workspace/apps/cli/dist/cli.js';
const OURS = {
  matcher: 'Edit|Write|NotebookEdit',
  hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'pre-tool-use'], timeout: 15 }],
};
const CHECK = {
  matcher: 'Bash|PowerShell',
  hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'shell-check'], timeout: 15 }],
};
/** In the background, so that no tool call waits for it. */
const USE = {
  matcher: '^(Skill|Agent|mcp__.+)$',
  hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'tool-use'], timeout: 15, async: true }],
};
const SHELL = {
  matcher: 'Bash|PowerShell',
  hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'shell-changes'], timeout: 15, async: true }],
};
const AFTER = { PostToolUse: [SHELL], PostToolUseFailure: [SHELL] };
const TURN = { hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'turn'], timeout: 15, async: true }] };
/** Not in the background: its answer can make Claude go on. */
const END = { hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'turn'], timeout: 15 }] };
const TURNS = { UserPromptSubmit: [TURN], Stop: [END] };
/** No matcher: every way a session can start. */
const START = { hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'session-start'], timeout: 15 }] };

let root: string;
let settings: string;

function install(cliPath = CLI): ReturnType<typeof installHooks> {
  return installHooks({ file: settings, cliPath });
}
function read(): unknown {
  return JSON.parse(fs.readFileSync(settings, 'utf8'));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-install-'));
  settings = path.join(root, '.claude', 'settings.json');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
function given(content: string): void {
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, content);
}

describe('installHooks', () => {
  it('creates the settings file when there is none', () => {
    expect(install()).toEqual({ file: settings, outcome: 'added' });
    expect(read()).toEqual({ hooks: { PreToolUse: [OURS, CHECK, USE], ...AFTER, SessionStart: [START], ...TURNS } });
  });

  it('adds what is missing to an install that has only the edit hook', () => {
    const theirs = { matcher: 'startup', hooks: [{ type: 'command', command: 'say hello' }] };
    given(JSON.stringify({ hooks: { PreToolUse: [OURS], SessionStart: [theirs] }, model: 'haiku' }));
    expect(install().outcome).toBe('updated');
    expect(read()).toEqual({ hooks: { PreToolUse: [OURS, CHECK, USE], ...AFTER, SessionStart: [theirs, START], ...TURNS }, model: 'haiku' });
  });

  it('keeps every other setting and hook', () => {
    const theirs = { matcher: 'Edit', hooks: [{ type: 'command', command: 'my-linter' }] };
    const stop = [{ hooks: [{ type: 'command', command: 'say done' }] }];
    given(JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [theirs], Stop: stop } }));
    install();
    expect(read()).toEqual({
      permissions: { allow: ['Bash(ls)'] },
      hooks: { PreToolUse: [theirs, OURS, CHECK, USE], ...AFTER, SessionStart: [START], ...TURNS, Stop: [...stop, END] },
    });
  });

  it('changes nothing the second time', () => {
    install();
    const before = fs.readFileSync(settings, 'utf8');
    expect(install().outcome).toBe('unchanged');
    expect(fs.readFileSync(settings, 'utf8')).toBe(before);
  });

  it('replaces its own entry when this checkout has moved, and keeps a hook added next to it', () => {
    const neighbour = { type: 'command', command: 'my-linter' };
    given(JSON.stringify({ hooks: { PreToolUse: [{ ...OURS, hooks: [...OURS.hooks, neighbour] }] } }));
    const moved = 'D:/new/apps/cli/dist/cli.js';
    expect(install(moved).outcome).toBe('updated');
    expect(read()).toEqual({
      hooks: {
        PreToolUse: [
          { matcher: OURS.matcher, hooks: [neighbour] },
          { ...OURS, hooks: [{ ...OURS.hooks[0], args: [moved, 'hook', 'pre-tool-use'] }] },
          { ...CHECK, hooks: [{ ...CHECK.hooks[0], args: [moved, 'hook', 'shell-check'] }] },
          { ...USE, hooks: [{ ...USE.hooks[0], args: [moved, 'hook', 'tool-use'] }] },
        ],
        PostToolUse: [{ ...SHELL, hooks: [{ ...SHELL.hooks[0], args: [moved, 'hook', 'shell-changes'] }] }],
        PostToolUseFailure: [{ ...SHELL, hooks: [{ ...SHELL.hooks[0], args: [moved, 'hook', 'shell-changes'] }] }],
        SessionStart: [{ hooks: [{ ...START.hooks[0], args: [moved, 'hook', 'session-start'] }] }],
        UserPromptSubmit: [{ hooks: [{ ...TURN.hooks[0], args: [moved, 'hook', 'turn'] }] }],
        Stop: [{ hooks: [{ ...END.hooks[0], args: [moved, 'hook', 'turn'] }] }],
      },
    });
  });

  it('accepts a file that starts with a byte-order mark', () => {
    given('\uFEFF{"model":"haiku"}');
    install();
    expect(read()).toEqual({ model: 'haiku', hooks: { PreToolUse: [OURS, CHECK, USE], ...AFTER, SessionStart: [START], ...TURNS } });
  });

  it.each([
    ['is not JSON', '{ "hooks": { // comment\n } }'],
    ['is not an object', '[]'],
    ['has hooks of an unknown shape', '{"hooks":{"PreToolUse":"x"}}'],
    ['has session-start hooks of an unknown shape', '{"hooks":{"SessionStart":{}}}'],
  ])('leaves a file alone that %s', (_name, content) => {
    given(content);
    expect(() => install()).toThrow(settings);
    expect(fs.readFileSync(settings, 'utf8')).toBe(content);
  });
});

describe('hookSettingsFile', () => {
  const home = path.resolve('/home/ada');
  function fileFor(options: string[], over: { cliPath?: string; env?: NodeJS.ProcessEnv } = {}): string {
    return hookSettingsFile({ options, cliPath: CLI, env: {}, home, repoRoot: () => root, ...over });
  }

  it('is the shared settings file of the repository by default', () => {
    expect(fileFor([])).toBe(settings);
  });

  it('is the unshared one with --local', () => {
    expect(fileFor(['--local'])).toBe(path.join(root, '.claude', 'settings.local.json'));
  });

  it("is the developer's own settings with --user, without looking at a repository", () => {
    const repoRoot = (): string => {
      throw new Error('looked at a repository');
    };
    expect(hookSettingsFile({ options: ['--user'], cliPath: CLI, env: {}, home, repoRoot })).toBe(
      path.join(home, '.claude', 'settings.json'),
    );
  });

  it('follows CLAUDE_CONFIG_DIR with --user', () => {
    expect(fileFor(['--user'], { env: { CLAUDE_CONFIG_DIR: root } })).toBe(path.join(root, 'settings.json'));
  });

  it.each([[['--local', '--user']], [['--usr']]])('refuses %j', (options) => {
    expect(() => fileFor(options)).toThrow('install-hooks takes');
  });

  it('refuses --user from a linked worktree, whose removal would switch every check off', () => {
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: /somewhere/.git/worktrees/x\n');
    const cliPath = `${root.replace(/\\/g, '/')}/apps/cli/dist/cli.js`;
    expect(() => fileFor(['--user'], { cliPath })).toThrow('main checkout');
    expect(fileFor(['--local'], { cliPath })).toBe(path.join(root, '.claude', 'settings.local.json'));
  });

  it('accepts --user from a main checkout', () => {
    fs.mkdirSync(path.join(root, '.git'));
    const cliPath = `${root.replace(/\\/g, '/')}/apps/cli/dist/cli.js`;
    expect(fileFor(['--user'], { cliPath })).toBe(path.join(home, '.claude', 'settings.json'));
  });
});
