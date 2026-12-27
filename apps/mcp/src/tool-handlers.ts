import fs from 'node:fs';
import path from 'node:path';
import {
  HandoffManager,
  PlaceholderManager,
  describeOthers,
  describeUnfinished,
  endReplaced,
  identityFromSession,
  isAbandoned,
  isGone,
  leaseBlockers,
  noteToldOfStops,
  noteWait,
  resolveResource,
  seamCheck,
  sessionsOfWork,
  stopAtUnfinished,
  taskOf,
  unfinishedWork,
} from '@context-workspace/runtime';
import type { ConflictAction, DetectedConflict, Unfinished, WriteResult } from '@context-workspace/runtime';
import { LEASE_DEFAULT_TTL_MS } from '@context-workspace/database';
import type { LocalLease, LocalSession } from '@context-workspace/database';
import type { ActiveConflict } from '@context-workspace/context-compiler';
import type { ContextObject, ContextObjectType } from '@context-workspace/protocol';
import { DEFAULT_FILTER_CONFIG, SecretFilter } from '@context-workspace/security';
import { oneLine, parseResource, relateResources } from '@context-workspace/shared';
import type { LocalAgentContext } from './local-agent-context.js';
import { claimedResources } from './notices.js';

export interface ToolResult {
  text: string;
  isError?: boolean;
}

export type ToolHandler = (
  ctx: LocalAgentContext,
  args: Record<string, unknown>,
  now: number,
) => ToolResult | Promise<ToolResult>;

const secretFilter = new SecretFilter(DEFAULT_FILTER_CONFIG);

const RESOLVABLE_TYPES: ContextObjectType[] = ['PLACEHOLDER', 'QUESTION', 'INTENT', 'TASK'];

const ACTION_PREFIX: Record<ConflictAction, string> = {
  block: 'BLOCKED',
  confirm: 'CONFIRM',
  warn: 'WARNING',
  allow: 'NOTE',
};

// ---------------------------------------------------------------- argument helpers

function str(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' ? value : undefined;
}

function num(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === 'number' ? value : undefined;
}

function strings(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

/** Throws ValidationError for an empty path; the server reports that as an argument error. */
function resourcePath(ctx: LocalAgentContext, value: string): string {
  return resolveResource(value, ctx.repo.rootPath);
}

function resourcePaths(ctx: LocalAgentContext, values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => resourcePath(ctx, value)))];
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------- writing

type StoredWrite = Extract<WriteResult, { ok: true }>;

/** Either the stored write, or the error result that replaces the tool's answer. */
function stored(result: WriteResult): StoredWrite | ToolResult {
  return result.ok ? result : { isError: true, text: `Not stored: ${result.detail}` };
}

function isFailure(result: StoredWrite | ToolResult): result is ToolResult {
  return 'text' in result;
}

function redactionNote(write: StoredWrite): string {
  return write.redacted ? '\nA secret was redacted before storing.' : '';
}

function createdId(write: StoredWrite): string {
  return write.objects[0]?.id ?? write.event.eventId;
}

function conflictLines(conflicts: DetectedConflict[]): string[] {
  return conflicts.map((c) => `${ACTION_PREFIX[c.action]}: ${c.message}`);
}

// ---------------------------------------------------------------- report_*

/** The plans of a session that are still open, also those without files. */
function openPlans(ctx: LocalAgentContext, sessionId: string): ContextObject[] {
  return ctx.runtime.objects
    .list({ repositoryId: ctx.repo.repositoryId, types: ['INTENT'], statuses: ['active'], limit: 500 })
    .filter((object) => object.provenance.sessionId === sessionId);
}

/** A new plan for all the files of an older one replaces it. */
function closeReplaced(ctx: LocalAgentContext, resources: string[], newId: string): void {
  for (const { id, content } of openPlans(ctx, ctx.identity.sessionId)) {
    const planned = content.kind === 'intent' ? content.resources ?? [] : [];
    if (id !== newId && planned.length > 0 && planned.every((resource) => resources.includes(resource))) resolveObject(ctx, id);
  }
}

const reportIntent: ToolHandler = (ctx, args, now) => {
  const description = str(args, 'intent') ?? '';
  const resources = resourcePaths(ctx, strings(args, 'targetResources'));
  const write = stored(
    ctx.writer.write('intent.declared', {
      kind: 'intent.declared',
      description,
      ...(resources.length > 0 ? { resources } : {}),
    }),
  );
  if (isFailure(write)) return write;
  closeReplaced(ctx, resources, createdId(write));
  ctx.runtime.rawSessions.reopenWork(ctx.identity.sessionId, now);
  const task = taskOf(description);
  if (task !== undefined && ctx.runtime.rawSessions.getById(ctx.identity.sessionId)?.task === undefined) {
    ctx.runtime.rawSessions.setTask(ctx.identity.sessionId, task, now);
  }

  const lines = [
    `Intent recorded [${createdId(write)}]`,
    ...conflictLines(ctx.conflicts.evaluate(ctx.repo.repositoryId, ctx.identity.sessionId, resources, now)),
  ];
  if (resources.length > 0) lines.push('Take a lease with context_lease before editing.');
  return { text: lines.join('\n') + redactionNote(write) };
};

const reportDecision: ToolHandler = (ctx, args) => {
  const resources = resourcePaths(ctx, strings(args, 'resources'));
  const rationale = str(args, 'rationale');
  const replacedId = str(args, 'supersedesId')?.trim() ?? '';
  const replaced = replacedId === '' ? undefined : ownObject(ctx, replacedId);
  // Recorded anyway, the old decision would stay in force next to the new one, and nobody would notice.
  if (replacedId !== '' && replaced?.content.kind !== 'decision') {
    return {
      isError: true,
      text: `Not recorded: there is no decision [${oneLine(replacedId, 100)}] to replace. Pass the id a decision is listed with, or leave supersedesId out.`,
    };
  }
  const requiresConfirmation = args['requiresConfirmation'];
  const write = stored(
    ctx.writer.write('decision.declared', {
      kind: 'decision.declared',
      description: str(args, 'decision') ?? '',
      ...(rationale !== undefined ? { rationale } : {}),
      ...(resources.length > 0 ? { resources } : {}),
      ...(replaced !== undefined ? { supersedesId: replaced.id } : {}),
      ...(typeof requiresConfirmation === 'boolean' ? { requiresConfirmation } : {}),
    }),
  );
  if (isFailure(write)) return write;
  const replaces = replaced?.content.kind === 'decision' ? `\nIt replaces [${replaced.id}]: ${oneLine(replaced.content.description, 200)}` : '';
  return { text: `Decision recorded [${createdId(write)}]${redactionNote(write)}${replaces}` };
};

const reportQuestion: ToolHandler = (ctx, args) => {
  const context = str(args, 'context');
  const blocking = args['blocking'];
  const write = stored(
    ctx.writer.write('question.declared', {
      kind: 'question.declared',
      question: str(args, 'question') ?? '',
      ...(context !== undefined ? { context } : {}),
      ...(typeof blocking === 'boolean' ? { blocking } : {}),
    }),
  );
  if (isFailure(write)) return write;
  return { text: `Question recorded [${createdId(write)}]${redactionNote(write)}` };
};

const reportPlaceholder: ToolHandler = (ctx, args) => {
  const intendedReplacement = str(args, 'intendedReplacement');
  const write = stored(
    ctx.writer.write('placeholder.declared', {
      kind: 'placeholder.declared',
      resource: resourcePath(ctx, str(args, 'resource') ?? ''),
      description: str(args, 'description') ?? '',
      ...(intendedReplacement !== undefined ? { intendedReplacement } : {}),
      detectionMethod: 'agent_declaration',
    }),
  );
  if (isFailure(write)) return write;
  const object = write.objects[0];
  if (object === undefined) return { text: `Registered ID: ${write.event.eventId}${redactionNote(write)}` };
  const view = new PlaceholderManager(ctx.runtime.objects).formatForRetrieval(object);
  return { text: `${view.warning}\nRegistered ID: ${object.id}${redactionNote(write)}` };
};

// ---------------------------------------------------------------- leases

function denial(found: DetectedConflict[], confirmed: boolean): ToolResult | undefined {
  const blocking = found.find((c) => c.action === 'block');
  if (blocking !== undefined) {
    const until = blocking.claim.expiresAt;
    return {
      isError: true,
      text: `BLOCKED: ${blocking.message}. Do not edit this file; coordinate or wait until ${until !== undefined ? iso(until) : 'the lease expires'}.`,
    };
  }
  const confirm = found.find((c) => c.action === 'confirm');
  if (confirm !== undefined && !confirmed) {
    return {
      isError: true,
      text: `CONFIRM: ${confirm.message}. Ask the developer, then retry with confirmed: true.`,
    };
  }
  return undefined;
}

function leaseEvent(
  ctx: LocalAgentContext,
  lease: { id: string; resource: string },
  operation: 'acquired' | 'released' | 'conflict',
  conflictingOwnerId?: string,
): void {
  ctx.writer.write(`lease.${operation}`, {
    kind: 'lease',
    leaseId: lease.id,
    resource: lease.resource,
    scope: 'resource',
    operation,
    ...(conflictingOwnerId !== undefined ? { conflictingOwnerId } : {}),
  });
}

function myLeases(ctx: LocalAgentContext, now: number): LocalLease[] {
  return ctx.runtime.leases
    .listActive(ctx.repo.repositoryId, now)
    .filter((lease) => lease.sessionId === ctx.identity.sessionId);
}

const blockedText = Symbol('blocked text');

/** The text with secrets redacted, or blockedText when it must not be stored at all. */
function filterSecrets(text: string | undefined): string | undefined | typeof blockedText {
  if (text === undefined) return undefined;
  const result = secretFilter.filterContent(text);
  return result.blocked ? blockedText : result.redacted;
}

/** An agent that does not use these tools may have changed the file after this one read it. */
const FRESH_MS = 10 * 60_000;

function freshChange(ctx: LocalAgentContext, resource: string, now: number): string[] {
  const file = path.join(ctx.repo.rootPath, parseResource(resource).path);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (stat?.isFile() !== true || stat.mtimeMs > now || now - stat.mtimeMs > FRESH_MS) return [];
  const seconds = Math.round((now - stat.mtimeMs) / 1000);
  const ago = seconds < 120 ? `${String(seconds)} seconds` : `${String(Math.round(seconds / 60))} minutes`;
  return [`This file changed ${ago} ago. If you read it before that, read it again before you edit it.`];
}

function acquireLease(ctx: LocalAgentContext, args: Record<string, unknown>, now: number): ToolResult {
  const rawResource = str(args, 'resource');
  if (rawResource === undefined || rawResource === '') {
    return { isError: true, text: 'Invalid arguments: resource is required to acquire a lease' };
  }
  const resource = resourcePath(ctx, rawResource);
  const confirmed = args['confirmed'] === true;
  const { repositoryId } = ctx.repo;
  const sessionId = ctx.identity.sessionId;

  // The reason is shown to every agent by context_conflicts, so it gets the same secret filter as events.
  const reason = filterSecrets(str(args, 'reason'));
  if (reason === blockedText) return { isError: true, text: 'Not stored: the lease reason contains a secret' };

  const found = ctx.conflicts.evaluate(repositoryId, sessionId, [resource], now);
  const refused = denial(found, confirmed);
  if (refused !== undefined) {
    noteWait(ctx.runtime, sessionId, now);
    return refused;
  }

  const isMine = myLeases(ctx, now).some((lease) => relateResources(resource, lease.resource) === 'same');
  const stop = isMine ? undefined : stopAtUnfinished(ctx.runtime, { repositoryId, mine: [sessionId], folder: ctx.repo.rootPath, now }, resource);
  if (stop !== undefined) return { isError: true, text: stop };

  const attempt = ctx.runtime.leases.acquire(
    {
      repositoryId,
      resource,
      sessionId,
      agentId: ctx.identity.agentId,
      holderLabel: ctx.identity.label,
      ...(reason !== undefined ? { reason } : {}),
      ...(ctx.identity.branch !== undefined ? { branch: ctx.identity.branch } : {}),
      ttlMs: num(args, 'ttlMs') ?? LEASE_DEFAULT_TTL_MS,
      now,
    },
    (others) => leaseBlockers(resource, others, confirmed),
  );

  if (!attempt.granted) {
    // Someone took a conflicting lease between the evaluation and the transaction.
    const again = denial(ctx.conflicts.evaluate(repositoryId, sessionId, [resource], now), confirmed);
    if (again !== undefined) return again;
    const blocker = attempt.blockers[0];
    return {
      isError: true,
      text: `BLOCKED: ${blocker?.holderLabel ?? 'another agent'} holds a lease on ${blocker?.resource ?? resource}. Do not edit this file; coordinate or wait until ${blocker !== undefined ? iso(blocker.expiresAt) : 'the lease expires'}.`,
    };
  }

  const { lease } = attempt;
  if (!attempt.renewed) {
    leaseEvent(ctx, lease, 'acquired');
    const overConfirm = found.find((c) => c.action === 'confirm');
    if (overConfirm !== undefined) leaseEvent(ctx, lease, 'conflict', overConfirm.claim.sessionId);
  }

  const notes = conflictLines(found.filter((c) => c.action === 'warn' || c.action === 'allow'));
  const fresh = attempt.renewed ? [] : freshChange(ctx, lease.resource, now);
  return { text: [`Lease acquired on '${lease.resource}' until ${iso(lease.expiresAt)}`, ...fresh, ...notes].join('\n') };
}

function releaseLeases(ctx: LocalAgentContext, args: Record<string, unknown>, now: number): ToolResult {
  const rawResource = str(args, 'resource');
  const resource = rawResource !== undefined && rawResource !== '' ? resourcePath(ctx, rawResource) : undefined;
  const released = ctx.runtime.leases.release(ctx.repo.repositoryId, ctx.identity.sessionId, now, resource);
  for (const lease of released) leaseEvent(ctx, lease, 'released');
  return { text: `Released ${String(released.length)} lease(s)` };
}

function checkLease(ctx: LocalAgentContext, args: Record<string, unknown>, now: number): ToolResult {
  const rawResource = str(args, 'resource');
  if (rawResource === undefined || rawResource === '') {
    return { isError: true, text: 'Invalid arguments: resource is required to check a lease' };
  }
  const resource = resourcePath(ctx, rawResource);

  const own = myLeases(ctx, now).find((lease) => relateResources(resource, lease.resource) === 'same');
  if (own !== undefined) return { text: `Held: you hold a lease on ${own.resource} until ${iso(own.expiresAt)}` };

  const held = ctx.conflicts
    .evaluate(ctx.repo.repositoryId, ctx.identity.sessionId, [resource], now)
    .find((c) => c.claim.kind === 'lease' && (c.action === 'block' || c.action === 'confirm'));
  return { text: held !== undefined ? `Held: ${held.message}` : `Free: '${resource}'` };
}

function renewLeases(ctx: LocalAgentContext, now: number): ToolResult {
  const count = ctx.runtime.leases.touchSession(ctx.repo.repositoryId, ctx.identity.sessionId, now);
  const asked = myLeases(ctx, now).filter((lease) => lease.source === 'agent');
  const latest = Math.max(0, ...asked.map((lease) => lease.expiresAt));
  return {
    text: count === 0 ? 'Renewed 0 lease(s)' : `Renewed ${String(count)} lease(s) until ${iso(latest)}`,
  };
}

const lease: ToolHandler = (ctx, args, now) => {
  switch (str(args, 'action')) {
    case 'acquire':
      return acquireLease(ctx, args, now);
    case 'release':
      return releaseLeases(ctx, args, now);
    case 'check':
      return checkLease(ctx, args, now);
    case 'renew':
      return renewLeases(ctx, now);
    default:
      return { isError: true, text: 'Invalid arguments: action is required' };
  }
};

// ---------------------------------------------------------------- reading

const conflictsTool: ToolHandler = (ctx, args, now) => {
  const { repositoryId } = ctx.repo;
  const sessionId = ctx.identity.sessionId;
  const rawResource = str(args, 'resource');
  const resource = rawResource !== undefined && rawResource !== '' ? resourcePath(ctx, rawResource) : undefined;

  const overlaps = (theirs: string): boolean => resource === undefined || relateResources(resource, theirs) !== 'none';

  const claims = ctx.conflicts.claims(repositoryId, now).filter((claim) => overlaps(claim.resource));
  const between = ctx.conflicts
    .between(repositoryId, now)
    .filter((pair) => overlaps(pair.a.resource) || overlaps(pair.b.resource));
  const mine = ctx.conflicts.evaluate(
    repositoryId,
    sessionId,
    resource !== undefined ? [resource] : claimedResources(ctx.conflicts, repositoryId, sessionId, now),
    now,
  );

  return {
    text: JSON.stringify(
      {
        repositoryId,
        mine,
        between,
        activeLeases: claims.filter((claim) => claim.kind === 'lease'),
        liveIntents: claims.filter((claim) => claim.kind === 'intent'),
      },
      null,
      2,
    ),
  };
};

/** Some clients show the instructions of a server to nobody, so the first answer an agent gets has the essentials. */
const WORKING_TOGETHER = [
  'How to work with them:',
  '- Never make a second version of something another agent is building. Use its code, or work on your other parts until it is there.',
  '- When you need finished files from its copy of the project, copy them with a command. Do not write them again.',
  '- Before you edit a file, call context_lease (action acquire). BLOCKED means: do not edit that file.',
  '- Announce the files you will change with context_report_intent, and what others need to know, such as names and types, with context_report_decision.',
  '- When you are done, call context_handoff.',
];
/** Below this there is room for the shared context only. */
const ROOM_FOR_RULES = 1000;

function leftByOthers(ctx: LocalAgentContext, now: number): Unfinished {
  const { repositoryId, rootPath } = ctx.repo;
  return unfinishedWork(ctx.runtime, { repositoryId, mine: [ctx.identity.sessionId], folder: rootPath, now });
}

/** Who else is at work, on what, what was left midway, and how to work with them. */
function atWork(ctx: LocalAgentContext, task: string | undefined, tokenBudget: number, now: number): string {
  const { repositoryId, rootPath } = ctx.repo;
  endReplaced(ctx.runtime, repositoryId, now);
  const others = describeOthers(ctx.runtime, { repositoryId, mine: [ctx.identity.sessionId], folder: rootPath, now });
  // Half of the budget, at about four characters for a token.
  const found = leftByOthers(ctx, now);
  const unfinished = describeUnfinished(found, now, tokenBudget * 2);
  ctx.notices.tasksShown(now);
  noteToldOfStops(ctx.runtime, [ctx.identity.sessionId], found, now);
  const alone = `No other agent is at work on this project now${found.works.length > 0 ? ', but there is unfinished work, see below' : ''}.`;
  return [
    `You are ${ctx.identity.label}.`,
    ...(others.length > 0 ? ['Other agents at work on this project now:', ...others] : [`${alone} One may start at any time: later answers will tell you.`]),
    ...unfinished,
    ...(task !== undefined ? [`They are told that you are working on: ${task}`] : []),
    ...WORKING_TOGETHER,
  ].join('\n');
}

const current: ToolHandler = async (ctx, args, now) => {
  const { repositoryId } = ctx.repo;
  const sessionId = ctx.identity.sessionId;
  const rawResource = str(args, 'resource');
  const resource = rawResource !== undefined && rawResource !== '' ? resourcePath(ctx, rawResource) : undefined;
  const task = str(args, 'task');
  const tokenBudget = num(args, 'tokenBudget') ?? 2000;

  const announced = taskOf(task ?? '');
  if (announced !== undefined) ctx.runtime.rawSessions.setTask(sessionId, announced, now);
  const head = tokenBudget < ROOM_FOR_RULES ? '' : `${atWork(ctx, announced, tokenBudget, now)}\n\n`;
  const room = tokenBudget - Math.ceil(head.length / 4);

  const mine = claimedResources(ctx.conflicts, repositoryId, sessionId, now);
  const evaluated = ctx.conflicts.evaluate(
    repositoryId,
    sessionId,
    [...new Set([...(resource !== undefined ? [resource] : []), ...mine])],
    now,
  );
  const conflicts: ActiveConflict[] = evaluated.map((c) => ({
    resource: c.myResource,
    severity: c.severity,
    agentId: c.claim.holderLabel,
    message: c.message,
  }));

  const required: ContextObject[] = [];
  if (resource !== undefined) {
    const ids = new Set<string>();
    for (const claim of ctx.conflicts.claims(repositoryId, now)) {
      if (claim.kind !== 'intent' || claim.sessionId === sessionId) continue;
      if (relateResources(resource, claim.resource) === 'none' || ids.has(claim.id)) continue;
      ids.add(claim.id);
      const obj = ctx.runtime.objects.getById(claim.id);
      if (obj?.repositoryId === repositoryId) required.push(obj);
    }
  }

  // Related objects are retrieved whatever became of them. The plan of an agent that is gone is told in the opening.
  const isWanted = (object: ContextObject): boolean =>
    object.type !== 'INTENT' || (object.status === 'active' && (head === '' || !isAbandoned(ctx.runtime, object)));

  const session = ctx.runtime.rawSessions.requireById(sessionId);
  const compiled = await ctx.runtime.context.assemble(
    session,
    {
      repositoryId,
      capsuleId: ctx.capsuleId,
      now,
      maxTokens: room,
      ...(task !== undefined ? { task } : {}),
      ...(resource !== undefined ? { resources: [resource] } : {}),
    },
    { maxTokens: room, conflicts, required, select: (candidates) => candidates.filter(({ object }) => isWanted(object)) },
  );
  const empty = compiled.includedObjectIds.length === 0 && compiled.omittedCount === 0 && conflicts.length === 0;
  return { text: `${head}${empty ? 'Nothing is recorded about this project yet.' : compiled.serialized}` };
};

const search: ToolHandler = (ctx, args) => {
  const query = str(args, 'query') ?? '';
  const limit = num(args, 'limit') ?? 10;
  const types = (strings(args, 'types') ?? []).map((t) => t.toUpperCase());

  // Over-fetch, then filter by type, so a type filter does not starve the result (LE-21).
  const found = ctx.runtime.objects.searchFts(ctx.repo.repositoryId, query, limit * 5);
  const results = (types.length > 0 ? found.filter((o) => types.includes(o.type)) : found).slice(0, limit);

  return {
    text: JSON.stringify(
      {
        count: results.length,
        results: results.map((o) => ({
          id: o.id,
          type: o.type,
          status: o.status,
          resource: o.resource,
          by: o.provenance.description,
          content: o.content,
          relations: ctx.runtime.relations.listAll(o.id),
        })),
      },
      null,
      2,
    ),
  };
};

/** The shared context names every object by the first eight characters of its id, in brackets. */
const SHOWN_ID = /^\[?([0-9a-f-]{8,})\]?$/i;

/** An object of this repository, or undefined: other repositories' objects are not revealed. */
function ownObject(ctx: LocalAgentContext, id: string): ContextObject | undefined {
  const { repositoryId } = ctx.repo;
  const exact = ctx.runtime.objects.getById(id);
  if (exact !== undefined) return exact.repositoryId === repositoryId ? exact : undefined;
  const shown = SHOWN_ID.exec(id.trim())?.[1];
  return shown === undefined ? undefined : ctx.runtime.objects.findByIdStart(repositoryId, shown.toLowerCase());
}

const get: ToolHandler = (ctx, args) => {
  const id = str(args, 'id') ?? '';
  const obj = ownObject(ctx, id);
  if (obj === undefined) return { isError: true, text: `Context object not found: ${id}` };
  return { text: JSON.stringify({ ...obj, relations: ctx.runtime.relations.listAll(obj.id) }, null, 2) };
};

// ---------------------------------------------------------------- handoff and resolve

/** HandoffManager reads snake_case fields; events project camelCase ones. */
export function formatHandoff(handoffs: HandoffManager, obj: ContextObject): string {
  const content = obj.content;
  if (content.kind !== 'handoff') return handoffs.formatCompactHandoff(obj);
  const adapted = {
    ...content,
    ...(content.nextStep !== undefined ? { next_step: content.nextStep } : {}),
    ...(content.knownIssues !== undefined ? { known_issues: content.knownIssues } : {}),
  } as unknown as ContextObject['content'];
  return handoffs.formatCompactHandoff({ ...obj, content: adapted });
}

/** True when the resolution was stored. */
function resolveObject(ctx: LocalAgentContext, id: string, resolution?: string): boolean {
  return ctx.writer.write('context.resolved', { kind: 'context.resolved', objectId: id, ...(resolution !== undefined ? { resolution } : {}) }).ok;
}

/** Closes the work of the session and of those it went on from, with their plans. Returns how many plans stayed open. */
function closeWork(ctx: LocalAgentContext, session: LocalSession, now: number, resolution?: string): number {
  let unclosed = 0;
  for (const { id } of sessionsOfWork(ctx.runtime, ctx.repo.repositoryId, session, now)) {
    for (const plan of openPlans(ctx, id)) if (!resolveObject(ctx, plan.id, resolution)) unclosed += 1;
    ctx.runtime.rawSessions.closeWork(id, now);
  }
  return unclosed;
}

/** An agent that has just finished what another one left is the only one who knows that it is finished. */
function reminder(ctx: LocalAgentContext, now: number): string {
  const { works } = leftByOthers(ctx, now);
  if (works.length === 0) return '';
  const lines = works.map(({ session, plan }) => {
    const doing = oneLine(session.task ?? plan?.text ?? '', 200);
    return `- ${identityFromSession(session).label}: ${doing} (id ${session.id})`;
  });
  return ['\nSTILL LISTED AS UNFINISHED, from agents that are gone:', ...lines, 'If your work covered one of these, close it now: context_resolve with its id.'].join('\n');
}

const handoff: ToolHandler = (ctx, args, now) => {
  const handoffs = new HandoffManager(ctx.runtime.objects);
  const { repositoryId } = ctx.repo;
  const sessionId = ctx.identity.sessionId;

  if (str(args, 'action') !== 'create') {
    const latest = handoffs.getLatestHandoff(repositoryId);
    return { text: latest === undefined ? 'No active handoff found for this repository.' : formatHandoff(handoffs, latest) };
  }

  const completed = strings(args, 'completed');
  const remaining = strings(args, 'remaining');
  const blockers = strings(args, 'blockers');
  const knownIssues = strings(args, 'known_issues');
  const nextStep = str(args, 'next_step');
  const write = stored(
    ctx.writer.write('handoff.created', {
      kind: 'handoff.created',
      summary: str(args, 'summary') ?? `Handoff from ${ctx.identity.label}`,
      ...(completed !== undefined ? { completed } : {}),
      ...(remaining !== undefined ? { remaining } : {}),
      ...(nextStep !== undefined ? { nextStep } : {}),
      ...(blockers !== undefined ? { blockers } : {}),
      ...(knownIssues !== undefined ? { knownIssues } : {}),
    }),
  );
  if (isFailure(write)) return write;

  // Before the work is closed: a new piece of work would begin after it.
  const seam = seamCheck(ctx.runtime, { repositoryId, mine: [sessionId], folder: ctx.repo.rootPath, now });
  // Only after the handoff is stored: resolve my live intents and free my leases.
  const unclosed = closeWork(ctx, ctx.runtime.rawSessions.requireById(sessionId), now);
  const released = ctx.runtime.leases.release(repositoryId, sessionId, now);
  for (const lease of released) leaseEvent(ctx, lease, 'released');
  ctx.runtime.rawSessions.noteTurn(sessionId, 'ended', now);
  // Without this line an agent believes it still holds the file and edits it unchecked.
  const freed =
    released.length > 0
      ? `\nLEASES RELEASED: ${released.map((lease) => lease.resource).join(', ')}. You no longer hold them; take a lease again with context_lease before editing.`
      : '';

  const object = write.objects[0];
  const compact = object !== undefined ? formatHandoff(handoffs, object) : '';
  const warning = unclosed > 0 ? `\nWARNING: ${String(unclosed)} intent(s) could not be closed` : '';
  return { text: `Handoff created [${createdId(write)}]\n${compact}${redactionNote(write)}${freed}${warning}${reminder(ctx, now)}${seam === '' ? '' : `\n\n${seam}`}` };
};

/** The id that unfinished work is listed under is the one of its session. */
function resolveWork(ctx: LocalAgentContext, session: LocalSession, resolution: string | undefined, now: number): ToolResult {
  const { label } = identityFromSession(session);
  if (session.id === ctx.identity.sessionId) {
    return { isError: true, text: `Cannot resolve [${session.id}]: this is your own work. Hand it over with context_handoff.` };
  }
  if (!isGone(session)) {
    return { isError: true, text: `Cannot resolve [${session.id}]: ${label} may still be running, and only it can hand over its work.` };
  }
  if (session.workClosedAt !== undefined) return { text: `The work of ${label} [${session.id}] was closed before.` };
  const how = filterSecrets(resolution);
  if (how === blockedText) return { isError: true, text: 'Not stored: the resolution contains a secret' };
  const plans = openPlans(ctx, session.id).length;
  const unclosed = closeWork(ctx, session, now, how);
  const warning = unclosed > 0 ? `\nWARNING: ${String(unclosed)} plan(s) could not be closed` : '';
  return {
    text: `Closed the unfinished work of ${label} [${session.id}], with ${String(plans)} open plan(s). It is no longer listed. No file was changed.${warning}`,
  };
}

/** A session of this repository, or undefined. */
function ownSession(ctx: LocalAgentContext, id: string): LocalSession | undefined {
  const session = ctx.runtime.rawSessions.getById(id);
  if (session === undefined) return undefined;
  return ctx.runtime.capsules.getById(session.capsuleId)?.repositoryId === ctx.repo.repositoryId ? session : undefined;
}

const resolve: ToolHandler = (ctx, args, now) => {
  const id = str(args, 'id') ?? '';
  const obj = ownObject(ctx, id);
  const session = obj === undefined ? ownSession(ctx, id) : undefined;
  if (session !== undefined) return resolveWork(ctx, session, str(args, 'resolution'), now);
  if (obj === undefined) return { isError: true, text: `Cannot resolve [${id}]: no such object in this repository` };
  if (!RESOLVABLE_TYPES.includes(obj.type)) {
    return {
      isError: true,
      text: `Cannot resolve [${id}]: ${obj.type} objects cannot be resolved (only ${RESOLVABLE_TYPES.join(', ')})`,
    };
  }
  const resolution = str(args, 'resolution');
  const write = stored(
    ctx.writer.write('context.resolved', {
      kind: 'context.resolved',
      objectId: obj.id,
      ...(resolution !== undefined ? { resolution } : {}),
    }),
  );
  if (isFailure(write)) return write;
  return { text: `Resolved [${obj.id}]${redactionNote(write)}` };
};

/** Keyed by canonical tool name. */
export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  context_search: search,
  context_get: get,
  context_current: current,
  context_handoff: handoff,
  context_report_decision: reportDecision,
  context_report_intent: reportIntent,
  context_report_placeholder: reportPlaceholder,
  context_report_question: reportQuestion,
  context_conflicts: conflictsTool,
  context_lease: lease,
  context_resolve: resolve,
};
