import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installHooks } from '../src/install-hooks.js';

const CLI = 'E:/tools/context-workspace/apps/cli/dist/cli.js';
const OURS = {
  matcher: 'Edit|Write|NotebookEdit',
  hooks: [{ type: 'command', command: 'node', args: [CLI, 'hook', 'pre-tool-use'], timeout: 15 }],
};

let root: string;
let settings: string;

function install(cliPath = CLI, local = false): ReturnType<typeof installHooks> {
  return installHooks({ rootPath: root, cliPath, local });
}
function read(file = settings): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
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
    expect(read()).toEqual({ hooks: { PreToolUse: [OURS] } });
  });

  it('keeps every other setting and hook', () => {
    const theirs = { matcher: 'Edit', hooks: [{ type: 'command', command: 'my-linter' }] };
    const stop = [{ hooks: [{ type: 'command', command: 'say done' }] }];
    given(JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [theirs], Stop: stop } }));
    install();
    expect(read()).toEqual({
      permissions: { allow: ['Bash(ls)'] },
      hooks: { PreToolUse: [theirs, OURS], Stop: stop },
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
        ],
      },
    });
  });

  it('accepts a file that starts with a byte-order mark', () => {
    given('\uFEFF{"model":"haiku"}');
    install();
    expect(read()).toEqual({ model: 'haiku', hooks: { PreToolUse: [OURS] } });
  });

  it.each([
    ['is not JSON', '{ "hooks": { // comment\n } }'],
    ['is not an object', '[]'],
    ['has hooks of an unknown shape', '{"hooks":{"PreToolUse":"x"}}'],
  ])('leaves a file alone that %s', (_name, content) => {
    given(content);
    expect(() => install()).toThrow(settings);
    expect(fs.readFileSync(settings, 'utf8')).toBe(content);
  });

  it('can write to the personal settings file instead', () => {
    const local = path.join(root, '.claude', 'settings.local.json');
    expect(install(CLI, true)).toEqual({ file: local, outcome: 'added' });
    expect(read(local)).toEqual({ hooks: { PreToolUse: [OURS] } });
    expect(fs.existsSync(settings)).toBe(false);
  });
});
