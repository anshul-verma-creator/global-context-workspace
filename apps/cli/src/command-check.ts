import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { leaseBlockers, openExistingRepoStore, resolveRepoIdentity } from '@context-workspace/runtime';
import type { RepoStore } from '@context-workspace/runtime';
import type { LocalLease } from '@context-workspace/database';
import { relateResources } from '@context-workspace/shared';
import { mySessions } from './client-sessions.js';
import type { ClientProcess } from './client-sessions.js';
import { gitCheckoutOf } from './edit-check.js';
import type { Refusal } from './edit-check.js';
import { MAY_LOSE_WORK, lossesOf } from './git-losses.js';
import type { Loss } from './git-losses.js';

const MOST_NAMES = 5;

/** Git itself says which files with changes the command would take. Their names start at the top of the checkout. */
function filesIn({ cwd, paths, tracked, untracked }: Loss): string[] {
  let out: string;
  try {
    out = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain', '-z', '-uall', '--no-renames', '--', ...paths], {
      cwd,
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // Then the command fails as well, for example because of a file outside the project.
    return [];
  }
  return out.split('\0').flatMap((entry) => {
    const isNew = entry.startsWith('??');
    return entry.length > 3 && (isNew ? untracked : tracked) ? [entry.slice(3)] : [];
  });
}

/** What others hold in this checkout. In a worktree of their own the command does not reach their files. */
function heldHere({ repo, runtime }: RepoStore, leases: LocalLease[]): LocalLease[] {
  return leases.filter(({ sessionId }) => {
    const folder = runtime.rawSessions.getById(sessionId)?.folder;
    return folder === undefined || path.relative(folder, repo.rootPath) === '';
  });
}

function namesOf(files: string[]): string {
  const more = files.length - MOST_NAMES;
  return `${files.slice(0, MOST_NAMES).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
}

function refusalOf(loss: Loss, store: RepoStore, me: ClientProcess, now: number): Refusal | undefined {
  const mine = mySessions(store, me).map((session) => session.id);
  const leases = store.runtime.leases.listActive(store.repo.repositoryId, now);
  const others = heldHere(store, leases.filter((lease) => !mine.includes(lease.sessionId)));
  if (others.length === 0) return undefined;

  const isMine = (file: string): boolean => leases.some((lease) => mine.includes(lease.sessionId) && relateResources(file, lease.resource) === 'same');
  const inDanger = filesIn(loss)
    .filter((file) => !isMine(file))
    .flatMap((file) => leaseBlockers(file, others, false).map((lease) => ({ file, lease })));
  // Somebody who holds one function of a file loses the whole file.
  const held = inDanger.filter(({ file, lease }) => relateResources(file, lease.resource.replace(/#.*$/, '')) === 'same');
  const [first] = held.length > 0 ? held : inDanger;
  if (first === undefined) return undefined;

  const { holderLabel, resource, expiresAt } = first.lease;
  const files = namesOf([...new Set((held.length > 0 ? held : inDanger).filter(({ lease }) => lease.holderLabel === holderLabel).map(({ file }) => file))]);
  if (held.length === 0) {
    return { kind: 'ask', reason: `${holderLabel} holds ${resource}, and \`${loss.command}\` would take away changes in it that are not committed: ${files}. Run it anyway?` };
  }
  return {
    kind: 'deny',
    reason:
      `BLOCKED: nothing was run, because \`${loss.command}\` would take away work in progress of ${holderLabel}: ${files}. ` +
      'These changes are not committed. Do not remove them in any other way either. ' +
      'For your own changes, name your files, such as `git stash push -- <your files>` or `git restore <your files>`. ' +
      `Otherwise wait, until ${new Date(expiresAt).toISOString()} at the latest if that agent goes idle, or tell the developer, who can run the command in a terminal of their own.`,
  };
}

/** Before a terminal command: whether git would throw away what another agent is working on. */
export function checkCommand(input: { command: string; cwd: string; me: ClientProcess; env: NodeJS.ProcessEnv; now: number }): Refusal | undefined {
  const { command, cwd, me, env, now } = input;
  if (!MAY_LOSE_WORK.test(command)) return undefined;
  for (const loss of lossesOf(command, cwd)) {
    const checkout = gitCheckoutOf(path.join(loss.cwd, 'any file'));
    const store = checkout === undefined ? undefined : openExistingRepoStore(resolveRepoIdentity(checkout, env), env);
    if (store === undefined) continue;
    try {
      const refused = refusalOf(loss, store, me, now);
      if (refused !== undefined) return refused;
    } finally {
      store.runtime.db.close();
    }
  }
  return undefined;
}
