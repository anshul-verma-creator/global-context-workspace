import path from 'node:path';
import type { ClientProcess } from '../client-sessions.js';
import { checkCommand } from '../command-check.js';
import { checkEdits } from '../edit-check.js';
import { newsSince } from '../news.js';
import { sessionSummary } from '../session-summary.js';
import { recordShellChanges } from '../shell-changes.js';
import { recordTurn } from '../turn.js';
import { HOW_IT_WORKS, editedFiles, isConnected } from './copilot.js';
import { isRecord, parse, text } from './input.js';

/**
 * What our plugin in OpenCode asks (apps/cli/opencode/plugin.js). The plugin interface was checked against
 * https://opencode.ai/v1/docs/plugins/ and @opencode-ai/plugin 1.18.30 on 2026-12-26.
 */
interface Answer {
  /** False when this OpenCode has no session yet: it starts our server only after the first message. */
  connected?: boolean;
  /** For the model, with every request of this turn. */
  context?: string;
  /** Refuse the tool call, for this reason. */
  deny?: string;
  /** For the model, below the result of the tool call. */
  note?: string;
}

interface Caller {
  projectDir: string;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}

const EDIT_TOOLS = ['apply_patch', 'edit', 'multiedit', 'patch', 'write'];
const COMMAND_TOOL = 'bash';

/** A plugin cannot ask the developer, so the agent has to. */
function beforeCommand(command: string, who: Caller): Answer {
  const refused = checkCommand({ command, cwd: who.projectDir, ...who });
  if (refused === undefined) return {};
  if (refused.kind === 'deny') return { deny: refused.reason };
  return { deny: `CONFIRM: ${refused.reason} Ask the developer, who can run the command in a terminal of their own.` };
}

function beforeTool(tool: string, args: unknown, who: Caller): Answer {
  if (tool === COMMAND_TOOL) return beforeCommand((isRecord(args) ? text(args['command']) : undefined) ?? '', who);
  if (!EDIT_TOOLS.includes(tool)) return {};
  const refused = checkEdits({ files: editedFiles(args).map((file) => path.resolve(who.projectDir, file)), ...who });
  if (refused === undefined) return {};
  if (refused.kind === 'deny') return { deny: refused.reason };
  return { deny: `CONFIRM: ${refused.reason} Ask the developer. If they agree, call context_lease for this file with confirmed: true, then try again.` };
}

async function messageSent(prompt: string | undefined, who: Caller): Promise<Answer> {
  recordTurn({ turn: 'started', prompt, ...who });
  const summary = await sessionSummary(who);
  const connected = isConnected(who, who.env);
  const context = [...(connected ? [HOW_IT_WORKS] : []), ...(summary !== '' ? [summary] : [])].join('\n\n');
  return { connected, ...(context !== '' ? { context } : {}) };
}

export async function opencode(rawInput: string, env: NodeJS.ProcessEnv, now: number): Promise<string> {
  const input = parse(rawInput);
  const pid = Number(input['pid']);
  const who: Caller = {
    projectDir: text(input['directory']) ?? process.cwd(),
    // All chats of one OpenCode share its process and one MCP server, so they count as one agent.
    me: Number.isInteger(pid) && pid > 0 ? { hostPid: pid } : {},
    env,
    now,
  };
  let answer: Answer = {};
  switch (input['event']) {
    case 'message':
      answer = await messageSent(text(input['prompt']), who);
      break;
    case 'before':
      answer = beforeTool(text(input['tool']) ?? '', input['args'], who);
      break;
    case 'after': {
      const lines = typeof input['since'] === 'number' ? newsSince(who, input['since']) : [];
      const { durationMs } = input;
      const command = text(input['command']);
      const taken =
        command !== undefined && typeof durationMs === 'number'
          ? recordShellChanges({ cwd: who.projectDir, command, durationMs, ...who })
          : '';
      const note = [...(taken !== '' ? [taken] : []), ...lines].join('\n');
      if (note !== '') answer = { note };
      break;
    }
    case 'idle':
      recordTurn({ turn: 'ended', ...who });
      break;
    default:
  }
  return JSON.stringify(answer);
}
