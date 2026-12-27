import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InstallResult } from './install-hooks.js';

const PLUGIN = fileURLToPath(new URL('../opencode/plugin.js', import.meta.url));

/** OpenCode loads every file in this folder, for every project. */
export function opencodePluginFile(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env['XDG_CONFIG_HOME'] ?? path.join(home, '.config'), 'opencode', 'plugins', 'context-workspace.js');
}

/** A copy that works alone: were it to load this checkout, OpenCode would report a broken plugin once the checkout is gone. */
export function installOpencodePlugin(input: { file: string; cliPath: string; node?: string }): InstallResult {
  const { file, cliPath, node = 'node' } = input;
  const next = fs.readFileSync(PLUGIN, 'utf8').replace("'__CLI__'", () => JSON.stringify(cliPath)).replace("'__NODE__'", () => JSON.stringify(node));
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  if (before === next) return { file, outcome: 'unchanged' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return { file, outcome: before === undefined ? 'added' : 'updated' };
}
