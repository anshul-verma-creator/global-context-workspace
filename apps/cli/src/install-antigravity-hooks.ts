import fs from 'node:fs';
import path from 'node:path';
import { COMMAND_TOOL, EDIT_TOOLS } from './hooks/antigravity.js';
import { forShell, readSettings } from './install-hooks.js';
import type { InstallResult } from './install-hooks.js';
import { isRecord } from './hooks/input.js';

const NAME = 'context-workspace';
/** Seconds. After that Antigravity goes ahead without the hook. */
const TIMEOUT_S = 15;

/** For every project, in the app, the IDE and the command line of Antigravity. */
export function antigravityHooksFile(home: string): string {
  return path.join(home, '.gemini', 'config', 'hooks.json');
}

/** Antigravity runs it with cmd.exe on Windows and with sh elsewhere. */
export function hookCommand(cliPath: string, node = 'node', platform: NodeJS.Platform = process.platform): string {
  // cmd.exe takes the first quote away from a line that starts with one.
  if (platform === 'win32') return `${node === 'node' ? node : `call "${node}"`} "${cliPath}" hook antigravity`;
  return `${forShell(node)} ${forShell(cliPath)} hook antigravity`;
}

/** Adds our entry to the file, or brings it up to date. The entries of others stay, and so does ours when it is switched off. */
export function installAntigravityHooks(input: { file: string; cliPath: string; node?: string }): InstallResult {
  const { file, cliPath, node } = input;
  const settings = readSettings(file);
  const handler = { type: 'command', command: hookCommand(cliPath, node), timeout: TIMEOUT_S };
  const before = settings[NAME];
  const next = {
    ...(isRecord(before) && before['enabled'] !== undefined ? { enabled: before['enabled'] } : {}),
    PreInvocation: [handler],
    PreToolUse: [{ matcher: `^(${[...EDIT_TOOLS, COMMAND_TOOL].join('|')})$`, hooks: [handler] }],
    PostToolUse: [{ matcher: `^${COMMAND_TOOL}$`, hooks: [handler] }],
    Stop: [handler],
  };
  if (JSON.stringify(before) === JSON.stringify(next)) return { file, outcome: 'unchanged' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ ...settings, [NAME]: next }, null, 2)}\n`);
  return { file, outcome: before === undefined ? 'added' : 'updated' };
}

/** False when there were none. */
export function removeAntigravityHooks(file: string): boolean {
  const { [NAME]: ours, ...others } = readSettings(file);
  if (ours === undefined) return false;
  if (Object.keys(others).length === 0) fs.rmSync(file);
  else fs.writeFileSync(file, `${JSON.stringify(others, null, 2)}\n`);
  return true;
}
