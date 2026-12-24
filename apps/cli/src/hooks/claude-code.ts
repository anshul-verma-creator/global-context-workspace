import { checkEdit } from '../edit-check.js';
import type { ClientProcess } from '../client-sessions.js';
import { pluginOf } from '../plugin-name.js';
import { recordPluginUse } from '../plugin-use.js';
import { sessionSummary } from '../session-summary.js';
import { recordShellChanges } from '../shell-changes.js';
import { recordTurn } from '../turn.js';

/**
 * Claude Code's hook contract, checked against https://code.claude.com/docs/en/hooks and
 * Claude Code 2.1.317: PreToolUse on 2026-12-22, SessionStart on 2026-12-23,
 * PostToolUse, UserPromptSubmit and Stop on 2026-12-24.
 */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function parse(rawInput: string): Json {
  const input: unknown = JSON.parse(rawInput);
  if (!isRecord(input)) throw new Error('the hook input is not a JSON object');
  return input;
}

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

/** What to print for one edit. Empty means no opinion: `allow` would skip the user's own permission prompt. */
export function preToolUse(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  if (!isRecord(input['tool_input'])) throw new Error('the hook input has no tool_input');
  const file = text(input['tool_input']['file_path']) ?? text(input['tool_input']['notebook_path']);
  if (file === undefined) throw new Error('the hook input names no file');

  const verdict = checkEdit({ file, ...client(input, env), env, now });
  if (verdict.kind === 'pass') return '';

  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: verdict.kind,
      permissionDecisionReason: verdict.reason,
    },
  });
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

/** Notes when a turn starts and ends: only the time, not what was asked. Runs in the background and prints nothing. */
export function turn(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input = parse(rawInput);
  const event = input['hook_event_name'];
  if (event === 'UserPromptSubmit' || event === 'Stop') {
    recordTurn({ turn: event === 'Stop' ? 'ended' : 'started', ...client(input, env), env, now });
  }
  return '';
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
