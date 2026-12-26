import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isUserFolder } from './repo-identity.js';

/** Made by a program and of no interest to others, in case the project does not ignore them. */
export const BY_PRODUCTS = /(\.(log|pyc|tmp|tsbuildinfo)|(^|\/)(\.DS_Store|Thumbs\.db))$/i;

/** Git needs about this long to start, so with less time left there is no use in asking. */
const LEAST_MS_PER_CALL = 50;
const MOST_COMMITS = 2000;
/** Larger files are not read. */
const MOST_BYTES = 64 * 1024 * 1024;

export interface Commit {
  id: string;
  /** Git keeps whole seconds. */
  at: number;
  subject: string;
  /** The branch that is checked out, on its newest commit. */
  branch?: string;
  files: string[];
}

function remembered<T>(known: Map<string, T>, key: string, find: () => T): T {
  if (known.has(key)) return known.get(key) as T;
  const found = find();
  known.set(key, found);
  return found;
}

const MISSING = Symbol('missing file');

/**
 * Undefined when it cannot be compared, as with a submodule or a very large file. Windows and Linux checkouts of the
 * same file may differ in their line ends.
 */
function contentOf(file: string): string | typeof MISSING | undefined {
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat === undefined) return MISSING;
    if (stat.isSymbolicLink()) return fs.readlinkSync(file);
    if (!stat.isFile() || stat.size > MOST_BYTES) return undefined;
    return fs.readFileSync(file, 'latin1').replace(/\r\n/g, '\n');
  } catch {
    return undefined;
  }
}

/** A linked worktree was made for one task. The main checkout, and any clone, is where the user works too. */
export function isLinkedWorktree(folder: string): boolean {
  try {
    return /[\\/]worktrees[\\/]/.test(fs.readFileSync(path.join(folder, '.git'), 'utf8'));
  } catch {
    return false;
  }
}

function commitOf(record: string): Commit {
  const [head = '', ...names] = record.split('\0');
  const [id = '', seconds = '0', refs = '', subject = ''] = head.split('\x02');
  const branch = /^HEAD -> ([^,]+)/.exec(refs)?.[1];
  return {
    id,
    at: Number(seconds) * 1000,
    subject,
    ...(branch !== undefined ? { branch } : {}),
    files: names.map((name) => name.replace(/^\n/, '')).filter((name) => name !== ''),
  };
}

/**
 * Reads what git says about folders that other programs use at the same time. Hooks and the first tool call of an
 * agent wait for this, so all questions together get `budgetMs`. An answer is undefined when git gave none.
 */
export class CheckoutReader {
  private readonly deadline: number;
  private readonly uncommittedIn = new Map<string, string[] | undefined>();
  private readonly commitsIn = new Map<string, Commit[] | undefined>();
  private checkouts: string[] | undefined;

  constructor(
    budgetMs: number,
    private readonly commitsSince: number,
  ) {
    this.deadline = Date.now() + budgetMs;
  }

  get outOfTime(): boolean {
    return this.deadline - Date.now() < LEAST_MS_PER_CALL;
  }

  hasAsked(folder: string): boolean {
    return this.uncommittedIn.has(folder);
  }

  /** Files that differ from the last commit, also new and deleted ones. A renamed file counts under both names. */
  uncommitted(folder: string): string[] | undefined {
    return remembered(this.uncommittedIn, folder, () =>
      this.git(folder, ['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames'])
        ?.split('\0')
        .map((entry) => entry.slice(3))
        // A folder is named only when it is a checkout of its own.
        .filter((file) => file !== '' && !file.endsWith('/') && !BY_PRODUCTS.test(file)),
    );
  }

  /** The commits of its branch since the time this reader was made for, newest first. */
  commits(folder: string): Commit[] | undefined {
    return remembered(this.commitsIn, folder, () => {
      const since = `${new Date(this.commitsSince).toISOString().slice(0, 19)}Z`;
      const args = ['log', '-z', '--no-renames', '--name-only', '--format=%x01%H%x02%ct%x02%D%x02%s', `--since=${since}`, `--max-count=${String(MOST_COMMITS)}`, 'HEAD', '--'];
      // A repository without a commit has no HEAD.
      const out = this.git(folder, args, '');
      return out?.split('\x01').slice(1).map(commitOf);
    });
  }

  /** All checkouts of the repository that this folder belongs to. */
  worktrees(folder: string): string[] {
    this.checkouts ??= (this.git(folder, ['worktree', 'list', '--porcelain']) ?? '')
      .split(/\r?\n/)
      .filter((line) => line.startsWith('worktree '))
      .map((line) => path.resolve(line.slice('worktree '.length)));
    return this.checkouts;
  }

  /** Also true when neither folder has the file. What cannot be read, or not in time, counts as different. */
  sameContent(file: string, folder: string, other: string): boolean {
    if (Date.now() >= this.deadline) return false;
    const content = contentOf(path.join(folder, file));
    return content !== undefined && content === contentOf(path.join(other, file));
  }

  private git(folder: string, args: string[], whenRefused?: string): string | undefined {
    if (isUserFolder(folder) || !fs.existsSync(path.join(folder, '.git')) || this.outOfTime) return undefined;
    try {
      return execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
        cwd: folder,
        encoding: 'utf8',
        timeout: this.deadline - Date.now(),
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        // The program that works there may be in the middle of a commit, and a broken checkout must not answer for a folder around it.
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_CEILING_DIRECTORIES: path.dirname(folder) },
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? undefined : whenRefused;
    }
  }
}
