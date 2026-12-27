import fs from 'node:fs';
import path from 'node:path';
import { antigravityHooksFile, installAntigravityHooks, removeAntigravityHooks } from '../install-antigravity-hooks.js';
import { installHooks, removeHooks } from '../install-hooks.js';
import type { InstallResult } from '../install-hooks.js';
import { installOpencodePlugin, opencodePluginFile } from '../install-opencode-plugin.js';
import { installVscodeHooks, vscodeHooksFile } from '../install-vscode-hooks.js';
import type { Json } from '../hooks/input.js';
import { changeEntry, changeTomlEntry, withCopy } from './settings-files.js';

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

/** One file of an editor that something of ours goes into. */
export interface Part {
  file: string;
  /** Both tell whether anything changed. */
  connect: () => boolean;
  disconnect: () => boolean;
}

export interface Editor {
  name: string;
  /** Its settings exist when it was started once. */
  isHere: boolean;
  /** With what to put there by hand when the file cannot be changed. */
  server: Part & { example: string };
  /** They check every edit. Without them the agent has to use the tools. */
  hooks?: Part;
}

/** VS Code keeps the settings of a user somewhere else on each system. */
function vscodeFolder({ home, env, platform }: Place): string {
  if (platform === 'win32') return path.join(env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming'), 'Code', 'User');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Code', 'User');
  return path.join(env['XDG_CONFIG_HOME'] ?? path.join(home, '.config'), 'Code', 'User');
}

/** For a file that holds nothing but ours. */
function removeFile(file: string): boolean {
  fs.rmSync(file, { force: true });
  return true;
}

export function editorsOf(place: Place, { node, cliPath, serverPath }: Program): Editor[] {
  const { home, env } = place;
  const exists = (...parts: string[]): boolean => fs.existsSync(path.join(...parts));
  const stdio: Json = { type: 'stdio', command: node, args: [serverPath] };

  /** An editor that lists its servers in one part of a JSON file. What the user added to our entry stays. */
  const inJson = (file: string, part: string, server: Json): Editor['server'] => ({
    file,
    example: `"${part}": ${JSON.stringify({ [NAME]: server }, null, 2)}`,
    connect: () => changeEntry(file, part, NAME, (before) => ({ ...before, ...server })),
    disconnect: () => fs.existsSync(file) && changeEntry(file, part, NAME, () => undefined),
  });
  const hooksIn = (file: string, install: (input: { file: string; cliPath: string; node: string }) => InstallResult, remove: (file: string) => boolean): Part => ({
    file,
    connect: () => withCopy(file, () => install({ file, cliPath, node })).outcome !== 'unchanged',
    disconnect: () => fs.existsSync(file) && remove(file),
  });

  const claudeFolder = env['CLAUDE_CONFIG_DIR'] ?? path.join(home, '.claude');
  const claudeFile = path.join(env['CLAUDE_CONFIG_DIR'] ?? home, '.claude.json');
  const vscodeSettings = vscodeFolder(place);
  const codexFolder = env['CODEX_HOME'] ?? path.join(home, '.codex');
  const codexFile = path.join(codexFolder, 'config.toml');
  const codex = { command: node, args: [serverPath] };
  const opencodeFolder = path.join(env['XDG_CONFIG_HOME'] ?? path.join(home, '.config'), 'opencode');
  const opencodeFile = path.join(opencodeFolder, exists(opencodeFolder, 'opencode.jsonc') ? 'opencode.jsonc' : 'opencode.json');

  return [
    {
      name: 'Claude Code',
      isHere: fs.existsSync(claudeFolder) || fs.existsSync(claudeFile),
      server: inJson(claudeFile, 'mcpServers', stdio),
      hooks: hooksIn(path.join(claudeFolder, 'settings.json'), installHooks, removeHooks),
    },
    {
      name: 'VS Code',
      isHere: fs.existsSync(vscodeSettings),
      server: inJson(path.join(vscodeSettings, 'mcp.json'), 'servers', stdio),
      hooks: hooksIn(vscodeHooksFile(env, home), installVscodeHooks, removeFile),
    },
    { name: 'Cursor', isHere: exists(home, '.cursor'), server: inJson(path.join(home, '.cursor', 'mcp.json'), 'mcpServers', stdio) },
    {
      name: 'Codex',
      isHere: fs.existsSync(codexFolder),
      server: {
        file: codexFile,
        example: `[mcp_servers.${NAME}]\ncommand = ${JSON.stringify(node)}\nargs = [${JSON.stringify(serverPath)}]`,
        connect: () => changeTomlEntry(codexFile, 'mcp_servers', NAME, codex),
        disconnect: () => fs.existsSync(codexFile) && changeTomlEntry(codexFile, 'mcp_servers', NAME, undefined),
      },
    },
    {
      name: 'OpenCode',
      isHere: fs.existsSync(opencodeFolder),
      server: inJson(opencodeFile, 'mcp', { type: 'local', command: [node, serverPath], enabled: true }),
      hooks: hooksIn(opencodePluginFile(env, home), installOpencodePlugin, removeFile),
    },
    {
      name: 'Antigravity',
      isHere: ['config', 'antigravity', 'antigravity-cli', 'antigravity-ide'].some((folder) => exists(home, '.gemini', folder)),
      server: inJson(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'mcpServers', { command: node, args: [serverPath] }),
      hooks: hooksIn(antigravityHooksFile(home), installAntigravityHooks, removeAntigravityHooks),
    },
  ];
}
