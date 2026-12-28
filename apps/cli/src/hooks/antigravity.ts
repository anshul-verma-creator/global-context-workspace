import path from 'node:path';
import { isProjectFolder, openAgentSession, openExistingRepoStore, openRepoStore, resolveRepoIdentity } from '@context-workspace/runtime';
import type { ContextRuntime } from '@context-workspace/runtime';
import { hostOfChat } from '../antigravity-host.js';
import { mySessions } from '../client-sessions.js';
import type { ClientProcess } from '../client-sessions.js';
import { checkCommand } from '../command-check.js';
import { checkEdits, gitCheckoutOf } from '../edit-check.js';
import type { Refusal } from '../edit-check.js';
import { newsSince } from '../news.js';
import { sessionSummary } from '../session-summary.js';
import { recordShellChanges } from '../shell-changes.js';
import { recordTurn } from '../turn.js';
import { HOW_IT_WORKS } from './copilot.js';
import { isRecord, parse, text } from './input.js';
import type { Json } from './input.js';

/**
 * Antigravity's hook contract, checked against https://antigravity.google/docs/hooks and agy 1.6.4 on 2026-12-27.
 * Its hooks work whether or not the model uses our tools, also for files it creates.
 */
export const EDIT_TOOLS = ['write_file', 'edit_file'];
export const COMMAND_TOOL = 'run_command';

/** As it introduces itself to our server. */
const CLIENT_NAME = 'antigravity-client';

/** Leaves the decision to Antigravity and the user. Older versions refuse the call when there is no decision. */
const NO_OPINION = '{"decision":"allow"}';
const NOTHING = '{}';

interface Caller {
  projectDir: string;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}

type Sessions = ContextRuntime['rawSessions'];

/** Without a sign for longer than this, a turn that did not report its end was interrupted. */
const TURN_SILENCE_MS = 30 * 60_000;

interface ToolCall {
  id: string;
  name: string;
  args: Json;
}

function toolCallOf(input: Json): ToolCall {
  const call = isRecord(input['toolCall']) ? input['toolCall'] : {};
  return { id: text(call['id']) ?? '', name: text(call['name']) ?? '', args: isRecord(call['args']) ? call['args'] : {} };
}

/**
 * The session of this Antigravity here. Our server opens it only when the model calls one of our tools, so the hook
 * does it. It lasts as long as the program runs.
 */
function openSession(projectDir: string, hostPid: number, env: NodeJS.ProcessEnv, note?: (sessions: Sessions, id: string) => void): ClientProcess {
  if (!isProjectFolder(projectDir, env)) return {};
  const store = openRepoStore({ cwd: projectDir, env });
  try {
    const { session } = openAgentSession(store, { clientName: CLIENT_NAME, env, hostPid });
    store.runtime.rawSessions.setFolder(session.id, store.repo.rootPath);
    note?.(store.runtime.rawSessions, session.id);
    return session.hostPid === undefined ? {} : { hostPid: session.hostPid };
  } finally {
    store.runtime.db.close();
  }
}

/** One chat can change files in several projects: where this one is, with the session of this Antigravity there. */
function callerFor(file: string, folders: string[], hostPid: number, who: Caller): Caller {
  const isInside = (folder: string): boolean => {
    const inside = path.relative(folder, file);
    return inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside);
  };
  const projectDir = gitCheckoutOf(file) ?? folders.find(isInside) ?? who.projectDir;
  return path.relative(projectDir, who.projectDir) === '' ? who : { ...who, projectDir, me: openSession(projectDir, hostPid, who.env) };
}

/** With the sessions of this client. Undefined when it has none here. */
function withSession<T>({ projectDir, me, env }: Caller, use: (sessions: Sessions, id: string) => T): T | undefined {
  const store = openExistingRepoStore(resolveRepoIdentity(projectDir, env), env);
  if (store === undefined) return undefined;
  try {
    const [session] = mySessions(store, me);
    return session === undefined ? undefined : use(store.runtime.rawSessions, session.id);
  } finally {
    store.runtime.db.close();
  }
}

/** The news since this chat last heard any. The first time it has heard none, and gets the whole picture instead. */
function newsFor(chat: string, who: Caller): string[] | undefined {
  const since = withSession(who, (sessions, id) => {
    const before = sessions.markedAt(id, `news:${chat}`);
    sessions.mark(id, `news:${chat}`, who.now);
    return before;
  });
  return since === undefined ? undefined : newsSince(who, since);
}

/** The user has sent a message: the first of the calls to the model that follow. */
async function turnStarted(input: Json, chat: string, who: Caller): Promise<string> {
  recordTurn({ turn: 'started', prompt: text(input['lastUserInput']), ...who });
  const news = newsFor(chat, who);
  const message = news !== undefined ? news.join('\n') : [HOW_IT_WORKS, await sessionSummary(who)].filter((part) => part !== '').join('\n\n');
  return message === '' ? NOTHING : JSON.stringify({ injectSteps: [{ systemMessage: `[context-workspace]\n${message}` }] });
}

function answerTo(refused: Refusal | undefined): string {
  return refused === undefined ? NO_OPINION : JSON.stringify({ decision: refused.kind === 'deny' ? 'deny' : 'force_ask', reason: refused.reason });
}

function beforeTool({ id, name, args }: ToolCall, folders: string[], hostPid: number, who: Caller): string {
  if (name === COMMAND_TOOL) {
    const cwd = path.resolve(who.projectDir, text(args['Cwd']) ?? '.');
    const refused = checkCommand({ command: text(args['CommandLine']) ?? '', cwd, me: { hostPid }, env: who.env, now: who.now });
    if (refused !== undefined) return answerTo(refused);
    withSession(who, (sessions, session) => {
      sessions.mark(session, `command:${id}`, who.now);
    });
    return NO_OPINION;
  }
  const file = text(args['Path']);
  if (!EDIT_TOOLS.includes(name) || file === undefined) return NO_OPINION;
  const target = path.resolve(who.projectDir, file);
  return answerTo(checkEdits({ files: [target], ...callerFor(target, folders, hostPid, who) }));
}

function afterCommand(input: Json, chat: string, folders: string[], hostPid: number, who: Caller): string {
  const { id, args } = toolCallOf(input);
  const startedAt = withSession(who, (sessions, session) => sessions.unmark(session, `command:${id}`));
  if (startedAt === undefined) return NOTHING;
  const cwd = path.resolve(who.projectDir, text(args['Cwd']) ?? '.');
  const taken = recordShellChanges({ cwd, command: text(args['CommandLine']) ?? '', durationMs: who.now - startedAt, ...callerFor(path.join(cwd, 'any file'), folders, hostPid, who) });
  const note = [...(taken !== '' ? [taken] : []), ...(newsFor(chat, who) ?? [])].join('\n');
  if (note === '') return NOTHING;
  return JSON.stringify({ overwriteResult: `${text(input['result']) ?? ''}\n\n[context-workspace: news from other agents]\n${note}` });
}

function turnEnded(input: Json, chat: string, who: Caller): string {
  // It goes on by itself when a command in the background has ended.
  if (input['fullyIdle'] === false) return NOTHING;
  const isBusyElsewhere = withSession(who, (sessions, id) => {
    sessions.unmark(id, `turn:${chat}`);
    return sessions.isMarkedSince(id, 'turn:', who.now - TURN_SILENCE_MS);
  });
  // All chats are one agent here, and another one is still at work.
  if (isBusyElsewhere === true) return NOTHING;
  const wasCutShort = text(input['error']) !== undefined || /cancel|error|interrupt|abort/i.test(text(input['terminationReason']) ?? '');
  const toDo = recordTurn({ turn: 'ended', canGoOn: !wasCutShort && input['continuationActive'] !== true, ...who });
  return toDo === '' ? NOTHING : JSON.stringify({ decision: 'continue', reason: toDo });
}

export async function antigravity(rawInput: string, env: NodeJS.ProcessEnv, now: number): Promise<string> {
  const input = parse(rawInput);
  const event = text(input['hookEventName']);
  const nothing = event === 'PreToolUse' ? NO_OPINION : NOTHING;
  const folders = Array.isArray(input['workspacePaths']) ? input['workspacePaths'].flatMap((folder) => text(folder) ?? []) : [];
  const projectDir = text(input['cwd']) ?? folders[0];
  // A chat without a project.
  if (folders.length === 0 || projectDir === undefined) return nothing;

  const chat = text(input['conversationId']) ?? '';
  // An agent that another one started for a part of its work gets its request from the model.
  const root = text(input['rootConversationId']) ?? chat;
  const isHelper = root !== chat;
  const isNewTurn = event === 'PreInvocation' && input['invocationNum'] === 0;
  // A chat goes on in another program after a restart, and the old number may belong to anything then.
  const hostPid = hostOfChat(chat, env, now, isNewTurn);
  // Without it, what this Antigravity holds would look like another agent's.
  if (hostPid === undefined) return nothing;
  const me = openSession(projectDir, hostPid, env, (sessions, id) => {
    if (event !== 'Stop') sessions.mark(id, `turn:${root}`, now);
  });
  const who: Caller = { projectDir, me, env, now };
  switch (event) {
    case 'PreInvocation':
      return isHelper || !isNewTurn ? nothing : await turnStarted(input, chat, who);
    case 'PreToolUse':
      return beforeTool(toolCallOf(input), folders, hostPid, who);
    case 'PostToolUse':
      return afterCommand(input, chat, folders, hostPid, who);
    case 'Stop':
      return isHelper ? nothing : turnEnded(input, chat, who);
    default:
      return nothing;
  }
}
