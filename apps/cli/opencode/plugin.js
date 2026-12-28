// Installed by `context install-hooks --opencode`. Delete this file to switch it off.
// @ts-check
import { spawn } from 'node:child_process';

const CLI = '__CLI__';
const NODE = '__NODE__';
const PATIENCE_MS = 10_000;
/** How often the model is told what others did. Each time takes about a third of a second. */
const NEWS_MS = 15_000;
/** OpenCode starts our server only after the first message, so the first question may come too early. */
const TRIES = 4;
const EDITS = ['apply_patch', 'edit', 'multiedit', 'patch', 'write'];
/** Of all terminal commands only these can throw away what others are working on, so the rest does not wait. */
const MAY_LOSE_WORK = /\bgit\b[\s\S]*\b(stash|checkout|restore|reset|clean|switch)\b/i;

/**
 * Asks the `context` command. Without an answer in time OpenCode goes on as if this plugin were not there.
 * @param {Record<string, unknown>} question
 * @returns {Promise<{ connected?: boolean, context?: string, deny?: string, note?: string }>}
 */
function ask(question) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(NODE, [CLI, 'hook', 'opencode'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      resolve({});
    }, PATIENCE_MS);
    child.on('error', () => {
      clearTimeout(timer);
      resolve({});
    });
    child.stdout.on('data', (data) => (out += String(data)));
    child.on('close', () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve({});
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ pid: process.pid, ...question }));
  });
}

/** @param {any} input */
export const ContextWorkspace = async ({ directory }) => {
  /** By chat, what its model is told with every request. */
  const contexts = new Map();
  /** By chat, a message our server did not hear yet. @type {Map<string, { prompt?: string, tries: number }>} */
  const unheard = new Map();
  /** Chats that another chat started for a part of its work. */
  const helpers = new Set();
  /** By tool call, when a terminal command started. */
  const commands = new Map();
  let newsAt = Date.now();

  /** @param {Record<string, unknown>} question */
  const about = (question) => ask({ directory, ...question });

  /** @param {string} chat @param {string | undefined} prompt @param {number} tries */
  const tell = async (chat, prompt, tries) => {
    const { connected, context } = await about({ event: 'message', prompt });
    if (context === undefined) contexts.delete(chat);
    else contexts.set(chat, context);
    if (connected === true || tries >= TRIES) unheard.delete(chat);
    else unheard.set(chat, { prompt, tries: tries + 1 });
  };

  return {
    /** @param {any} input */
    event: async ({ event }) => {
      if (event?.type === 'session.created' && event.properties?.info?.parentID) helpers.add(event.properties.info.id);
      if (event?.type === 'session.idle' && !helpers.has(event.properties?.sessionID)) void about({ event: 'idle' });
    },

    /** @param {any} input @param {any} output */
    'chat.message': async ({ sessionID }, output) => {
      const prompt = (output?.parts ?? [])
        .filter((/** @type {any} */ part) => part.type === 'text' && !part.synthetic)
        .map((/** @type {any} */ part) => part.text)
        .join('\n');
      // A helper gets its request from the model, so it says nothing new about the task.
      await tell(sessionID, helpers.has(sessionID) ? undefined : prompt, 1);
      newsAt = Date.now();
    },

    /** @param {any} input @param {any} output */
    'experimental.chat.system.transform': async ({ sessionID }, output) => {
      // The small model that names a chat needs none of this.
      if (output.system.some((/** @type {string} */ text) => /title generator/i.test(text))) return;
      const missed = unheard.get(sessionID);
      if (missed !== undefined) await tell(sessionID, missed.prompt, missed.tries);
      const context = contexts.get(sessionID);
      if (context !== undefined) output.system.push(context);
    },

    /** @param {any} input @param {any} output */
    'tool.execute.before': async ({ tool, callID }, { args }) => {
      if (tool === 'bash') commands.set(callID, Date.now());
      if (!EDITS.includes(tool) && !(tool === 'bash' && MAY_LOSE_WORK.test(String(args?.command ?? '')))) return;
      const { deny } = await about({ event: 'before', tool, args });
      if (deny !== undefined) throw new Error(deny);
    },

    /** @param {any} input @param {any} output */
    'tool.execute.after': async ({ tool, callID, args }, output) => {
      // Our own tools bring the news themselves.
      if (tool.startsWith('context-workspace') || typeof output?.output !== 'string') return;
      const startedAt = commands.get(callID);
      commands.delete(callID);
      const since = Date.now() - newsAt >= NEWS_MS ? newsAt : undefined;
      if (startedAt === undefined && since === undefined) return;
      if (since !== undefined) newsAt = Date.now();
      const { note } = await about({
        event: 'after',
        since,
        ...(startedAt === undefined ? {} : { command: String(args?.command ?? ''), durationMs: Date.now() - startedAt }),
      });
      if (note !== undefined) output.output += `\n\n[context-workspace: news from other agents]\n${note}`;
    },
  };
};
