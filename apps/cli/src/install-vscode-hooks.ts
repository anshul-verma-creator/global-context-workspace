import fs from 'node:fs';
import path from 'node:path';
import { COMMAND_TOOLS, EDIT_TOOLS } from './hooks/copilot.js';
import { forShell } from './install-hooks.js';
import type { InstallResult } from './install-hooks.js';

const HOOKS = [
  { event: 'preToolUse', command: 'copilot-pre-tool-use', matcher: [...EDIT_TOOLS, ...COMMAND_TOOLS].join('|') },
  { event: 'sessionStart', command: 'copilot-session-start' },
  { event: 'userPromptSubmitted', command: 'copilot-turn-started' },
  { event: 'agentStop', command: 'copilot-turn-ended' },
];
/** Seconds. After that VS Code goes ahead without the hook. */
const TIMEOUT_S = 15;

/** Hooks for every project, in a file of their own: VS Code reads each file in this folder. */
export function vscodeHooksFile(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env['COPILOT_HOME'] ?? path.join(home, '.copilot'), 'hooks', 'context-workspace.json');
}

/**
 * VS Code refuses every edit when this hook fails, also when Node or this checkout is gone. The shell reports success
 * whatever happens, so a failure lets the edit through instead.
 */
function commands(cliPath: string, node: string, command: string): { powershell: string; bash: string } {
  return {
    powershell: `${node === 'node' ? node : `& '${node.replace(/'/g, "''")}'`} '${cliPath.replace(/'/g, "''")}' hook ${command}; exit 0`,
    bash: `${forShell(node)} ${forShell(cliPath)} hook ${command}; exit 0`,
  };
}

export function installVscodeHooks(input: { file: string; cliPath: string; node?: string }): InstallResult {
  const { file, cliPath, node = 'node' } = input;
  const hooks = Object.fromEntries(
    HOOKS.map(({ event, command, matcher }) => [
      event,
      [{ type: 'command', ...(matcher !== undefined ? { matcher } : {}), ...commands(cliPath, node, command), timeoutSec: TIMEOUT_S }],
    ]),
  );
  const next = `${JSON.stringify({ version: 1, hooks }, null, 2)}\n`;
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  if (before === next) return { file, outcome: 'unchanged' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return { file, outcome: before === undefined ? 'added' : 'updated' };
}
