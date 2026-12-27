import fs from 'node:fs';
import path from 'node:path';

/** What is installed. Without a matcher a hook runs for every way a session can start. */
const HOOKS = [
  { event: 'PreToolUse', command: 'pre-tool-use', matcher: 'Edit|Write|NotebookEdit' },
  // In the background: a tool call never waits for it.
  { event: 'PreToolUse', command: 'tool-use', matcher: '^(Skill|Agent|mcp__.+)$', async: true },
  { event: 'PostToolUse', command: 'shell-changes', matcher: 'Bash|PowerShell', async: true },
  // A command that failed may have changed files before it did.
  { event: 'PostToolUseFailure', command: 'shell-changes', matcher: 'Bash|PowerShell', async: true },
  { event: 'SessionStart', command: 'session-start' },
  { event: 'UserPromptSubmit', command: 'turn', async: true },
  // Not in the background: its answer can make Claude go on.
  { event: 'Stop', command: 'turn' },
];
/** Seconds. A hook that takes longer is abandoned by Claude Code and the edit or the session goes ahead. */
const TIMEOUT_S = 15;

export interface InstallResult {
  file: string;
  outcome: 'added' | 'updated' | 'unchanged';
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Our handler for this hook command, whatever checkout it points to. */
function isOurs(handler: unknown, hookCommand: string): boolean {
  if (!isRecord(handler) || !Array.isArray(handler['args'])) return false;
  const [script, command, event] = handler['args'] as unknown[];
  return (
    typeof script === 'string' &&
    script.replace(/\\/g, '/').endsWith('/apps/cli/dist/cli.js') &&
    command === 'hook' &&
    event === hookCommand
  );
}

export function readSettings(file: string): Json {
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

/** For hooks that cover every project: they would all run this copy, and nobody notices when it is gone. */
export function requireMainCheckout(cliPath: string, option: string): void {
  if (isInLinkedWorktree(cliPath)) {
    throw new Error(`${cliPath} is in a git worktree, which may be removed; run ${option} from the main checkout`);
  }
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
    throw new Error('install-hooks takes nothing, --local, --user, --vscode, --opencode or --antigravity');
  }
  if (option !== '--user') {
    return path.join(input.repoRoot(), '.claude', option === '--local' ? 'settings.local.json' : 'settings.json');
  }
  requireMainCheckout(input.cliPath, '--user');
  return path.join(input.env['CLAUDE_CONFIG_DIR'] ?? path.join(input.home, '.claude'), 'settings.json');
}

function handlersOf(group: unknown): unknown[] {
  return isRecord(group) && Array.isArray(group['hooks']) ? (group['hooks'] as unknown[]) : [];
}

/** The groups of one event with our entry in them, or undefined when it is already there. */
function withOurs(groups: unknown[], ours: Json, hookCommand: string): unknown[] | undefined {
  if (groups.some((group) => JSON.stringify(group) === JSON.stringify(ours))) return undefined;
  const others = groups.flatMap((group) => {
    const kept = handlersOf(group).filter((handler) => !isOurs(handler, hookCommand));
    if (!isRecord(group) || kept.length === handlersOf(group).length) return [group];
    return kept.length === 0 ? [] : [{ ...group, hooks: kept }];
  });
  return [...others, ours];
}

/**
 * Adds our hooks to a Claude Code settings file, or brings an earlier install up to date. Throws
 * rather than guess at a file it cannot read.
 */
export function installHooks(input: { file: string; cliPath: string }): InstallResult {
  const { file, cliPath } = input;
  const settings = readSettings(file);
  const hooks = settings['hooks'] ?? {};
  const unknownShape = `${file} has hooks in a form this command does not know, so it was left alone`;
  if (!isRecord(hooks)) throw new Error(unknownShape);

  const changed: Json = {};
  let installedBefore = false;
  for (const { event, command, matcher, ...run } of HOOKS) {
    const groups = changed[event] ?? hooks[event] ?? [];
    if (!Array.isArray(groups)) throw new Error(unknownShape);
    installedBefore ||= groups.some((group) => handlersOf(group).some((handler) => isOurs(handler, command)));
    const ours = {
      ...(matcher !== undefined ? { matcher } : {}),
      hooks: [{ type: 'command', command: 'node', args: [cliPath, 'hook', command], timeout: TIMEOUT_S, ...run }],
    };
    const next = withOurs(groups, ours, command);
    if (next !== undefined) changed[event] = next;
  }
  if (Object.keys(changed).length === 0) return { file, outcome: 'unchanged' };

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ ...settings, hooks: { ...hooks, ...changed } }, null, 2)}\n`);
  return { file, outcome: installedBefore ? 'updated' : 'added' };
}
