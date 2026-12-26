import path from 'node:path';
import { objectNews, openExistingRepoStore, resolveRepoIdentity, stopNews, taskNews } from '@context-workspace/runtime';
import { mySessions } from '../client-sessions.js';
import type { ClientProcess } from '../client-sessions.js';
import { checkEdit } from '../edit-check.js';
import { sessionSummary } from '../session-summary.js';
import { recordShellChanges } from '../shell-changes.js';
import { recordTurn } from '../turn.js';
import { HOW_IT_WORKS, editedFiles, isConnected, worst } from './copilot.js';
import { parse, text } from './input.js';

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
const MOST_NEWS = 6;

function beforeTool(tool: string, args: unknown, who: Caller): Answer {
  if (!EDIT_TOOLS.includes(tool)) return {};
  const files = editedFiles(args).map((file) => path.resolve(who.projectDir, file));
  const check = (hold: boolean): ReturnType<typeof worst> => worst(files.map((file) => checkEdit({ file, ...who, hold })));
  const refused = check(false) ?? check(true);
  if (refused === undefined) return {};
  // A plugin cannot ask the developer, so the agent has to.
  if (refused.kind === 'deny') return { deny: refused.reason };
  return { deny: `CONFIRM: ${refused.reason} Ask the developer. If they agree, call context_lease for this file with confirmed: true, then try again.` };
}

function news({ projectDir, me, env, now }: Caller, since: number): string[] {
  const repo = resolveRepoIdentity(projectDir, env);
  const store = openExistingRepoStore(repo, env);
  if (store === undefined) return [];
  try {
    const { runtime } = store;
    const at = { repositoryId: repo.repositoryId, mine: mySessions(store, me).map((session) => session.id) };
    const tasks = taskNews(runtime, { ...at, now }).filter((task) => task.at >= since);
    const others = [...tasks, ...objectNews(runtime, { ...at, since, maxText: 300 })].map((item) => item.text);
    return [...stopNews(runtime, { ...at, folder: repo.rootPath, now, since }), ...others].slice(0, MOST_NEWS);
  } finally {
    store.runtime.db.close();
  }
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
      const lines = typeof input['since'] === 'number' ? news(who, input['since']) : [];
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
