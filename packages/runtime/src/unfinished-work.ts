import fs from 'node:fs';
import path from 'node:path';
import type { LocalSession } from '@context-workspace/database';
import type { ContextObject } from '@context-workspace/protocol';
import { normalizeResource, parseResource, resourceKey } from '@context-workspace/shared';
import { isGone, wentOn } from './agents-at-work.js';
import { CheckoutReader, isLinkedWorktree } from './checkout-changes.js';
import type { Commit } from './checkout-changes.js';
import type { ContextRuntime } from './runtime.js';

/** Work nobody went on with for longer than this is most likely given up. */
const SEEN_WITHIN_MS = 7 * 24 * 3_600_000;
const GIT_BUDGET_MS = 1500;
/** More are only counted. */
const MOST_WORKS = 3;
/** Git keeps whole seconds, and file times may be a little off. */
const SLACK_MS = 1000;

export interface UnfinishedWork {
  session: LocalSession;
  /** Its newest open plan, with the files it names. */
  plan?: { id: string; text: string; files: string[] };
  /**
   * 'written': there are files or commits that nobody has taken over. 'copied': its files are in the newcomer's
   * folder, not committed, and the one who went on with them has stopped too. 'nothing': only a plan. 'unknown': git
   * gave no answer about its folder, so only the open plan speaks for it, and `files` are the ones it held.
   */
  evidence: 'written' | 'copied' | 'nothing' | 'unknown';
  /** 'unclear': what is there may be all of it. 'finished': most likely a chat that did its job, but nobody committed it. */
  likely: 'unfinished' | 'unclear' | 'finished';
  /** Where its work was found. Without a find, the folder it named last. */
  folder?: string;
  /** Whether that is the newcomer's folder, a worktree made for the work, or another checkout, such as the user's own. */
  place: 'here' | 'copy' | 'other';
  files: string[];
  /** Commits on the branch of its folder that the newcomer's does not have, newest first. */
  commits: Commit[];
  /** Of `files`, those that the newcomer's folder has other changes in. */
  changedHere: string[];
  /** When nothing was found: files changed in its folder since it started, that no agent held or planned. */
  unclaimed: string[];
}

export interface Unfinished {
  /** At most three. The surest come first, and of those the last seen. */
  works: UnfinishedWork[];
  more: UnfinishedWork[];
  /** Those that are most likely finished. */
  earlier: UnfinishedWork[];
  /** Agents that are gone and did not hand over, whose folder was not looked at in time. */
  unseen: LocalSession[];
}

export interface Newcomer {
  repositoryId: string;
  mine: string[];
  /** The client's own id of the conversation. One that is resumed knows what it did before. */
  nativeSessionId?: string | undefined;
  folder: string;
  now: number;
  /** For all questions to git together. */
  gitBudgetMs?: number;
}

interface Question extends Newcomer {
  /** Only of agents whose end was noticed later than that. */
  stoppedAfter?: number;
  /** Only of these agents. */
  only?: (session: LocalSession) => boolean;
}

// ---------------------------------------------------------------- who held or planned what

interface Claim {
  sessionId: string;
  at: number;
}

/** The name of a file for comparisons. Undefined for a name that means nothing here. */
function keyOf(resource: string): string | undefined {
  try {
    return parseResource(resourceKey(normalizeResource(resource))).path;
  } catch {
    return undefined;
  }
}

/** The file and every folder around it. */
function withFolders(file: string): string[] {
  const key = keyOf(file);
  if (key === undefined) return [];
  const parts = key.split('/');
  return [...parts.map((_, i) => parts.slice(0, parts.length - i).join('/')), '.'];
}

function isWithin(file: string, resources: string[]): boolean {
  const keys = new Set(resources.map(keyOf));
  return withFolders(file).some((key) => keys.has(key));
}

class Claims {
  private readonly byKey = new Map<string, Claim[]>();

  add(resource: string, claim: Claim): void {
    const key = keyOf(resource);
    if (key !== undefined) this.byKey.set(key, [...(this.byKey.get(key) ?? []), claim]);
  }

  /** The last of these sessions that held or planned the file, or a folder around it. */
  last(file: string, among: (sessionId: string) => boolean): Claim | undefined {
    return withFolders(file)
      .flatMap((key) => this.byKey.get(key) ?? [])
      .filter((claim) => among(claim.sessionId))
      .reduce<Claim | undefined>((latest, claim) => (latest === undefined || claim.at > latest.at ? claim : latest), undefined);
  }
}

function filesOf(plan: ContextObject): string[] {
  return plan.content.kind === 'intent' ? plan.content.resources ?? [] : [];
}

function textOf(plan: ContextObject): string {
  return plan.content.kind === 'intent' ? plan.content.description : '';
}

// ---------------------------------------------------------------- who is gone

export function lastSeen(session: LocalSession): number {
  return session.lastSeenAt ?? session.startedAt;
}

function wasBusy(session: LocalSession): boolean {
  return session.task !== undefined || session.activeUntil !== undefined;
}

function realFolder(folder: string): string {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
}

function changedAt(file: string): number | undefined {
  try {
    return fs.lstatSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

/** The session, and the gone ones before it that it went on from. Closing its work closes theirs. */
export function sessionsOfWork(runtime: ContextRuntime, repositoryId: string, session: LocalSession, now: number): LocalSession[] {
  const earlier = runtime.rawSessions
    .listSeenSince(repositoryId, now - SEEN_WITHIN_MS)
    .filter((other) => other.workClosedAt === undefined && wentOn(session, other) && isGone(other));
  return [session, ...earlier];
}

// ---------------------------------------------------------------- what they left

interface Found {
  folder?: string;
  place: UnfinishedWork['place'];
  /** Everything it changed there. Of those, `files` are the ones that nobody has taken over. */
  written: string[];
  files: string[];
  commits: Commit[];
}

class Leftovers {
  private readonly reader: CheckoutReader;
  private readonly claims = new Claims();
  private readonly realFolders = new Map<string, string>();

  constructor(
    private readonly runtime: ContextRuntime,
    private readonly me: Newcomer,
    private readonly recent: LocalSession[],
    private readonly plans: ContextObject[],
    private readonly since: number,
  ) {
    this.reader = new CheckoutReader(me.gitBudgetMs ?? GIT_BUDGET_MS, since);
    for (const { sessionId, resource, at } of runtime.leases.listHeldSince(me.repositoryId, since)) this.claims.add(resource, { sessionId, at });
    for (const plan of plans) {
      const { sessionId } = plan.provenance;
      if (sessionId !== undefined) for (const file of filesOf(plan)) this.claims.add(file, { sessionId, at: plan.createdAt });
    }
  }

  get outOfTime(): boolean {
    return this.reader.outOfTime;
  }

  /** Whether looking at its work needs no further question to git. */
  isKnown({ folder }: LocalSession): boolean {
    return folder === undefined || this.reader.hasAsked(folder);
  }

  /** Git had no time to say what is in its folder. */
  wasMissed({ folder }: LocalSession): boolean {
    if (folder === undefined || !this.outOfTime || !fs.existsSync(path.join(folder, '.git'))) return false;
    return this.reader.uncommitted(folder) === undefined || this.reader.commits(folder) === undefined;
  }

  /** A worktree of its own shows work better than a checkout where the user and others change files too. */
  isTelling(session: LocalSession): boolean {
    return this.openPlans(session).length > 0 || (session.folder !== undefined && this.placeOf(session.folder) === 'copy');
  }

  /** Undefined when nothing speaks for unfinished work: then it is finished, or somebody has taken it over. */
  of(session: LocalSession): UnfinishedWork | undefined {
    const plans = this.openPlans(session);
    const found = session.folder === undefined ? undefined : this.lookIn(session.folder, session);
    if (found !== undefined && (found.files.length > 0 || found.commits.length > 0)) return this.entry('written', session, plans[0], found);
    // It wrote something, and all of it is here already.
    if (found !== undefined && found.written.length > 0) {
      const files = this.leftAgain(session, found);
      return files.length > 0 ? this.entry('copied', session, plans[0], { ...found, files }) : undefined;
    }

    const plan = plans.find((candidate) => !this.wasTakenUp(candidate, session));
    if (plan === undefined) return undefined;
    const elsewhere = this.lookElsewhere(session);
    if (elsewhere !== undefined) return this.entry('written', session, plan, elsewhere);
    const isRead = found?.folder !== undefined && this.reader.commits(found.folder) !== undefined && !this.outOfTime;
    if (isRead) return this.entry('nothing', session, plan, found);
    const { folder } = session;
    return this.entry('unknown', session, plan, { ...(folder !== undefined ? { folder } : {}), place: 'other', written: [], files: this.heldBy(session), commits: [] });
  }

  /** Without asking git: it held or planned the file, or the one in its own worktree was written since it came. */
  mayHaveChanged(file: string, session: LocalSession): boolean {
    const { id, folder, startedAt } = session;
    if (this.claims.last(file, (other) => other === id) !== undefined) return true;
    return folder !== undefined && (changedAt(path.join(folder, file)) ?? 0) + SLACK_MS > startedAt && isLinkedWorktree(folder);
  }

  /** It has written the file, or others of its plan and nobody has taken over this one. */
  isPartOf(file: string, { session, plan, files, commits }: UnfinishedWork): boolean {
    const isSame = (other: string): boolean => keyOf(other) === keyOf(file);
    const written = [...files, ...commits.flatMap((commit) => commit.files)];
    if (written.some(isSame)) return true;
    if (written.length === 0 || plan?.files.some(isSame) !== true) return false;
    const own = this.claims.last(file, (id) => id === session.id)?.at ?? 0;
    return (this.claims.last(file, (id) => id !== session.id && !this.me.mine.includes(id))?.at ?? 0) <= own;
  }

  private entry(evidence: UnfinishedWork['evidence'], session: LocalSession, plan: ContextObject | undefined, found: Found): UnfinishedWork {
    const { folder, place, files, commits } = found;
    const mayBeCopied = evidence === 'written' && folder !== undefined && place !== 'here';
    return {
      session,
      ...(plan !== undefined ? { plan: { id: plan.id, text: textOf(plan), files: filesOf(plan) } } : {}),
      evidence,
      likely: this.likely(evidence, session, plan, found),
      ...(folder !== undefined ? { folder } : {}),
      place,
      files,
      commits,
      changedHere: mayBeCopied ? files.filter((file) => this.isChangedHere(file, folder)) : [],
      unclaimed: evidence === 'nothing' && folder !== undefined ? this.unclaimedIn(folder, session) : [],
    };
  }

  private likely(evidence: UnfinishedWork['evidence'], session: LocalSession, plan: ContextObject | undefined, found: Found): UnfinishedWork['likely'] {
    const planned = plan === undefined ? [] : filesOf(plan);
    if (evidence === 'copied') return 'unfinished';
    if (evidence === 'unknown') return 'unclear';
    if (evidence === 'nothing') return planned.length > 0 ? 'unfinished' : 'unclear';
    if (found.files.length === 0) return 'unclear';
    if (found.place === 'copy' || this.runtime.rawSessions.stoppedInTurn(session)) return 'unfinished';
    if (plan === undefined) return 'finished';
    // Nobody can say when a planned folder is complete.
    const changed = new Set(found.files.map(keyOf));
    return planned.every((resource) => changed.has(keyOf(resource))) ? 'unclear' : 'unfinished';
  }

  private openPlans(session: LocalSession): ContextObject[] {
    return this.plans.filter((plan) => plan.status === 'active' && plan.provenance.sessionId === session.id);
  }

  /** One folder can have several names, and hundreds of sessions may have to be compared. */
  private isSameFolder(a: string, b: string): boolean {
    const real = (folder: string): string => {
      const known = this.realFolders.get(folder) ?? realFolder(folder);
      this.realFolders.set(folder, known);
      return known;
    };
    return a === b || path.relative(real(a), real(b)) === '';
  }

  private placeOf(folder: string): UnfinishedWork['place'] {
    if (this.isSameFolder(folder, this.me.folder)) return 'here';
    return isLinkedWorktree(folder) ? 'copy' : 'other';
  }

  private inFolder(folder: string): LocalSession[] {
    return this.recent.filter((other) => other.folder !== undefined && this.isSameFolder(other.folder, folder));
  }

  private lastClaimIn(folder: string, session: LocalSession, file: string): Claim | undefined {
    const ids = new Set([session.id, ...this.inFolder(folder).map((other) => other.id)]);
    return this.claims.last(file, (id) => ids.has(id));
  }

  /** Undefined when git says nothing about the folder. */
  private lookIn(folder: string, session: LocalSession): Found | undefined {
    const changed = this.reader.uncommitted(folder);
    if (changed === undefined) return undefined;
    const place = this.placeOf(folder);
    // Changes that no agent held or planned may be the user's, except in a worktree: there the last one at work made them.
    const ownsRest = place === 'copy' && this.inFolder(folder).find(wasBusy)?.id === session.id;
    const isIts = (file: string): boolean => {
      const last = this.lastClaimIn(folder, session, file);
      return last === undefined ? ownsRest : last.sessionId === session.id;
    };
    const written = changed.filter(isIts);
    const files = place === 'here' ? written : written.filter((file) => !this.isTakenOver(file, folder, session));
    const commits = place === 'here' ? [] : this.commitsOf(session, folder).filter((commit) => place === 'copy' || commit.files.some(isIts));
    return { folder, place, written, files, commits };
  }

  /** Its files may be in a checkout it never named to us, or named before another one. */
  private lookElsewhere(session: LocalSession): Found | undefined {
    const isNew = (folder: string, file: string): boolean => (changedAt(path.join(folder, file)) ?? 0) + SLACK_MS > session.startedAt;
    const claimed = [...this.openPlans(session).flatMap(filesOf), ...this.heldBy(session)];
    const folders = this.reader
      .worktrees(this.me.folder)
      .filter((folder) => session.folder === undefined || !this.isSameFolder(folder, session.folder))
      .filter((folder) => this.isSameFolder(folder, this.me.folder) || this.inFolder(folder).length === 0)
      .filter((folder) => claimed.some((file) => isNew(folder, file)));
    for (const folder of folders) {
      const found = this.lookIn(folder, session);
      if (found === undefined) continue;
      const isIts = (file: string): boolean => this.lastClaimIn(folder, session, file)?.sessionId === session.id && isNew(folder, file);
      const files = found.files.filter(isIts);
      const commits = found.commits.filter((commit) => commit.files.some(isIts));
      if (files.length > 0 || commits.length > 0) return { ...found, files, commits };
    }
    return undefined;
  }

  /** The newcomer has the same content, or somebody claimed the file after this agent and has committed it there since. */
  private isTakenOver(file: string, folder: string, session: LocalSession): boolean {
    if (this.reader.sameContent(file, folder, this.me.folder)) return true;
    const claim = this.claims.last(file, (id) => id !== session.id);
    const own = this.claims.last(file, (id) => id === session.id)?.at ?? lastSeen(session);
    if (claim === undefined || claim.at <= own) return false;
    return (this.reader.commits(this.me.folder) ?? []).some((commit) => commit.at + SLACK_MS > claim.at && commit.files.includes(file));
  }

  /** Copying the file would undo something in the newcomer's folder, whoever wrote it. */
  private isChangedHere(file: string, folder: string): boolean {
    if ((this.reader.uncommitted(this.me.folder) ?? []).includes(file)) return true;
    const there = new Set((this.reader.commits(folder) ?? []).map((commit) => commit.id));
    return (this.reader.commits(this.me.folder) ?? []).some((commit) => !there.has(commit.id) && commit.files.includes(file));
  }

  /** Copied to the newcomer's folder and not committed there, by somebody who has stopped as well. */
  private leftAgain(session: LocalSession, { place, written }: Found): string[] {
    const isLater = (other: LocalSession): boolean => other.id !== session.id && wasBusy(other) && lastSeen(other) > lastSeen(session);
    const stopped = this.inFolder(this.me.folder).some((other) => isLater(other) && other.workClosedAt === undefined && isGone(other));
    if (place === 'here' || !stopped) return [];
    const here = this.reader.uncommitted(this.me.folder) ?? [];
    const running = new Set(this.recent.filter((other) => !isGone(other)).map((other) => other.id));
    const files = written.filter((file) => here.includes(file));
    return files.some((file) => this.claims.last(file, (id) => running.has(id)) !== undefined) ? [] : files;
  }

  /** Its commits that the newcomer has neither as commits nor, after a copy or a squash, as content. */
  private commitsOf(session: LocalSession, folder: string): Commit[] {
    const here = this.reader.commits(this.me.folder);
    const there = this.reader.commits(folder);
    if (here === undefined || there === undefined) return [];
    const known = new Set(here.map((commit) => commit.id));
    // Somebody who came to this folder after it had gone made the later ones.
    const until = Math.min(...this.inFolder(folder).filter((other) => other.id !== session.id && other.startedAt > lastSeen(session)).map((other) => other.startedAt));
    const ahead = there.filter((commit) => commit.at + SLACK_MS > session.startedAt && commit.at + SLACK_MS <= until && !known.has(commit.id));
    const files = [...new Set(ahead.flatMap((commit) => commit.files))];
    return files.every((file) => this.isTakenOver(file, folder, session)) ? [] : ahead;
  }

  /** Something of the plan was committed since it was made, or others have changed or claimed its files. */
  private wasTakenUp(plan: ContextObject, session: LocalSession): boolean {
    const { folder } = session;
    const commits = (of: string): Commit[] => (this.reader.commits(of) ?? []).filter((commit) => commit.at + SLACK_MS > plan.createdAt);
    // Of a plan that names no files, those the agent held tell the same.
    const files = filesOf(plan).length > 0 ? filesOf(plan) : this.heldBy(session);
    // Without any, only a commit in its own worktree can have to do with it.
    if (files.length === 0) return folder !== undefined && this.placeOf(folder) === 'copy' && commits(folder).length > 0;
    const isPlanned = (file: string): boolean => isWithin(file, files);
    const changed = folder !== undefined ? this.reader.uncommitted(folder) ?? [] : [];
    const committed = [this.me.folder, ...(folder !== undefined ? [folder] : [])].flatMap(commits);
    if (changed.some(isPlanned) || committed.some((commit) => commit.files.some(isPlanned))) return true;
    return files.every((file) => (this.claims.last(file, (id) => id !== session.id)?.at ?? 0) > Math.max(plan.createdAt, lastSeen(session)));
  }

  private unclaimedIn(folder: string, session: LocalSession): string[] {
    return (this.reader.uncommitted(folder) ?? []).filter(
      (file) => this.lastClaimIn(folder, session, file) === undefined && (changedAt(path.join(folder, file)) ?? 0) + SLACK_MS > session.startedAt,
    );
  }

  private heldBy(session: LocalSession): string[] {
    const held = this.runtime.leases.listHeldSince(this.me.repositoryId, this.since).filter((lease) => lease.sessionId === session.id);
    return held.sort((a, b) => b.at - a.at).map((lease) => lease.resource);
  }
}

/** A server of an earlier version writes only the handoff itself down, and not that it closes the work. */
function handedOver(runtime: ContextRuntime, repositoryId: string, plans: ContextObject[]): (session: LocalSession) => boolean {
  const newest = (objects: ContextObject[]): Map<string | undefined, number> => {
    const at = new Map<string | undefined, number>();
    for (const { provenance, createdAt } of objects) at.set(provenance.sessionId, Math.max(at.get(provenance.sessionId) ?? 0, createdAt));
    return at;
  };
  const handoffs = newest(runtime.objects.list({ repositoryId, types: ['HANDOFF'], limit: 500 }));
  const planned = newest(plans.filter((plan) => plan.status === 'active'));
  return ({ id, taskAt }) => (handoffs.get(id) ?? 0) > Math.max(taskAt ?? 0, planned.get(id) ?? 0);
}

/** Agents that are gone, had something to do and did not hand it over, the last seen first. */
function candidates(runtime: ContextRuntime, input: Question, recent: LocalSession[], plans: ContextObject[]): LocalSession[] {
  const { repositoryId, mine, nativeSessionId, stoppedAfter, only = () => true } = input;
  const isNews = (session: LocalSession): boolean => stoppedAfter === undefined || (session.endedAt !== undefined && session.endedAt > stoppedAfter);
  const isMine = (session: LocalSession): boolean => mine.includes(session.id) || (nativeSessionId !== undefined && session.nativeSessionId === nativeSessionId);
  const planning = new Set(plans.filter((plan) => plan.status === 'active').map((plan) => plan.provenance.sessionId));
  const isClosed = handedOver(runtime, repositoryId, plans);
  const running = recent.filter((session) => !isGone(session));
  return recent
    .filter((session) => session.workClosedAt === undefined && only(session) && isNews(session) && !isMine(session) && isGone(session))
    .filter((session) => (session.task !== undefined || planning.has(session.id)) && !isClosed(session) && !running.some((other) => wentOn(other, session)));
}

/** Who may have left something, with what is needed to look at it. Undefined when there is nobody. */
function whoLeft(runtime: ContextRuntime, input: Question): { left: LocalSession[]; leftovers: Leftovers } | undefined {
  const { repositoryId, now } = input;
  runtime.rawSessions.endKilled(repositoryId, now);
  const recent = runtime.rawSessions.listSeenSince(repositoryId, now - SEEN_WITHIN_MS);
  if (!recent.some((session) => session.workClosedAt === undefined && isGone(session))) return undefined;
  const plans = runtime.objects.list({ repositoryId, types: ['INTENT'], limit: 500 }).sort((a, b) => b.createdAt - a.createdAt);
  const left = candidates(runtime, input, recent, plans);
  if (left.length === 0) return undefined;
  return { left, leftovers: new Leftovers(runtime, input, recent, plans, Math.min(...left.map((session) => session.startedAt))) };
}

/** The work of agents that are gone and did not hand it over, as long as something speaks for it being unfinished. */
export function unfinishedWork(runtime: ContextRuntime, input: Question): Unfinished {
  const result: Unfinished = { works: [], more: [], earlier: [], unseen: [] };
  const who = whoLeft(runtime, input);
  if (who === undefined) return result;
  const { left, leftovers } = who;
  const telling = left.filter((session) => leftovers.isTelling(session));
  const found: UnfinishedWork[] = [];
  for (const session of [...telling, ...left.filter((one) => !telling.includes(one))]) {
    const isEnough = found.filter((work) => work.likely === 'unfinished').length >= MOST_WORKS;
    const isLeftOut = isEnough && !leftovers.isKnown(session);
    const work = isLeftOut ? undefined : leftovers.of(session);
    if (work !== undefined) found.push(work);
    else if (isLeftOut || leftovers.wasMissed(session)) result.unseen.push(session);
  }
  const works = [...found.filter((work) => work.likely === 'unfinished'), ...found.filter((work) => work.likely === 'unclear')];
  return { ...result, works: works.slice(0, MOST_WORKS), more: works.slice(MOST_WORKS), earlier: found.filter((work) => work.likely === 'finished') };
}

/**
 * All unfinished work that this file is a part of: somebody who is gone has changed it, or planned to and changed
 * others. Git is asked only about agents that can have to do with it.
 */
export function unfinishedWorkOn(runtime: ContextRuntime, input: Question, file: string): UnfinishedWork[] {
  const who = whoLeft(runtime, input);
  if (who === undefined) return [];
  const { left, leftovers } = who;
  return left
    .filter((session) => leftovers.mayHaveChanged(file, session))
    .flatMap((session) => leftovers.of(session) ?? [])
    .filter((work) => work.likely === 'unfinished' && leftovers.isPartOf(file, work));
}
