import { checkEdit } from '../edit-check.js';

/**
 * Claude Code's PreToolUse contract, checked against https://code.claude.com/docs/en/hooks and
 * Claude Code 2.1.317 on 2026-12-22.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** What to print for one edit. Empty means no opinion: `allow` would skip the user's own permission prompt. */
export function preToolUse(rawInput: string, env: NodeJS.ProcessEnv, now: number): string {
  const input: unknown = JSON.parse(rawInput);
  if (!isRecord(input) || !isRecord(input['tool_input'])) throw new Error('the hook input has no tool_input');

  const file = text(input['tool_input']['file_path']) ?? text(input['tool_input']['notebook_path']);
  if (file === undefined) throw new Error('the hook input names no file');

  const nativeSessionId = text(input['session_id']);
  const hostPid = Number(env['CLAUDE_PID']);
  const verdict = checkEdit({
    file,
    projectDir: text(env['CLAUDE_PROJECT_DIR']) ?? text(input['cwd']) ?? process.cwd(),
    me: {
      ...(nativeSessionId !== undefined ? { nativeSessionId } : {}),
      ...(Number.isInteger(hostPid) && hostPid > 0 ? { hostPid } : {}),
    },
    env,
    now,
  });
  if (verdict.kind === 'pass') return '';

  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: verdict.kind,
      permissionDecisionReason: verdict.reason,
    },
  });
}
