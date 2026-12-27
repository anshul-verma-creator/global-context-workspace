import fs from 'node:fs';
import path from 'node:path';
import { antigravityHooksFile, installAntigravityHooks, removeAntigravityHooks } from '../install-antigravity-hooks.js';
import { installHooks, removeHooks } from '../install-hooks.js';
import { installOpencodePlugin, opencodePluginFile } from '../install-opencode-plugin.js';
import { installVscodeHooks, vscodeHooksFile } from '../install-vscode-hooks.js';
import type { Json } from '../hooks/input.js';
import { changeEntry, changeTable, withCopy } from './settings-files.js';

const NAME = 'context-workspace';

export interface Place {
  home: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

export interface Program {
  /** What starts Node, and our two scripts. */
  node: string;
  cliPath: string;
  serverPath: string;
}

export interface Editor {
  name: string;
  /** Its settings exist when it was started once. */
  isHere: boolean;
  /** Where the server is entered, and what to put there by hand when that file cannot be changed. */
  file: string;
  example: string;
  /** Whether every edit is checked by itself. Without that the agent has to use the tools. */
  hasHooks: boolean;
  /** Both tell whether anything changed. */
  connect: () => boolean;
  disconnect: () => boolean;
}

/** VS Code keeps the settings of a user somewhere else on each system. */
function vscodeFolder({ home, env, platform }: Place): string {
  if (platform === 'win32') return path.join(env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming'), 'Code', 'User');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Code', 'User');
  return path.join(env['XDG_CONFIG_HOME'] ?? path.join(home, '.config'), 'Code', 'User');
}

function removeFile(file: string): boolean {
  const isThere = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return isThere;
}

export function editorsOf(place: Place, { node, cliPath, serverPath }: Program): Editor[] {
  const { home, env } = place;
  const exists = (...parts: string[]): boolean => fs.existsSync(path.join(...parts));
  const stdio: Json = { type: 'stdio', command: node, args: [serverPath] };

  /** An editor that lists its servers in one part of a JSON file. What the user added to our entry stays. */
  const inJson = (file: string, part: string, server: Json): Pick<Editor, 'file' | 'example' | 'connect' | 'disconnect'> => ({
    file,
    example: `"${part}": ${JSON.stringify({ [NAME]: server }, null, 2)}`,
    connect: () => changeEntry(file, part, NAME, (before) => ({ ...before, ...server })),
    disconnect: () => fs.existsSync(file) && changeEntry(file, part, NAME, () => undefined),
  });
  /** Both are done, also when the first one changed something. */
  const both = (first: boolean, second: boolean): boolean => first || second;
  const isNew = ({ outcome }: { outcome: string }): boolean => outcome !== 'unchanged';

  const claudeFolder = env['CLAUDE_CONFIG_DIR'] ?? path.join(home, '.claude');
  const claude = inJson(path.join(env['CLAUDE_CONFIG_DIR'] ?? home, '.claude.json'), 'mcpServers', stdio);
  const claudeHooks = path.join(claudeFolder, 'settings.json');

  const vscode = inJson(path.join(vscodeFolder(place), 'mcp.json'), 'servers', stdio);
  const vscodeHooks = vscodeHooksFile(env, home);

  const codexFolder = env['CODEX_HOME'] ?? path.join(home, '.codex');
  const codexFile = path.join(codexFolder, 'config.toml');
  const codexTable = `mcp_servers.${NAME}`;
  const codexContent = `command = ${JSON.stringify(node)}\nargs = [${JSON.stringify(serverPath)}]`;

  const opencodeFolder = path.join(env['XDG_CONFIG_HOME'] ?? path.join(home, '.config'), 'opencode');
  const opencodeFile = path.join(opencodeFolder, exists(opencodeFolder, 'opencode.jsonc') ? 'opencode.jsonc' : 'opencode.json');
  const opencode = inJson(opencodeFile, 'mcp', { type: 'local', command: [node, serverPath], enabled: true });
  const opencodePlugin = opencodePluginFile(env, home);

  const antigravity = inJson(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'mcpServers', { command: node, args: [serverPath] });
  const antigravityHooks = antigravityHooksFile(home);

  return [
    {
      ...claude,
      name: 'Claude Code',
      isHere: fs.existsSync(claudeFolder) || fs.existsSync(claude.file),
      hasHooks: true,
      connect: () => both(claude.connect(), isNew(withCopy(claudeHooks, () => installHooks({ file: claudeHooks, cliPath, node })))),
      disconnect: () => both(claude.disconnect(), removeHooks(claudeHooks)),
    },
    {
      ...vscode,
      name: 'VS Code',
      isHere: fs.existsSync(path.dirname(vscode.file)),
      hasHooks: true,
      connect: () => both(vscode.connect(), isNew(installVscodeHooks({ file: vscodeHooks, cliPath, node }))),
      disconnect: () => both(vscode.disconnect(), removeFile(vscodeHooks)),
    },
    { ...inJson(path.join(home, '.cursor', 'mcp.json'), 'mcpServers', stdio), name: 'Cursor', isHere: exists(home, '.cursor'), hasHooks: false },
    {
      name: 'Codex',
      isHere: fs.existsSync(codexFolder),
      hasHooks: false,
      file: codexFile,
      example: `[${codexTable}]\n${codexContent}`,
      connect: () => changeTable(codexFile, codexTable, codexContent),
      disconnect: () => fs.existsSync(codexFile) && changeTable(codexFile, codexTable, undefined),
    },
    {
      ...opencode,
      name: 'OpenCode',
      isHere: fs.existsSync(opencodeFolder),
      hasHooks: true,
      connect: () => both(opencode.connect(), isNew(installOpencodePlugin({ file: opencodePlugin, cliPath, node }))),
      disconnect: () => both(opencode.disconnect(), removeFile(opencodePlugin)),
    },
    {
      ...antigravity,
      name: 'Antigravity',
      isHere: ['config', 'antigravity', 'antigravity-cli', 'antigravity-ide'].some((folder) => exists(home, '.gemini', folder)),
      hasHooks: true,
      connect: () => both(antigravity.connect(), isNew(withCopy(antigravityHooks, () => installAntigravityHooks({ file: antigravityHooks, cliPath, node })))),
      disconnect: () => both(antigravity.disconnect(), removeAntigravityHooks(antigravityHooks)),
    },
  ];
}
