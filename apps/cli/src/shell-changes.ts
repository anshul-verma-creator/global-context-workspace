import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isProjectFolder, openExistingRepoStore, resolveRepoIdentity } from '@context-workspace/runtime';
import type { ClientProcess } from './client-sessions.js';
import { mySessions } from './client-sessions.js';
import { checkInStore, gitCheckoutOf } from './edit-check.js';

/** A command that rewrites more files than this, such as a formatter, claims only the newest ones. */
const MOST_FILES = 20;
/** Entries looked at in a folder without git. */
const MOST_ENTRIES = 5000;
const NOT_SOURCES = new Set(['__pycache__', 'build', 'dist', 'node_modules', 'out', 'target', 'venv']);
/** Made by a program and of no interest to others, in case the project does not ignore them. */
const BY_PRODUCTS = /(\.(log|pyc|tmp|tsbuildinfo)|(^|\/)(\.DS_Store|Thumbs\.db))$/i;
/** The hook starts a moment after the command has ended. */
const SLACK_MS = 1000;

/** What differs from the last commit, so a checkout or a pull claims nothing, nor does an ignored file. */
function uncommitted(root: string): string[] {
  const out = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain', '-z', '-uall', '--no-renames'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return out.split('\0').flatMap((entry) => (entry.length > 3 ? [entry.slice(3)] : []));
}

function everyFile(root: string): string[] {
  const files: string[] = [];
  const folders = [''];
  let seen = 0;
  for (let folder = folders.shift(); folder !== undefined; folder = folders.shift()) {
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      if (++seen > MOST_ENTRIES) return files;
      const name = folder === '' ? entry.name : `${folder}/${entry.name}`;
      if (entry.isFile()) files.push(name);
      else if (entry.isDirectory() && !entry.name.startsWith('.') && !NOT_SOURCES.has(entry.name)) folders.push(name);
    }
  }
  return files;
}

function changedSince(root: string, files: string[], since: number, now: number): string[] {
  return files
    .filter((file) => !BY_PRODUCTS.test(file))
    .flatMap((file) => {
      const stat = fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
      return stat?.isFile() === true && stat.mtimeMs >= since && stat.mtimeMs <= now ? [{ file, changed: stat.mtimeMs }] : [];
    })
    .sort((a, b) => b.changed - a.changed)
    .slice(0, MOST_FILES)
    .map(({ file }) => file);
}

/**
 * Holds the files a terminal command has just changed, as an edit would have done before changing them. Returns what
 * to tell the agent about files that another agent holds; empty when there are none.
 */
export function recordShellChanges(input: {
  /** Where the client's shell is now. */
  cwd: string;
  projectDir: string;
  /** Only to tell the agent which one is meant: by the time it reads this, it may have run another. */
  command: string;
  durationMs: number;
  me: ClientProcess;
  env: NodeJS.ProcessEnv;
  now: number;
}): string {
  const { projectDir, me, env, now } = input;
  const checkout = gitCheckoutOf(path.join(input.cwd, 'any file'));
  const root = checkout ?? projectDir;
  if (!isProjectFolder(root, env)) return '';
  const repo = resolveRepoIdentity(root, env);
  const store = openExistingRepoStore(repo, env);
  if (store === undefined) return '';
  try {
    const mine = mySessions(store, me);
    if (mine[0] === undefined) return '';
    store.runtime.rawSessions.noteActivity(mine[0].id, now);
    const since = now - input.durationMs - SLACK_MS;
    // Its holder was at work on it meanwhile, so the change is most likely theirs.
    const theirs = new Set(
      store.runtime.leases
        .listActive(repo.repositoryId, now)
        .filter((lease) => !mine.some((session) => session.id === lease.sessionId) && lease.expiresAt - lease.ttlMs >= since)
        .map((lease) => lease.resource),
    );
    const files = changedSince(root, checkout === undefined ? everyFile(root) : uncommitted(root), since, now);
    const taken = files.filter((file) => !theirs.has(file) && checkInStore(store, file, me, now).kind === 'deny');
    if (taken.length === 0) return '';
    return (
      `While your terminal command \`${input.command.slice(0, 100)}\` ran, these files changed although another agent holds them: ${taken.join(', ')}. ` +
      'If it changed them, stop changing them and tell the developer. A terminal command is not checked beforehand.'
    );
  } finally {
    store.runtime.db.close();
  }
}
