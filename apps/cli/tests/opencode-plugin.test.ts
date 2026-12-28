import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { installOpencodePlugin, opencodePluginFile } from '../src/install-opencode-plugin.js';

type Hook = (input: Record<string, unknown>, output: Record<string, unknown>) => Promise<void>;
type Plugin = Record<'event' | 'chat.message' | 'experimental.chat.system.transform' | 'tool.execute.before' | 'tool.execute.after', Hook>;

/** Node's own import, as in OpenCode. The one of the test runner fails on a path with a space or a tilde. */
const load = vm.runInThisContext('(url) => import(url)', {
  importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
}) as (url: string) => Promise<unknown>;

let home: string;
let asked: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx it's ~1 opencode "));
  asked = path.join(home, 'asked.jsonl');
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

/** The plugin as OpenCode loads it, with a stand-in for the `context` command that gives this answer. */
async function plugin(answer: string | undefined): Promise<Plugin> {
  const cliPath = path.join(home, 'cli.mjs');
  if (answer !== undefined) {
    fs.writeFileSync(
      cliPath,
      `import fs from 'node:fs';const q=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(asked)},q+'\\n');process.stdout.write(${JSON.stringify(answer)})`,
    );
  }
  const file = opencodePluginFile({}, home);
  installOpencodePlugin({ file, cliPath });
  const copy = file.replace(/\.js$/, `-${String(Math.random()).slice(2)}.mjs`); // a fresh module each time
  fs.copyFileSync(file, copy);
  const module = (await load(pathToFileURL(copy).href)) as Record<string, (input: { directory: string }) => Promise<Plugin>>;
  const make = module['ContextWorkspace'];
  if (make === undefined || Object.keys(module).length !== 1) throw new Error('OpenCode runs every export as a plugin');
  return make({ directory: '/shop' });
}
const questions = (): Record<string, unknown>[] =>
  fs.readFileSync(asked, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
const edit = (hooks: Plugin): Promise<void> => hooks['tool.execute.before']({ tool: 'edit', sessionID: 'a', callID: '1' }, { args: { filePath: 'a.ts' } });
const message = (hooks: Plugin, text: string, sessionID = 'a'): Promise<void> =>
  hooks['chat.message']({ sessionID }, { parts: [{ type: 'text', text }, { type: 'text', text: 'added by OpenCode', synthetic: true }] });

describe('OpenCode plugin', { timeout: 30_000 }, () => {
  it('is installed once, in a file of its own', () => {
    const file = opencodePluginFile({ XDG_CONFIG_HOME: home }, '/elsewhere');
    expect(file).toBe(path.join(home, 'opencode', 'plugins', 'context-workspace.js'));
    expect(installOpencodePlugin({ file, cliPath: '/a/cli.js' }).outcome).toBe('added');
    expect(installOpencodePlugin({ file, cliPath: '/a/cli.js' }).outcome).toBe('unchanged');
    expect(installOpencodePlugin({ file, cliPath: '/b/cli.js' }).outcome).toBe('updated');
  });

  it('refuses an edit only when told to', async () => {
    await expect(edit(await plugin('{"deny":"BLOCKED: held by bob"}'))).rejects.toThrow('BLOCKED: held by bob');
    await expect(edit(await plugin('{}'))).resolves.toBeUndefined();
    expect(questions()[0]).toMatchObject({ event: 'before', tool: 'edit', args: { filePath: 'a.ts' }, directory: '/shop', pid: process.pid });
  });

  it.each([
    ['is gone', undefined],
    ['answers nonsense', 'Error: no such table'],
  ])('lets OpenCode work as usual when our command %s', async (_name, answer) => {
    const hooks = await plugin(answer);
    await expect(edit(hooks)).resolves.toBeUndefined();
    await message(hooks, 'Build the screens');
    const output = { system: ['You are a coding agent'] };
    await hooks['experimental.chat.system.transform']({ sessionID: 'a' }, output);
    expect(output.system).toEqual(['You are a coding agent']);
  });

  it('gives the context to the model of this chat, not to the one that names it', async () => {
    const hooks = await plugin('{"connected":true,"context":"bob is at work"}');
    await message(hooks, 'Build the screens');
    expect(questions()).toEqual([expect.objectContaining({ event: 'message', prompt: 'Build the screens' })]);
    const systemOf = async (sessionID: string, first: string): Promise<string[]> => {
      const output = { system: [first] };
      await hooks['experimental.chat.system.transform']({ sessionID }, output);
      return output.system;
    };
    expect(await systemOf('a', 'You are a coding agent')).toEqual(['You are a coding agent', 'bob is at work']);
    expect(await systemOf('a', 'You are a title generator.')).toHaveLength(1);
    expect(await systemOf('b', 'You are a coding agent')).toHaveLength(1);
  });

  it('asks again while our server has not started, but not for ever', async () => {
    const hooks = await plugin('{"connected":false}');
    await message(hooks, 'Build the screens');
    for (let i = 0; i < 6; i++) await hooks['experimental.chat.system.transform']({ sessionID: 'a' }, { system: [] });
    expect(questions().map((question) => question['prompt'])).toEqual(Array(4).fill('Build the screens'));
  });

  it('asks before a terminal command only when git may throw something away', async () => {
    const hooks = await plugin('{"deny":"BLOCKED: bob holds a.ts"}');
    const run = (command: string): Promise<void> => hooks['tool.execute.before']({ tool: 'bash', sessionID: 'a', callID: '1' }, { args: { command } });
    await run('npm test');
    await run('git status');
    await expect(run('git add . && git stash')).rejects.toThrow('BLOCKED: bob holds a.ts');
    expect(questions()).toEqual([expect.objectContaining({ event: 'before', tool: 'bash', args: { command: 'git add . && git stash' } })]);
  });

  it('does not take the request of a helper chat for a new task', async () => {
    const hooks = await plugin('{"connected":true}');
    await hooks.event({ event: { type: 'session.created', properties: { info: { id: 'helper', parentID: 'a' } } } }, {});
    await message(hooks, 'Explore the code', 'helper');
    expect(questions()[0]).not.toHaveProperty('prompt');
  });

  it('adds what a terminal command did to others below its result, and leaves our own tools alone', async () => {
    const hooks = await plugin('{"note":"bob holds a.ts"}');
    const run = async (tool: string): Promise<unknown> => {
      const output = { output: 'result' };
      await hooks['tool.execute.before']({ tool, sessionID: 'a', callID: tool }, { args: { command: 'npm run format' } });
      await hooks['tool.execute.after']({ tool, sessionID: 'a', callID: tool, args: { command: 'npm run format' } }, output);
      return output.output;
    };
    expect(await run('bash')).toBe('result\n\n[context-workspace: news from other agents]\nbob holds a.ts');
    expect(await run('context-workspace_context_lease')).toBe('result');
    expect(await run('read')).toBe('result'); // the news of the last seconds can wait
    expect(questions()).toEqual([expect.objectContaining({ event: 'after', command: 'npm run format', durationMs: expect.any(Number) as number })]);
  });
});
