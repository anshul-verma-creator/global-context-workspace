import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { antigravityHooksFile, hookCommand, installAntigravityHooks } from '../src/install-antigravity-hooks.js';

let home: string;
let file: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx it's antigravity "));
  file = antigravityHooksFile(home);
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});
const read = (): Record<string, Record<string, unknown>> => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
function given(content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

describe('installAntigravityHooks', () => {
  it('writes the file that all products of Antigravity read, once', () => {
    expect(file).toBe(path.join(home, '.gemini', 'config', 'hooks.json'));
    expect(installAntigravityHooks({ file, cliPath: '/a/cli.js' }).outcome).toBe('added');
    expect(installAntigravityHooks({ file, cliPath: '/a/cli.js' }).outcome).toBe('unchanged');
    expect(installAntigravityHooks({ file, cliPath: '/b/cli.js' }).outcome).toBe('updated');
    expect(Object.keys(read()['context-workspace'] ?? {})).toEqual(['PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']);
  });

  it('keeps the hooks of others, and stays switched off when the user did that', () => {
    given('\uFEFF{"theirs":{"Stop":[{"command":"say done"}]},"context-workspace":{"enabled":false,"Stop":[]}}');
    expect(installAntigravityHooks({ file, cliPath: '/a/cli.js' }).outcome).toBe('updated');
    expect(read()).toMatchObject({ theirs: { Stop: [{ command: 'say done' }] }, 'context-workspace': { enabled: false } });
  });

  it('leaves a file alone that it cannot read', () => {
    given('{ "theirs": ');
    expect(() => installAntigravityHooks({ file, cliPath: '/a/cli.js' })).toThrow('left alone');
    expect(fs.readFileSync(file, 'utf8')).toBe('{ "theirs": ');
  });

  it('writes a command that the shell understands, whatever the path', () => {
    const cliPath = path.join(home, 'cli.js').replace(/\\/g, '/');
    fs.writeFileSync(cliPath, "process.stdin.on('data', (d) => process.stdout.write(process.argv.slice(2).join(' ') + d))");
    for (const node of ['node', process.execPath.replace(/\\/g, '/')]) {
      expect(spawnSync(hookCommand(cliPath, node), { shell: true, input: '{"a":1}', encoding: 'utf8' })).toMatchObject({ status: 0, stdout: 'hook antigravity{"a":1}' });
    }
  });
});
