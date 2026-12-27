import path from 'node:path';
import { CONTEXT_CLI, type CliResult } from './context-cli.js';
import { spawnAgent, type StdioAgent } from './stdio-agent.js';

/** What `install-hooks --antigravity` writes; the unit tests of the installer run that one. */
const COMMAND = `node "${CONTEXT_CLI.replace(/\\/g, '/')}" hook antigravity`;

export type Answer = Record<string, unknown> & { decision?: string; reason?: string };

export interface Antigravity extends StdioAgent {
  /** Runs one hook as Antigravity does, for a chat in this folder. */
  hook(event: string, input?: Record<string, unknown>, chat?: string): Promise<Answer>;
  edit(file: string, chat?: string): Promise<Answer>;
  /** The server closes as when the user switches it off, and a new one starts. The program goes on. */
  restartServer(): Promise<void>;
}

let nextId = 1;

export async function spawnAntigravity(opts: { cwd: string; home: string; user: string }): Promise<Antigravity> {
  const agent = await spawnAgent({ ...opts, clientName: 'antigravity-client' });
  const run = (stdin: string): Promise<CliResult> =>
    new Promise((resolve) => {
      const id = nextId++;
      const answered = (message: CliResult & { id: number }): void => {
        if (message.id !== id) return;
        agent.child.off('message', answered);
        resolve(message);
      };
      agent.child.on('message', answered);
      agent.child.send({ id, command: COMMAND, cwd: opts.cwd, stdin });
    });
  const hook: Antigravity['hook'] = async (hookEventName, input = {}, chat = 'chat-1') => {
    const common = { conversationId: chat, rootConversationId: chat, workspacePaths: [opts.cwd], cwd: opts.cwd, hookEventName };
    const { code, stdout, stderr } = await run(JSON.stringify({ ...common, ...input }));
    if (code !== 0 || stderr !== '') throw new Error(`the hook failed: ${stderr}`);
    return JSON.parse(stdout) as Answer;
  };
  return {
    ...agent,
    hook,
    restartServer: () =>
      new Promise((resolve) => {
        agent.child.once('message', () => {
          resolve();
        });
        agent.child.send({ restart: true });
      }),
    edit: (file, chat) => hook('PreToolUse', { toolCall: { id: 'call', name: 'write_file', args: { Path: path.join(opts.cwd, file), Content: 'x' } } }, chat),
  };
}
