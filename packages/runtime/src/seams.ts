import type { LocalSession } from '@context-workspace/database';
import { oneLine, relateResources } from '@context-workspace/shared';
import { identityFromSession } from './agent-identity.js';
import { isGone, wentOn } from './agents-at-work.js';
import { BY_PRODUCTS } from './checkout-changes.js';
import type { ContextRuntime } from './runtime.js';
import { lastSeen } from './unfinished-work.js';

const MOST_AGENTS = 3;
const MOST_FILES = 6;
const MAX_FILE = 100;
const MAX_TEXT = 300;
/** Of two that work at the same time, one may have begun this much earlier. */
const HEAD_START_MS = 24 * 3_600_000;

/** Another agent changed the same files during the same piece of work, and has stopped: nobody else will look at the whole. */
export interface Seam {
  other: LocalSession;
  files: string[];
  /** When it last changed one of them, and when I did. */
  theirsAt: number;
  oursAt: number;
}

interface Finisher {
  repositoryId: string;
  mine: string[];
  now: number;
}

function workSince(session: LocalSession): number {
  return session.workSince ?? session.startedAt;
}

function labelOf(session: LocalSession): string {
  return oneLine(identityFromSession(session).label, 60);
}

/** A server that its client started again is the same agent, although nothing says so for certain. */
function isSameAgent(me: LocalSession, other: LocalSession): boolean {
  if (wentOn(me, other) || wentOn(other, me)) return true;
  return me.agentId === other.agentId && other.nativeSessionId === undefined && isGone(other);
}

export function seamsOf(runtime: ContextRuntime, { repositoryId, mine, now }: Finisher): Seam[] {
  const [me] = mine.flatMap((id) => runtime.rawSessions.getById(id) ?? []);
  if (me === undefined) return [];
  const changes = runtime.leases.listAskedSince(repositoryId, workSince(me) - HEAD_START_MS).filter(({ resource }) => !BY_PRODUCTS.test(resource));
  const ours = changes.filter(({ sessionId, at }) => mine.includes(sessionId) && at >= workSince(me));
  if (ours.length === 0) return [];

  return [...new Set(changes.map(({ sessionId }) => sessionId))].flatMap((id) => {
    const other = mine.includes(id) ? undefined : runtime.rawSessions.getById(id);
    // Work that had ended before mine began is what I built on.
    if (other === undefined || lastSeen(other) < workSince(me) || isSameAgent(me, other)) return [];
    if (!isGone(other) && runtime.rawSessions.isWorking(other, now)) return [];
    const since = Math.min(workSince(me), workSince(other));
    const both = changes
      .filter(({ sessionId, at }) => sessionId === id && at >= since)
      .flatMap((theirs) => ours.filter((own) => relateResources(own.resource, theirs.resource) !== 'none').map((own) => ({ own, theirs })));
    if (both.length === 0) return [];
    // Of a folder and a file in it, the file.
    const files = both.map(({ own, theirs }) => (own.resource.length >= theirs.resource.length ? own.resource : theirs.resource));
    return [
      {
        other,
        files: [...new Set(files)].sort(),
        theirsAt: Math.max(...both.map(({ theirs }) => theirs.at)),
        oursAt: Math.max(...both.map(({ own }) => own.at)),
      },
    ];
  });
}

/**
 * Those that these sessions were not told of in this way since the other agent last changed something. When that one
 * was told to look at the whole after my last change, it has done so.
 */
function untold(runtime: ContextRuntime, input: Finisher, way: 'seam' | 'seam-news'): Seam[] {
  const toldAt = (ids: string[], name: string, about: string[]): number =>
    Math.max(0, ...ids.flatMap((id) => about.map((other) => runtime.rawSessions.markedAt(id, `${name}:${other}`) ?? 0)));
  const seams = seamsOf(runtime, input)
    .filter(({ other, theirsAt, oursAt }) => toldAt(input.mine, way, [other.id]) < theirsAt && toldAt([other.id], 'seam', input.mine) < oursAt)
    .slice(0, MOST_AGENTS);
  // Whoever has heard all of it needs no news about it.
  const ways = way === 'seam' ? ['seam', 'seam-news'] : [way];
  for (const { other } of seams) for (const id of input.mine) for (const name of ways) runtime.rawSessions.mark(id, `${name}:${other.id}`, input.now);
  return seams;
}

function named(files: string[]): string {
  const more = files.length > MOST_FILES ? ` and ${String(files.length - MOST_FILES)} more` : '';
  return `${files.slice(0, MOST_FILES).map((file) => oneLine(file, MAX_FILE)).join(', ')}${more}`;
}

/** One line for each, for an agent that is still at work: not every client can be told at the end. */
export function seamNews(runtime: ContextRuntime, input: Finisher): string[] {
  return untold(runtime, input, 'seam-news').map(
    ({ other, files }) =>
      `BOTH CHANGED ${named(files)}: ${labelOf(other)} has stopped, so you are the last one. When your part is done, test both parts together before you finish.`,
  );
}

function handoffOf(runtime: ContextRuntime, repositoryId: string, session: LocalSession): string | undefined {
  const [newest] = runtime.objects
    .list({ repositoryId, types: ['HANDOFF'], updatedAfter: workSince(session) - 1, limit: 100 })
    .filter((object) => object.provenance.sessionId === session.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  return newest?.content.kind === 'handoff' ? newest.content.summary : undefined;
}

/**
 * What the last of several agents has to do before it finishes, once. Each of them tests its own part, so what goes
 * wrong is where the parts meet: a total that leaves out what the other one added. Empty when there is nothing to do.
 */
export function seamCheck(runtime: ContextRuntime, input: Finisher & { folder: string }): string {
  const seams = untold(runtime, input, 'seam');
  if (seams.length === 0) return '';
  const parts = seams.flatMap(({ other, files }) => {
    const summary = handoffOf(runtime, input.repositoryId, other);
    const isElsewhere = other.folder !== undefined && other.folder !== input.folder;
    return [
      `- ${labelOf(other)} was at work at the same time and has stopped: ${oneLine(other.task ?? 'it did not say what it was asked to do', 200)}`,
      `  You both changed ${named(files)}.`,
      ...(summary !== undefined ? [`  It says it did: ${oneLine(summary, MAX_TEXT)}`] : []),
      ...(isElsewhere ? [`  Its version is in another folder, ${oneLine(other.folder ?? '', 500)}: the two were not put together yet. Tell the developer so.`] : []),
    ];
  });
  return [
    'BEFORE YOU FINISH: you are the last one, so nobody else will test how these parts work together with yours:',
    ...parts,
    '1. Find the places where one part must know about the other: totals and reports, printouts and exports, undoing and cancelling, limits and permissions.',
    '2. Go through one real case that uses both parts, from its start to its end, and run all tests.',
    '3. Correct what is wrong. Tell the developer what you found, and what you left.',
    'You are told this once. If your part is not finished, or you wait for an answer, do it later. If you have done it already, just finish.',
  ].join('\n');
}
