import { checkEdit } from '../edit-check.js';
import type { ClientProcess } from '../client-sessions.js';
import { pluginOf } from '../plugin-name.js';
import { recordPluginUse } from '../plugin-use.js';
import { sessionSummary } from '../session-summary.js';

/**
 * Claude Code's hook contract, checked against https://code.claude.com/docs/en/hooks and
 * Claude Code 2.1.317: PreToolUse on 2026-12-22, SessionStart on 2026-12-23.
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

/** What to print when a session starts, whatever its `source`. Empty when there is nothing to tell it. */
export async function sessionStart(rawInput: string, env: NodeJS.ProcessEnv, now: number): Promise<string> {
  const additionalContext = await sessionSummary({ ...client(parse(rawInput), env), env, now });
  if (additionalContext === '') return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } });
}
