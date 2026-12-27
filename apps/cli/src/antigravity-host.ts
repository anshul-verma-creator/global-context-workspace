import fs from 'node:fs';
import path from 'node:path';
import { ancestorsOf, isRunning, resolveContextHome } from '@context-workspace/runtime';

const FORGET_CHATS_MS = 7 * 24 * 3_600_000;
const PRODUCTS = /(^|[\\/])(agy|antigravity|language_server)[^\\/]*$/i;
const SHELLS = /(^|[\\/])-?(cmd|conhost|powershell|pwsh|sh|bash|dash|zsh|fish)(\.exe)?$/i;

/** The program that runs this hook, through a shell or not. */
function hostAbove(): number | undefined {
  const above = ancestorsOf(process.ppid);
  return (above.find(({ name }) => PRODUCTS.test(name)) ?? above.find(({ name }) => !SHELLS.test(name)))?.pid;
}

function forgetOldChats(folder: string, now: number): void {
  for (const name of fs.readdirSync(folder)) {
    const file = path.join(folder, name);
    if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now) < now - FORGET_CHATS_MS) fs.rmSync(file, { force: true });
  }
}

/**
 * The process of the Antigravity that this chat runs in: its app, its IDE and its command line can run at the same
 * time. Finding it takes a second on Windows, so it is kept for the chat, and looked up again with `fresh`.
 */
export function hostOfChat(chat: string, env: NodeJS.ProcessEnv, now: number, fresh: boolean): number | undefined {
  if (!/^[\w-]{1,100}$/.test(chat)) return undefined;
  const folder = path.join(resolveContextHome(env), 'antigravity-chats');
  const file = path.join(folder, chat);
  const known = !fresh && fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0;
  if (known > 0 && isRunning(known)) return known;

  const host = hostAbove();
  if (host === undefined) return undefined;
  fs.mkdirSync(folder, { recursive: true });
  forgetOldChats(folder, now);
  fs.writeFileSync(file, String(host));
  return host;
}
