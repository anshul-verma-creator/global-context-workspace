import fs from 'node:fs';
import path from 'node:path';

const MATCHER = 'Edit|Write|NotebookEdit';
/** Seconds. A hook that takes longer is abandoned by Claude Code and the edit goes ahead. */
const TIMEOUT_S = 15;

export interface InstallResult {
  file: string;
  outcome: 'added' | 'updated' | 'unchanged';
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Our handler, whatever checkout it points to. */
function isOurs(handler: unknown): boolean {
  if (!isRecord(handler) || !Array.isArray(handler['args'])) return false;
  const [script, command, event] = handler['args'] as unknown[];
  return (
    typeof script === 'string' &&
    script.replace(/\\/g, '/').endsWith('/apps/cli/dist/cli.js') &&
    command === 'hook' &&
    event === 'pre-tool-use'
  );
}

function readSettings(file: string): Json {
  if (!fs.existsSync(file)) return {};
  // Windows PowerShell 5.1 writes a byte-order mark, which JSON.parse refuses.
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${file} is not valid JSON, so it was left alone: ${String(err)}`);
  }
  if (!isRecord(parsed)) throw new Error(`${file} does not hold a JSON object, so it was left alone`);
  return parsed;
}

/** In a linked worktree `.git` is a file that points to the main checkout, not a folder. */
function isInLinkedWorktree(cliPath: string): boolean {
  const checkout = path.resolve(path.dirname(cliPath), '..', '..', '..');
  return fs.statSync(path.join(checkout, '.git'), { throwIfNoEntry: false })?.isFile() ?? false;
}

/** The Claude Code settings file that `install-hooks` with these options writes to. */
export function hookSettingsFile(input: {
  options: string[];
  cliPath: string;
  env: NodeJS.ProcessEnv;
  home: string;
  repoRoot: () => string;
}): string {
  const [option, ...rest] = input.options;
  if (rest.length > 0 || (option !== undefined && option !== '--local' && option !== '--user')) {
    throw new Error('install-hooks takes nothing, --local or --user');
  }
  if (option !== '--user') {
    return path.join(input.repoRoot(), '.claude', option === '--local' ? 'settings.local.json' : 'settings.json');
  }
  // Every project would run this copy, and Claude Code lets an edit through when a hook's script is gone.
  if (isInLinkedWorktree(input.cliPath)) {
    throw new Error(`${input.cliPath} is in a git worktree, which may be removed; run --user from the main checkout`);
  }
  return path.join(input.env['CLAUDE_CONFIG_DIR'] ?? path.join(input.home, '.claude'), 'settings.json');
}

/** Adds the before-edit hook to a Claude Code settings file. Throws rather than guess at a file it cannot read. */
export function installHooks(input: { file: string; cliPath: string }): InstallResult {
  const { file } = input;
  const settings = readSettings(file);
  const hooks = settings['hooks'] ?? {};
  const before = isRecord(hooks) ? (hooks['PreToolUse'] ?? []) : undefined;
  if (!isRecord(hooks) || !Array.isArray(before)) {
    throw new Error(`${file} has hooks in a form this command does not know, so it was left alone`);
  }
  const groups = before as unknown[];

  const ours = {
    matcher: MATCHER,
    hooks: [{ type: 'command', command: 'node', args: [input.cliPath, 'hook', 'pre-tool-use'], timeout: TIMEOUT_S }],
  };
  if (groups.some((group) => JSON.stringify(group) === JSON.stringify(ours))) return { file, outcome: 'unchanged' };

  const handlersOf = (group: unknown): unknown[] =>
    isRecord(group) && Array.isArray(group['hooks']) ? (group['hooks'] as unknown[]) : [];
  const installedBefore = groups.some((group) => handlersOf(group).some(isOurs));
  const others = groups.flatMap((group) => {
    const kept = handlersOf(group).filter((handler) => !isOurs(handler));
    if (!isRecord(group) || kept.length === handlersOf(group).length) return [group];
    return kept.length === 0 ? [] : [{ ...group, hooks: kept }];
  });

  const next = { ...settings, hooks: { ...hooks, PreToolUse: [...others, ours] } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return { file, outcome: installedBefore ? 'updated' : 'added' };
}
