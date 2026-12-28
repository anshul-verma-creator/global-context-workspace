import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installVscodeHooks, vscodeHooksFile } from '../src/install-vscode-hooks.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx it's vscode "));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

interface Entry {
  matcher?: string;
  powershell: string;
  bash: string;
}
function installed(cliPath: string): Record<string, Entry[]> {
  const file = vscodeHooksFile({}, home);
  installVscodeHooks({ file, cliPath });
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { hooks: Record<string, Entry[]> }).hooks;
}
/** Runs a hook the way VS Code does on this system. */
function run(entry: Entry | undefined, stdin = '{}'): { status: number | null; stdout: string } {
  const [shell, args] =
    process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', entry?.powershell ?? '']]
      : ['bash', ['-c', entry?.bash ?? '']];
  return spawnSync(shell, args, { input: stdin, encoding: 'utf8' });
}

describe('installVscodeHooks', () => {
  it('writes a file of its own next to the hooks of others, once', () => {
    const file = vscodeHooksFile({}, home);
    expect(file).toBe(path.join(home, '.copilot', 'hooks', 'context-workspace.json'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), 'mine.json'), 'left alone');

    expect(installVscodeHooks({ file, cliPath: '/a/cli.js' }).outcome).toBe('added');
    expect(installVscodeHooks({ file, cliPath: '/a/cli.js' }).outcome).toBe('unchanged');
    expect(installVscodeHooks({ file, cliPath: '/b/cli.js' }).outcome).toBe('updated');
    expect(fs.readFileSync(path.join(path.dirname(file), 'mine.json'), 'utf8')).toBe('left alone');
  });

  it('follows COPILOT_HOME', () => {
    expect(vscodeHooksFile({ COPILOT_HOME: home }, '/elsewhere')).toBe(path.join(home, 'hooks', 'context-workspace.json'));
  });

  it('checks only tools that change files or run a command', () => {
    const { preToolUse } = installed('/a/cli.js');
    expect(preToolUse?.map((entry) => entry.matcher)).toEqual(['apply_patch|create|edit|str_replace_editor|bash|powershell']);
  });

  it('passes on what the hook answers', () => {
    const cliPath = path.join(home, 'cli.js');
    fs.writeFileSync(cliPath, "process.stdin.on('data', (d) => process.stdout.write(process.argv.slice(2).join(' ') + d))");
    expect(run(installed(cliPath)['preToolUse']?.[0], '{"a":1}')).toMatchObject({ status: 0, stdout: 'hook copilot-pre-tool-use{"a":1}' });
  });

  // VS Code refuses every edit when this hook reports a failure.
  it.each([
    ['its script is gone', undefined],
    ['it crashes', 'process.exit(3)'],
  ])('never reports a failure, even when %s', (_name, script) => {
    const cliPath = path.join(home, 'cli.js');
    if (script !== undefined) fs.writeFileSync(cliPath, script);
    for (const [entry] of Object.values(installed(cliPath))) expect(run(entry)).toMatchObject({ status: 0, stdout: '' });
  }, 30_000);
});
