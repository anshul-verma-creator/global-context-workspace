import { checkCommand } from '../command-check.js';
import { checkEdits } from '../edit-check.js';
import type { Refusal } from '../edit-check.js';
import type { ClientProcess } from '../client-sessions.js';
import { pluginOf } from '../plugin-name.js';
import { recordPluginUse } from '../plugin-use.js';
import { sessionSummary } from '../session-summary.js';
import { recordShellChanges } from '../shell-changes.js';
import { recordTurn } from '../turn.js';
import { isRecord, parse, text } from './input.js';
import type { Json } from './input.js';

/**
 * Claude Code's hook contract, checked against https://code.claude.com/docs/en/hooks and
 * Claude Code 2.1.317: PreToolUse on 2026-12-22, SessionStart on 2026-12-23,
 * PostToolUse, UserPromptSubmit and Stop on 2026-12-24, the answer to Stop on 2026-12-27.
 */

function client(input: Json, env: NodeJS.ProcessEnv): { projectDir: string; me: ClientProcess } {
  const nativeSessionId = text(input['session_id']);
  const hostPid = Number(env['CLAUDE_PID']);
  return {
    projectDir: text(env['CLAUDE_PROJECT_DIR']) ?? text(input['cwd']) ?? process.cwd(),
    me: {
      ...(nativeSessionId !== undefined ? { nativeSessionId } : {}),
      ...(Number.isInteger(hostPid) && hostPid > 0 ? { hostPid } : {}),
    },
  };
}

/** Empty means no opinion: `allow` would skip the user's own permission prompt. */
function answerTo(refused: Refusal | undefined): string {
  if (refused === undefined) return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: refused.kind,
      permissionDecisionReason: refused.reason,
    },
  });
}

/** What to print before a terminal command. */
export function shellCheck(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  const command = isRecord(input['tool_input']) ? text(input['tool_input']['command']) : undefined;
  if (command === undefined) return '';
  const { projectDir, me } = client(input, env);
  return answerTo(checkCommand({ command, cwd: text(input['cwd']) ?? projectDir, me, env, now }));
}

/** What to print for one edit. */
export function preToolUse(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  if (!isRecord(input['tool_input'])) throw new Error('the hook input has no tool_input');
  const file = text(input['tool_input']['file_path']) ?? text(input['tool_input']['notebook_path']);
  if (file === undefined) throw new Error('the hook input names no file');

  return answerTo(checkEdits({ files: [file], ...client(input, env), env, now }));
}

/** Notes which plugin a tool call belongs to. Runs in the background and never has anything to print. */
export function toolUse(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  const server = input['mcp_server'];
  const use = pluginOf(
    text(input['tool_name']) ?? '',
    isRecord(input['tool_input']) ? input['tool_input'] : {},
    isRecord(server) ? text(server['name']) : undefined,
  );
  if (use !== undefined) recordPluginUse({ use, ...client(input, env), env, now });
  return '';
}

/** Notes when a turn starts, with one line of what was asked. Runs in the background and prints nothing. */
function turnStarted(input: Json, env: NodeJS.ProcessEnv, now: number): string {
  const prompt = text(input['prompt']);
  // What a background task or another agent reports arrives as a prompt too, but nobody asked for it.
  const asked = /<(task-notification|agent-message)\b/.test(prompt ?? '') ? undefined : prompt;
  recordTurn({ turn: 'started', prompt: asked, ...client(input, env), env, now });
  return '';
}

/** Notes when a turn ends. Claude goes on when something is left to do. */
function turnEnded(input: Json, env: NodeJS.ProcessEnv, now: number): string {
  const toDo = recordTurn({ turn: 'ended', canGoOn: input['stop_hook_active'] !== true, ...client(input, env), env, now });
  return toDo === '' ? '' : JSON.stringify({ decision: 'block', reason: toDo });
}

export function turn(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  if (input['hook_event_name'] === 'UserPromptSubmit') return turnStarted(input, env, now);
  return input['hook_event_name'] === 'Stop' ? turnEnded(input, env, now) : '';
}

/** Holds the files a terminal command changed. Runs in the background after it; Claude reads the answer on its next turn. */
export function shellChanges(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  const durationMs = input['duration_ms'];
  if (typeof durationMs !== 'number') return '';
  const who = client(input, env);
  const command = (isRecord(input['tool_input']) ? text(input['tool_input']['command']) : undefined) ?? '';
  const additionalContext = recordShellChanges({ cwd: text(input['cwd']) ?? who.projectDir, command, durationMs, ...who, env, now });
  if (additionalContext === '') return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: text(input['hook_event_name']) ?? 'PostToolUse', additionalContext } });
}

/** What to print when a session starts, whatever its `source`. Empty when there is nothing to tell it. */
export async function sessionStart(rawInput: string, env: NodeJS.ProcessEnv, now: number): Promise<string> {
  const additionalContext = await sessionSummary({ ...client(parse(rawInput), env), env, now });
  if (additionalContext === '') return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } });
}
