import path from 'node:path';
import { openExistingRepoStore, resolveRepoIdentity } from '@context-workspace/runtime';
import { mySessions } from '../client-sessions.js';
import type { ClientProcess } from '../client-sessions.js';
import { checkCommand } from '../command-check.js';
import { checkEdits } from '../edit-check.js';
import type { Refusal } from '../edit-check.js';
import { sessionSummary } from '../session-summary.js';
import { recordTurn } from '../turn.js';
import { isRecord, parse, text } from './input.js';
import type { Json } from './input.js';

/**
 * The hook contract of the Copilot agent in VS Code, checked against
 * https://docs.github.com/en/copilot/reference/hooks-reference and the agent of VS Code 1.151.1 on 2026-12-24.
 */

/** The tools that change files. */
export const EDIT_TOOLS = ['apply_patch', 'create', 'edit', 'str_replace_editor'];
/** Those that run a command in a terminal. */
export const COMMAND_TOOLS = ['bash', 'powershell'];

/** VS Code does not pass on the instructions of an MCP server, and lists its tools by name only. */
export const HOW_IT_WORKS =
  'Other AI agents may be working on this project too. A file you edit is reserved for you automatically, and an edit of a ' +
  'file another agent holds is refused. Never make a second version of something another agent is building: use its code, ' +
  'or work on your other parts until it is there. When you need finished files from its copy of the project, copy them with a command, ' +
  'do not write them again. For the rest there are the context-workspace tools (use tool search if you do not see them): ' +
  'record a decision others should follow, such as a name they need, with context_report_decision, and what you did and what is left with ' +
  'context_handoff when you finish a larger task.';

function client(input: Json, env: NodeJS.ProcessEnv): { projectDir: string; me: ClientProcess } {
  const nativeSessionId = text(input['sessionId']);
  return {
    projectDir: text(env['COPILOT_PROJECT_DIR']) ?? text(input['cwd']) ?? process.cwd(),
    // Every chat of a VS Code window runs in the same process, so only the id tells them apart.
    me: nativeSessionId !== undefined ? { nativeSessionId } : {},
  };
}

/** The files a tool call is about to change, as it names them. */
export function editedFiles(toolArgs: unknown): string[] {
  const patch = typeof toolArgs === 'string' ? toolArgs : isRecord(toolArgs) ? text(toolArgs['input']) ?? text(toolArgs['patch']) ?? text(toolArgs['patchText']) : undefined;
  if (patch !== undefined) {
    return [...patch.matchAll(/^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+?)\s*$/gm)].flatMap((match) => match[1] ?? []);
  }
  if (!isRecord(toolArgs) || toolArgs['command'] === 'view') return [];
  const file = text(toolArgs['path']) ?? text(toolArgs['file_path']) ?? text(toolArgs['filePath']);
  return file === undefined ? [] : [file];
}

function refusalOf(input: Json, env: NodeJS.ProcessEnv, now: number): Refusal | undefined {
  const tool = text(input['toolName']) ?? '';
  const args = input['toolArgs'];
  const who = client(input, env);
  const cwd = text(input['cwd']) ?? who.projectDir;
  if (COMMAND_TOOLS.includes(tool)) {
    const command = isRecord(args) ? text(args['command']) : undefined;
    return command === undefined ? undefined : checkCommand({ command, cwd, me: who.me, env, now });
  }
  if (!EDIT_TOOLS.includes(tool)) return undefined;
  return checkEdits({ files: editedFiles(args).map((file) => path.resolve(cwd, file)), ...who, env, now });
}

/** What to print before an edit or a terminal command. Empty means no opinion, so VS Code asks for permission as usual. */
export function preToolUse(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const refused = refusalOf(parse(rawInput), env, now);
  return refused === undefined ? '' : JSON.stringify({ permissionDecision: refused.kind, permissionDecisionReason: refused.reason });
}

export function isConnected({ projectDir, me }: { projectDir: string; me: ClientProcess }, env: NodeJS.ProcessEnv): boolean {
  const store = openExistingRepoStore(resolveRepoIdentity(projectDir, env), env);
  if (store === undefined) return false;
  try {
    return mySessions(store, me).length > 0;
  } finally {
    store.runtime.db.close();
  }
}

/** What a chat is told with its first message. */
export async function sessionStart(rawInput: string, env: NodeJS.ProcessEnv, now: number): Promise<string> {
  const who = client(parse(rawInput), env);
  const summary = await sessionSummary({ ...who, env, now });
  const additionalContext = [...(isConnected(who, env) ? [HOW_IT_WORKS] : []), ...(summary !== '' ? [summary] : [])].join('\n\n');
  return additionalContext === '' ? '' : JSON.stringify({ additionalContext });
}

export function turnStarted(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  recordTurn({ turn: 'started', prompt: text(input['prompt']), ...client(input, env), env, now });
  return '';
}

export function turnEnded(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  const toDo = recordTurn({ turn: 'ended', canGoOn: input['stop_hook_active'] !== true, ...client(input, env), env, now });
  return toDo === '' ? '' : JSON.stringify({ decision: 'block', reason: toDo });
}
