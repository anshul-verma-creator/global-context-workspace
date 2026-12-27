import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lastingPath, nodeFor, serverPathOf, setup } from '../src/setup/setup.js';
import type { Place } from '../src/setup/editors.js';

let home: string;
let place: Place;
const CLI = '/tools/node_modules/context-workspace/dist/cli.js';
const FILES = {
  claude: '.claude.json',
  claudeHooks: '.claude/settings.json',
  vscode: 'AppData/Roaming/Code/User/mcp.json',
  cursor: '.cursor/mcp.json',
  codex: '.codex/config.toml',
  opencode: '.config/opencode/opencode.json',
  antigravity: '.gemini/config/mcp_config.json',
  antigravityHooks: '.gemini/config/hooks.json',
};
const at = (file: string): string => path.join(home, file);
const text = (file: string): string => fs.readFileSync(at(file), 'utf8');
const json = (file: string): Record<string, Record<string, unknown>> => JSON.parse(text(file)) as Record<string, Record<string, unknown>>;
function given(file: string, content: string): void {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), content);
}
/** What the editors are told to start: the name on Windows, a path elsewhere. */
const NODE = process.platform === 'win32' ? 'node' : fs.realpathSync(process.execPath);
const run = (...options: string[]): string => setup({ options, cliPath: CLI, place });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx it's setup "));
  place = { home, env: { APPDATA: at('AppData/Roaming'), Path: process.platform === 'win32' ? path.dirname(process.execPath) : '' }, platform: 'win32' };
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

const TOML = '# my settings\r\nmodel = "x"\r\n\r\n[mcp_servers.mine]\r\ncommand = "mine"\r\n\r\n[mcp_servers.mine.env]\r\nA = "[1]"\r\n';

describe('setup', () => {
  it('connects every editor that is here, once, and takes all of it back', () => {
    given(FILES.claude, '{\n\t"numStartups": 7,\n\t"mcpServers": {\n\t\t"mine": {\n\t\t\t"command": "mine"\n\t\t}\n\t}\n}\n');
    given(FILES.claudeHooks, '{"model":"haiku","hooks":{"Stop":[{"hooks":[{"type":"command","command":"say done"}]}]}}');
    given(FILES.vscode, '{"servers":{},"inputs":[]}');
    given(FILES.cursor, '{"mcpServers":{"mine":{"command":"mine"}}}');
    given(FILES.codex, TOML);
    given(FILES.opencode, '{"$schema":"https://opencode.ai/config.json"}');
    given(FILES.antigravity, '{"mcpServers":{"mine":{"command":"mine"}}}');
    const before = Object.fromEntries(Object.values(FILES).filter((file) => fs.existsSync(at(file))).map((file) => [file, text(file)]));

    const told = run();
    for (const name of ['Claude Code', 'VS Code', 'Cursor', 'Codex', 'OpenCode', 'Antigravity']) expect(told).toMatch(new RegExp(`${name} +connected`));
    const server = serverPathOf(CLI);
    expect(json(FILES.claude)).toMatchObject({ numStartups: 7, mcpServers: { mine: { command: 'mine' }, 'context-workspace': { type: 'stdio', command: NODE, args: [server] } } });
    expect(text(FILES.claude)).toContain('\n\t"numStartups": 7');
    expect(json(FILES.vscode)['servers']).toHaveProperty('context-workspace');
    expect(json(FILES.cursor)['mcpServers']).toHaveProperty('context-workspace');
    expect(json(FILES.opencode)['mcp']).toEqual({ 'context-workspace': { type: 'local', command: [NODE, server], enabled: true } });
    expect(json(FILES.antigravity)['mcpServers']).toHaveProperty('context-workspace');
    expect(text(FILES.codex)).toBe(`${TOML}\r\n[mcp_servers.context-workspace]\r\ncommand = "${NODE}"\r\nargs = ["${server}"]\r\n`);
    expect(JSON.stringify(json(FILES.claudeHooks))).toContain(CLI);
    expect(text(FILES.antigravityHooks)).toContain(CLI);

    expect(run().match(/was connected already/g)).toHaveLength(6);

    expect(run('--undo').match(/ disconnected/g)).toHaveLength(6);
    for (const [file, content] of Object.entries(before)) {
      if (file.endsWith('.toml')) expect(text(file)).toBe(content);
      else expect({ mcp: {}, ...json(file) }).toEqual({ mcp: {}, ...(JSON.parse(content) as object) });
      expect(text(`${file}.before-context-workspace`)).toBe(content);
    }
    expect(fs.existsSync(at(FILES.antigravityHooks))).toBe(false);
    expect(fs.existsSync(at('.copilot/hooks/context-workspace.json'))).toBe(false);
    expect(fs.existsSync(at('.config/opencode/plugins/context-workspace.js'))).toBe(false);
    expect(run('--undo').match(/was not connected/g)).toHaveLength(6);
  });

  it('replaces the entry of an earlier place, and keeps what the user added to it', () => {
    given(FILES.claude, '{"mcpServers":{"context-workspace":{"type":"stdio","command":"node","args":["/old/apps/mcp/dist/cli.js"],"env":{"CONTEXT_USER":"ann"}}}}');
    given(FILES.codex, '[mcp_servers."context-workspace"]\ncommand = "node"\nargs = [\n  "/old/cli.js"\n]\n\n[mcp_servers.context-workspace.env]\nA = "b"\n\n[tools]\nx = 1\n');
    run();
    expect(json(FILES.claude)['mcpServers']).toEqual({ 'context-workspace': { type: 'stdio', command: NODE, args: [serverPathOf(CLI)], env: { CONTEXT_USER: 'ann' } } });
    expect(text(FILES.codex)).toBe(`[mcp_servers."context-workspace"]\ncommand = "${NODE}"\nargs = ["${serverPathOf(CLI)}"]\n\n[mcp_servers.context-workspace.env]\nA = "b"\n\n[tools]\nx = 1\n`);
  });

  it('keeps what the user added to our entry for Codex, and comments that belong to the next one', () => {
    const added = [
      'model = "x"', '', '[mcp_servers.context-workspace]', 'startup_timeout_sec = 30', 'args = ["/old/cli.js"]', 'command = "node"', 'nested = [', '  ["A"],', ']', '',
      '[mcp_servers.context-workspace.tools.context_get]', 'approval_mode = "approve"', '', '# my work server', '# [mcp_servers.off]', '[mcp_servers.mine]', 'command = "mine"', '',
    ].join('\n');
    given(FILES.codex, added.replace(/nested = \[\n.*\n\]\n/, ''));
    run();
    expect(text(FILES.codex)).toContain('startup_timeout_sec = 30');
    expect(text(FILES.codex)).toContain('[mcp_servers.context-workspace.tools.context_get]\napproval_mode = "approve"\n\n# my work server\n# [mcp_servers.off]\n[mcp_servers.mine]');
    expect(run()).toMatch(/Codex +was connected already/);
    run('--undo');
    expect(text(FILES.codex)).toBe('model = "x"\n\n# my work server\n# [mcp_servers.off]\n[mcp_servers.mine]\ncommand = "mine"\n');

    // A line that only looks like the start of a table: rather nothing than half of it.
    given(FILES.codex, added);
    expect(run('--undo')).toMatch(/Codex +NOT changed:\n.*left alone/);
    expect(text(FILES.codex)).toBe(added);
  });

  it.each([
    ['is written in one line', '[mcp_servers]\ncontext-workspace = { command = "node", args = ["/old/cli.js"] }\n'],
    ['is not valid', 'model = \n'],
  ])('leaves the settings of Codex alone when the entry or the file %s', (_name, content) => {
    given(FILES.codex, content);
    const told = run();
    expect(told).toMatch(/Codex +NOT changed:\n.*left alone/);
    expect(told).toContain('[mcp_servers.context-workspace]');
    expect(text(FILES.codex)).toBe(content);
    expect(fs.readdirSync(at('.codex'))).toEqual(['config.toml']);
  });

  it('takes the hooks out although it cannot read the other file, and does not ask for the entry', () => {
    given(FILES.vscode, '{}');
    run();
    given(FILES.vscode, `// mine\n${text(FILES.vscode)}`);
    const told = run('--undo');
    expect(told).toMatch(/VS Code +only partly done:\n.*not valid JSON.*\n +Take "context-workspace" out of it yourself/);
    expect(fs.existsSync(at('.copilot/hooks/context-workspace.json'))).toBe(false);
  });

  it('leaves no second copy behind when a file cannot be changed', () => {
    given(FILES.cursor, '{}');
    fs.mkdirSync(at('.cursor/kept'));
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('EPERM');
    });
    try {
      expect(run()).toMatch(/Cursor +NOT changed:\n.*may be write-protected/);
    } finally {
      rename.mockRestore();
    }
    expect(fs.readdirSync(at('.cursor')).filter((file) => file.endsWith('.tmp'))).toEqual([]);
  });

  it('leaves a file with comments alone, says what to put there, and connects the others', () => {
    const commented = '{\n  // mine\n  "mcpServers": {}\n}\n';
    given(FILES.cursor, commented);
    given(FILES.codex, '');
    const told = run();
    expect(text(FILES.cursor)).toBe(commented);
    expect(told).toMatch(/Cursor +NOT changed:\n.*not valid JSON/);
    expect(told).toContain('Put this into it yourself:\n      "mcpServers": {');
    expect(told).toMatch(/Codex +connected/);
  });

  it('says so when there is no editor, and touches nothing', () => {
    expect(run()).toMatch(/^No editor was found/);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('does not enter a copy that will be gone soon', () => {
    given(FILES.cursor, '{}');
    for (const folder of ['.npm/_npx/1a2b', 'pnpm-cache/dlx/1a2b/node_modules/.pnpm/x', 'tmp/bunx-1000-context-workspace@latest', 'tmp/xfs-1a2b/dlx-77']) {
      const cliPath = `/u/${folder}/node_modules/context-workspace/dist/cli.js`;
      expect(() => setup({ options: [], cliPath, place })).toThrow('npm install -g context-workspace');
    }
    expect(text(FILES.cursor)).toBe('{}');
    expect(() => run('--all')).toThrow('setup takes nothing, or --undo');
  });
});

describe('nodeFor', () => {
  it.runIf(process.platform === 'win32')('is a name on Windows, or the path when only this shell knows it', () => {
    expect(nodeFor(place)).toBe('node');
    const real = fs.realpathSync(process.execPath).replace(/\\/g, '/');
    expect(nodeFor({ ...place, env: { Path: 'C:\\nowhere' } })).toBe(real);
  });

  it.skipIf(process.platform === 'win32')('is the path that stays when Node is updated, elsewhere', () => {
    const real = path.join(fs.realpathSync(home), 'Cellar/24.1.0/node');
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, '');
    fs.mkdirSync(at('bin'));
    fs.symlinkSync(real, at('bin/node'));
    expect(nodeFor({ ...place, platform: 'darwin', env: { PATH: `/nowhere:${at('bin')}` } }, real)).toBe(at('bin/node'));
    expect(nodeFor({ ...place, platform: 'linux', env: { PATH: '/nowhere' } }, real)).toBe(real);
  });
});

describe('lastingPath', () => {
  it.skipIf(process.platform === 'win32')('is the link of pnpm that leads to the present version', () => {
    const real = at('5/.pnpm/context-workspace@0.1.0/node_modules/context-workspace/dist/cli.js');
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, '');
    expect(lastingPath(real)).toBe(real);
    fs.mkdirSync(at('5/node_modules'));
    fs.symlinkSync(at('5/.pnpm/context-workspace@0.1.0/node_modules/context-workspace'), at('5/node_modules/context-workspace'));
    expect(lastingPath(real)).toBe(at('5/node_modules/context-workspace/dist/cli.js'));
    expect(lastingPath(CLI)).toBe(CLI);
  });
});
