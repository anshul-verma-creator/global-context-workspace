import fs from 'node:fs';
import path from 'node:path';
import { requireLastingCopy } from '../install-hooks.js';
import { editorsOf } from './editors.js';
import type { Editor, Part, Place } from './editors.js';

/** Folders that a shell or a command made for itself. */
const PASSING = /multishell|[\\/]_npx[\\/]|node_modules/;

/**
 * What starts Node from an editor. One that was not started from a terminal knows only the lasting folders: on Windows
 * a name in one of those is enough. Elsewhere it gets the path that the user's shell uses, which stays the same after
 * an update.
 */
export function nodeFor({ env, platform }: Place, running = process.execPath): string {
  const isWindows = platform === 'win32';
  const real = fs.realpathSync(running);
  const [, list = ''] = Object.entries(env).find(([name]) => (isWindows ? /^path$/i : /^PATH$/).test(name)) ?? [];
  const lasting = list
    .split(isWindows ? ';' : ':')
    .filter((folder) => path.isAbsolute(folder) && !PASSING.test(folder))
    .map((folder) => path.join(folder, isWindows ? 'node.exe' : 'node'))
    .find((file) => fs.existsSync(file) && fs.realpathSync(file) === real);
  if (lasting === undefined) return real.replace(/\\/g, '/');
  return isWindows ? 'node' : lasting;
}

/** pnpm keeps each version in a folder of its own, with a link that leads to the present one. */
export function lastingPath(cliPath: string): string {
  const [, above, inside] = /^(.*?)(?:\/node_modules)?\/\.pnpm\/[^/]+\/node_modules\/(context-workspace\/.*)$/.exec(cliPath) ?? [];
  if (above === undefined || inside === undefined) return cliPath;
  const link = `${above}/node_modules/${inside}`;
  return fs.existsSync(link) && fs.realpathSync(link) === fs.realpathSync(cliPath) ? link : cliPath;
}

/** The server of this copy: next to the command in the npm package, in its own folder in the repository. */
export function serverPathOf(cliPath: string): string {
  const packaged = path.join(path.dirname(cliPath), 'mcp.js');
  const file = fs.existsSync(packaged) ? packaged : path.resolve(path.dirname(cliPath), '../../mcp/dist/cli.js');
  return file.replace(/\\/g, '/');
}

/** Does one part, or says what the user has to do instead. */
function attempt(part: Part, act: () => boolean, instead: string): { isChanged: boolean; problem?: string } {
  try {
    return { isChanged: act() };
  } catch (err) {
    return { isChanged: false, problem: `    ${(err instanceof Error ? err.message : String(err)).split('\n')[0] ?? ''}\n    ${instead.replace(/\n/g, '\n      ')}` };
  }
}

function report({ name, isHere, server, hooks }: Editor, isUndo: boolean): string {
  const line = (text: string): string => `  ${name.padEnd(12)} ${text}`;
  if (!isHere) return line('not found');
  const entry = isUndo ? 'Take "context-workspace" out of it yourself.' : `Put this into it yourself:\n${server.example}`;
  const done = [
    attempt(server, isUndo ? server.disconnect : server.connect, entry),
    ...(hooks !== undefined ? [attempt(hooks, isUndo ? hooks.disconnect : hooks.connect, isUndo ? entry : 'Until this works, edits are not checked. Run setup again afterwards.')] : []),
  ];
  const problems = done.flatMap(({ problem }) => problem ?? []);
  if (problems.length > 0) return [line(problems.length === done.length ? 'NOT changed:' : 'only partly done:'), ...problems].join('\n');
  const isChanged = done.some((part) => part.isChanged);
  if (isUndo) return line(isChanged ? 'disconnected' : 'was not connected');
  return line(`${isChanged ? 'connected' : 'was connected already'}${hooks === undefined ? ' (its agent has to reserve files itself)' : ''}`);
}

/** Connects every editor on this computer, or takes that back. Returns what to tell the user. */
export function setup(input: { options: string[]; cliPath: string; place: Place }): string {
  const { options, place } = input;
  const isUndo = options[0] === '--undo';
  if (options.length > (isUndo ? 1 : 0)) throw new Error('setup takes nothing, or --undo');
  if (!isUndo) requireLastingCopy(input.cliPath, 'setup');

  const cliPath = lastingPath(input.cliPath);
  const editors = editorsOf(place, { node: nodeFor(place), cliPath, serverPath: serverPathOf(cliPath) });
  const lines = editors.map((editor) => report(editor, isUndo));
  if (!editors.some((editor) => editor.isHere)) return `No editor was found on this computer. Start one once, then run this again.\n${lines.join('\n')}\n`;
  const next = isUndo
    ? 'Restart these programs. What your agents noted stays in the folder .context-runtime in your user folder; delete that if you do not need it.'
    : 'Restart these programs, then work as always. See your agents live: context live\nThe settings from before are kept next to each file, with .before-context-workspace at the end. To take all of it back: context setup --undo';
  return `${lines.join('\n')}\n\n${next}\n`;
}
