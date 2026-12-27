import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nodeFor, serverPathOf, setup } from '../src/setup/setup.js';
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
const run = (...options: string[]): string => setup({ options, cliPath: CLI, place });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx it's setup "));
  place = { home, env: { APPDATA: at('AppData/Roaming') }, platform: 'win32' };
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
    expect(json(FILES.claude)).toMatchObject({ numStartups: 7, mcpServers: { mine: { command: 'mine' }, 'context-workspace': { type: 'stdio', command: 'node', args: [server] } } });
    expect(text(FILES.claude)).toContain('\n\t"numStartups": 7');
    expect(json(FILES.vscode)['servers']).toHaveProperty('context-workspace');
    expect(json(FILES.cursor)['mcpServers']).toHaveProperty('context-workspace');
    expect(json(FILES.opencode)['mcp']).toEqual({ 'context-workspace': { type: 'local', command: ['node', server], enabled: true } });
    expect(json(FILES.antigravity)['mcpServers']).toHaveProperty('context-workspace');
    expect(text(FILES.codex)).toBe(`${TOML}\r\n[mcp_servers.context-workspace]\r\ncommand = "node"\r\nargs = ["${server}"]\r\n`);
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
    expect(json(FILES.claude)['mcpServers']).toEqual({ 'context-workspace': { type: 'stdio', command: 'node', args: [serverPathOf(CLI)], env: { CONTEXT_USER: 'ann' } } });
    expect(text(FILES.codex)).toBe(`[tools]\nx = 1\n\n[mcp_servers.context-workspace]\ncommand = "node"\nargs = ["${serverPathOf(CLI)}"]\n`);
  });

  it('leaves a file with comments alone, says what to put there, and connects the others', () => {
    const commented = '{\n  // mine\n  "mcpServers": {}\n}\n';
    given(FILES.cursor, commented);
    given(FILES.codex, '');
    const told = run();
    expect(text(FILES.cursor)).toBe(commented);
    expect(told).toMatch(/Cursor +NOT changed: .*not valid JSON/);
    expect(told).toContain(`Put this into ${at(FILES.cursor)} yourself:\n    "mcpServers": {`);
    expect(told).toMatch(/Codex +connected/);
  });

  it('says so when there is no editor, and touches nothing', () => {
    expect(run()).toMatch(/^No editor was found/);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('does not enter a copy that will be gone soon', () => {
    given(FILES.cursor, '{}');
    const cliPath = '/u/.npm/_npx/1a2b/node_modules/context-workspace/dist/cli.js';
    expect(() => setup({ options: [], cliPath, place })).toThrow('npm install -g context-workspace');
    expect(text(FILES.cursor)).toBe('{}');
    expect(() => run('--all')).toThrow('setup takes nothing, or --undo');
  });
});

describe('nodeFor', () => {
  it('is found by name on Windows', () => {
    expect(nodeFor(place)).toBe('node');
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
