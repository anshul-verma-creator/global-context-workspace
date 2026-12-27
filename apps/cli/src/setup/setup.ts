import fs from 'node:fs';
import path from 'node:path';
import { requireLastingCopy } from '../install-hooks.js';
import { editorsOf } from './editors.js';
import type { Editor, Place } from './editors.js';

const OLDEST_NODE = 22;

/**
 * What starts Node from an editor. On Windows every program finds it by name. Elsewhere an editor that was not started
 * from a terminal does not, so it gets the path: the one the user's shell uses, which stays the same after an update.
 */
export function nodeFor({ env, platform }: Place, running = process.execPath): string {
  if (platform === 'win32') return 'node';
  const real = fs.realpathSync(running);
  const inPath = (env['PATH'] ?? '')
    .split(':')
    .filter((folder) => path.isAbsolute(folder) && !/multishell|[\\/]_npx[\\/]|node_modules/.test(folder))
    .map((folder) => path.join(folder, 'node'))
    .find((file) => fs.existsSync(file) && fs.realpathSync(file) === real);
  return inPath ?? real;
}

/** The server of this copy: next to the command in the npm package, in its own folder in the repository. */
export function serverPathOf(cliPath: string): string {
  const packaged = path.join(path.dirname(cliPath), 'mcp.js');
  const file = fs.existsSync(packaged) ? packaged : path.resolve(path.dirname(cliPath), '../../mcp/dist/cli.js');
  return file.replace(/\\/g, '/');
}

function report(editor: Editor, act: () => string): string {
  const line = (text: string): string => `  ${editor.name.padEnd(12)} ${text}`;
  if (!editor.isHere) return line('not found');
  try {
    return line(act());
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return `${line(`NOT changed: ${why}`)}\n  Put this into ${editor.file} yourself:\n${editor.example.replace(/^/gm, '    ')}`;
  }
}

/** Connects every editor on this computer, or takes that back. Returns what to tell the user. */
export function setup(input: { options: string[]; cliPath: string; place: Place }): string {
  const { options, cliPath, place } = input;
  const isUndo = options[0] === '--undo';
  if (options.length > (isUndo ? 1 : 0)) throw new Error('setup takes nothing, or --undo');
  if (Number(process.versions.node.split('.')[0]) < OLDEST_NODE) throw new Error(`Node ${String(OLDEST_NODE)} or newer is needed, this is ${process.versions.node}`);
  if (!isUndo) requireLastingCopy(cliPath, 'setup');

  const editors = editorsOf(place, { node: nodeFor(place), cliPath, serverPath: serverPathOf(cliPath) });
  const lines = editors.map((editor) =>
    report(editor, () => {
      if (isUndo) return editor.disconnect() ? 'disconnected' : 'was not connected';
      const done = editor.connect() ? 'connected' : 'was connected already';
      return editor.hasHooks ? done : `${done} (its agent has to reserve files itself)`;
    }),
  );
  if (!editors.some((editor) => editor.isHere)) return `No editor was found on this computer. Start one once, then run this again.\n${lines.join('\n')}\n`;
  const next = isUndo
    ? 'Restart these programs. What your agents noted stays in the folder .context-runtime in your user folder; delete that if you do not need it.'
    : 'Restart these programs, then work as always. See your agents live: context live\nThe settings from before are kept next to each file, with .before-context-workspace at the end. To take all of it back: context setup --undo';
  return `${lines.join('\n')}\n\n${next}\n`;
}
