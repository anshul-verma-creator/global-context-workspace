import fs from 'node:fs';
import path from 'node:path';
import type { LocalSession } from '@context-workspace/database';
import { oneLine } from '@context-workspace/shared';
import { identityFromSession } from './agent-identity.js';
import type { ContextRuntime } from './runtime.js';
import { lastSeen, unfinishedWork, unfinishedWorkOn } from './unfinished-work.js';
import type { Newcomer, Unfinished, UnfinishedWork } from './unfinished-work.js';

const MOST_FILES = 5;
/** In lines that only add to an entry. */
const FEW_FILES = 3;
const MOST_CHATS = 3;
const MOST_WORKS = 3;
const MAX_PLAN = 300;
const MAX_FILE = 120;
const MAX_FOLDER = 500;
const MAX_NAME = 80;
const MAX_NEWS_TASK = 120;
const MOST_NEWS = 3;

function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'a moment ago';
  const [count, unit] = minutes < 120 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.round(minutes / 60), 'hour'] : [Math.round(minutes / 1440), 'day'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'} ago`;
}

function shortened(text: string, max: number): string {
  const line = oneLine(text, Infinity);
  return line.length > max ? `${line.slice(0, max)}...` : line;
}

function labelOf(session: LocalSession): string {
  return oneLine(identityFromSession(session).label, 60);
}

function folderName(folder: string | undefined): string {
  return oneLine(folder ?? 'an unknown folder', MAX_FOLDER);
}

function named(files: string[], most = MOST_FILES, folder?: string): string {
  const isDeleted = (file: string): boolean =>
    folder !== undefined && fs.lstatSync(path.join(folder, file), { throwIfNoEntry: false }) === undefined;
  const names = files.slice(0, most).map((file) => `${oneLine(file, MAX_FILE)}${isDeleted(file) ? ' (deleted)' : ''}`);
  return `${names.join(', ')}${files.length > most ? ` and ${String(files.length - most)} more` : ''}`;
}

function whyUnknown(folder: string | undefined): string {
  if (folder === undefined) return 'the folder it worked in was not recorded';
  const name = `the folder it worked in, ${folderName(folder)}`;
  if (!fs.existsSync(folder)) return `${name}, no longer exists`;
  if (!fs.existsSync(path.join(folder, '.git'))) return `${name}, is not in git`;
  return `git gave no answer in time about ${name}`;
}

function placeName({ place, folder }: UnfinishedWork): string {
  const kind = { here: 'this folder', copy: 'its own copy of the project', other: 'another folder of this project' }[place];
  return `${kind}, ${folderName(folder)}`;
}

function commitText({ commits }: UnfinishedWork): string[] {
  const [last] = commits;
  if (last === undefined) return [];
  const branch = last.branch !== undefined ? `, on the branch ${oneLine(last.branch, MAX_NAME)}` : '';
  return [`Commits there that your branch does not have: ${String(commits.length)}${branch}, the last one "${oneLine(last.subject, MAX_NAME)}".`];
}

function whatIsLeft(work: UnfinishedWork): string {
  const { evidence, folder, files, likely, unclaimed, plan } = work;
  switch (evidence) {
    case 'copied':
      return `Its files are in your folder already, but not committed: ${named(files)}.`;
    case 'nothing':
      return [
        `It worked in ${placeName(work)}. Nothing written for its plan was found.`,
        ...(likely === 'unclear' ? ['The plan names no files, so it may be finished.'] : []),
        ...(unclaimed.length > 0 ? [`Changed there since, but announced by no agent: ${named(unclaimed, FEW_FILES)}.`] : []),
      ].join(' ');
    case 'unknown':
      return `It may be finished: ${whyUnknown(folder)}.${files.length > 0 ? ` It held ${named(files)}.` : ''}`;
    default:
      return [
        `Its code is in ${placeName(work)}.`,
        ...(files.length > 0 ? [`Not committed: ${named(files, MOST_FILES, folder)}.`] : []),
        ...commitText(work),
        ...(likely === 'unclear' ? [`It may be finished${files.length > 0 && plan !== undefined ? ': every file of its plan is changed' : ''}.`] : []),
      ].join(' ');
  }
}

function describe(work: UnfinishedWork, now: number): string {
  const { session, plan, changedHere } = work;
  const doing = session.task ?? 'it did not say what it was asked to do';
  const isCut = plan !== undefined && oneLine(plan.text, Infinity).length > MAX_PLAN;
  return [
    `- ${labelOf(session)}, last seen ${ago(now - lastSeen(session))}: ${oneLine(doing, 200)}`,
    ...(plan !== undefined ? [`  Its plan: ${shortened(plan.text, MAX_PLAN)}${isCut ? ` (context_get with id ${plan.id} has all of it)` : ''}`] : []),
    `  ${whatIsLeft(work)}`,
    ...(changedHere.length > 0 ? [`  Your folder has other changes in ${named(changedHere, FEW_FILES)}: compare, and do not copy over them.`] : []),
    `  When it is finished or no longer wanted, close it: context_resolve with id ${session.id}`,
  ].join('\n');
}

function howToGoOn(works: UnfinishedWork[]): string {
  const toCopy = works.some(({ evidence, place, files, changedHere }) => evidence === 'written' && place !== 'here' && files.length > changedHere.length);
  const toMerge = works.some(({ commits }) => commits.length > 0);
  return [
    'If your task is to go on with it: first read the plan and those files',
    ...(toCopy ? ['take them over with a copy command'] : []),
    ...(toMerge ? ['take over commits by merging their branch'] : []),
    'then go on from there. Do not start again from zero.',
  ].join(', ');
}

function closing(works: UnfinishedWork[]): string {
  return `${howToGoOn(works)} If your task is another one, leave those files as they are.`;
}

/** They are most likely done, so they get one line. It gets shorter until it fits. */
function earlierChats(earlier: UnfinishedWork[], room: number): string[] {
  for (let count = Math.min(earlier.length, MOST_CHATS); count > 0; count--) {
    const chats = earlier.slice(0, count).map(({ session, files, place, folder }) => {
      const where = place === 'here' ? '' : ` in ${folderName(folder)}`;
      return `${named(files, FEW_FILES)}${where} (${labelOf(session)}: ${oneLine(session.task ?? '', MAX_NAME)})`;
    });
    const more = earlier.length > count ? `; and of ${String(earlier.length - count)} more` : '';
    const line = `Not committed yet, from earlier chats that are most likely finished: ${chats.join('; ')}${more}.`;
    if (line.length <= room) return [line];
  }
  return [];
}

/**
 * What a newcomer should know to go on with it. Empty when there is none. As many entries as fit into `room`
 * characters, but always the first.
 */
export function describeUnfinished({ works, more, earlier, unseen }: Unfinished, now: number, room = Infinity): string[] {
  if (works.length === 0) return earlierChats(earlier, room);
  const opening = 'Unfinished work. These agents are gone and did not hand over:';
  const entries: string[] = [];
  let used = opening.length + closing(works).length;
  for (const entry of works.map((work) => describe(work, now))) {
    used += entry.length;
    if (entries.length > 0 && used > room) break;
    entries.push(entry);
  }
  const others = works.length - entries.length + more.length + unseen.length;
  const rest = others > 0 ? [`- and ${unseen.length > 0 ? 'up to ' : ''}${String(others)} more, named here when these are closed`] : [];
  return [opening, ...entries, ...rest, closing(works.slice(0, entries.length)), ...earlierChats(earlier, room - used)];
}

function newsOf({ session, plan, evidence, likely, folder }: UnfinishedWork): string {
  const doing = oneLine(session.task ?? plan?.text ?? '', MAX_NEWS_TASK);
  const where = evidence === 'nothing' ? 'nothing written for its plan was found' : `its files are in ${folderName(folder)}`;
  return `STOPPED ${labelOf(session)} without handing over: ${doing}; ${likely === 'unfinished' ? '' : 'it may be finished, '}${where}`;
}

/**
 * One line for each agent that stopped without handing over since these sessions last heard of it. A client without
 * a session of its own yet gives `since`.
 */
export function stopNews(runtime: ContextRuntime, input: Newcomer & { since?: number }): string[] {
  const { mine, now, since } = input;
  const told = mine.map((id) => runtime.rawSessions.getById(id)?.stopsToldAt ?? 0);
  const found = unfinishedWork(runtime, { ...input, stoppedAfter: Math.max(0, since === undefined ? 0 : since - 1, ...told) });
  noteToldOfStops(runtime, mine, found, now);
  const lines = [
    ...[...found.works, ...found.more, ...found.earlier].map(newsOf),
    // They are told only once, so also those that nobody has looked at.
    ...found.unseen.map((session) => {
      const doing = oneLine(session.task ?? 'it did not say what it was asked to do', MAX_NEWS_TASK);
      return `STOPPED ${labelOf(session)} without handing over: ${doing}; it may be finished, its folder was not looked at yet: ${folderName(session.folder)}`;
    }),
  ];
  const others = lines.length - MOST_NEWS;
  return [...lines.slice(0, MOST_NEWS), ...(others > 0 ? [`STOPPED ${String(others)} more without handing over: context_current tells of unfinished work`] : [])];
}

/** They have just been told of this work, so it is no news to them. One of its agents may have stopped after `now` was read. */
export function noteToldOfStops(runtime: ContextRuntime, mine: string[], { works, more, earlier, unseen }: Unfinished, now: number): void {
  const sessions = [...[...works, ...more, ...earlier].map((work) => work.session), ...unseen];
  const until = Math.max(now, ...sessions.map((session) => session.endedAt ?? 0));
  for (const id of mine) runtime.rawSessions.noteStopsTold(id, until);
}

/**
 * Why this change must not be made yet: the file is a part of work that an agent left half-finished. A weak model
 * reads that such work exists and still writes it a second time, but it cannot pass over a refusal. Said once to each
 * agent about each such work, so the same change goes through the next time.
 */
export function stopAtUnfinished(runtime: ContextRuntime, input: Newcomer, file: string): string | undefined {
  // Without a session nothing could remember that it was said, and it would be said for ever.
  if (input.mine.length === 0) return undefined;
  const markOf = (session: LocalSession): string => `left:${session.id}`;
  const only = (session: LocalSession): boolean => input.mine.every((id) => runtime.rawSessions.markedAt(id, markOf(session)) === undefined);
  // All of them at once, or the next try would be refused as well.
  const works = unfinishedWorkOn(runtime, { ...input, only }, file);
  if (works.length === 0) return undefined;
  for (const { session } of works) for (const id of input.mine) runtime.rawSessions.mark(id, markOf(session), input.now);
  const shown = works.slice(0, MOST_WORKS);
  return [
    `NOT YET: ${oneLine(file, MAX_FILE)} is part of work that another agent left half-finished. Nothing was changed. You are told this once:`,
    ...shown.map((work) => describe(work, input.now)),
    howToGoOn(shown),
    'When you have done that, or if your task is another one, make the same change again. It will go through.',
  ].join('\n');
}
