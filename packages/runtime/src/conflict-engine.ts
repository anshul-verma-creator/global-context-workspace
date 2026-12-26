import { normalizeResource, relateResources } from '@context-workspace/shared';
import type { ResourceRelation } from '@context-workspace/shared';
import type { ContextObjectsStore, LeasesStore } from '@context-workspace/database';

export type ConflictSeverity = 'low' | 'medium' | 'high' | 'critical';
export type ConflictAction = 'allow' | 'warn' | 'confirm' | 'block';

/** Architecture §12. */
export const SEVERITY_ACTION: Record<ConflictSeverity, ConflictAction> = {
  low: 'allow',
  medium: 'warn',
  high: 'confirm',
  critical: 'block',
};

export interface Claim {
  kind: 'lease' | 'intent';
  id: string;
  resource: string;
  sessionId: string;
  holderLabel: string;
  branch?: string;
  since: number;
  expiresAt?: number;
  description?: string;
}

export interface DetectedConflict {
  severity: ConflictSeverity;
  action: ConflictAction;
  myResource: string;
  claim: Claim;
  relation: ResourceRelation;
  message: string;
}

const SEVERITY_RANK: Record<ConflictSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** The rule table (D10). */
export function classify(kind: Claim['kind'], relation: ResourceRelation): ConflictSeverity | null {
  if (kind === 'lease') {
    switch (relation) {
      case 'same':
        return 'critical';
      case 'ancestor':
      case 'descendant':
        return 'high';
      case 'sibling-symbol':
        return 'low';
      default:
        return null;
    }
  }
  switch (relation) {
    case 'same':
      return 'medium';
    case 'ancestor':
    case 'descendant':
      return 'low';
    default:
      return null;
  }
}

function describeConflict(claim: Claim): string {
  const base =
    claim.kind === 'lease'
      ? `${claim.holderLabel} holds a lease on ${claim.resource}`
      : `${claim.holderLabel} intends to change ${claim.resource}: ${claim.description ?? ''}`;
  return claim.branch !== undefined ? `${base} (branch ${claim.branch})` : base;
}

export class ConflictEngine {
  /** `planHolder` tells which session carries out the plans of a session now. Without one they claim nothing. */
  constructor(
    private readonly leases: LeasesStore,
    private readonly objects: ContextObjectsStore,
    private readonly planHolder: (sessionId: string) => string | undefined = (sessionId) => sessionId,
  ) {}

  /** Every live claim in the repository, from all sessions. */
  claims(repositoryId: string, now: number): Claim[] {
    const out: Claim[] = [];

    for (const lease of this.leases.listActive(repositoryId, now)) {
      out.push({
        kind: 'lease',
        id: lease.id,
        resource: lease.resource,
        sessionId: lease.sessionId,
        holderLabel: lease.holderLabel,
        ...(lease.branch !== undefined ? { branch: lease.branch } : {}),
        since: lease.grantedAt,
        expiresAt: lease.expiresAt,
        ...(lease.reason !== undefined ? { description: lease.reason } : {}),
      });
    }

    const intents = this.objects.list({
      repositoryId,
      types: ['INTENT'],
      statuses: ['active'],
      limit: 500,
    });
    // An agent that announces a new plan for a file does not follow its older one for it any more.
    const planned = new Set<string>();
    const holders = new Map<string, string | undefined>();
    const holderOf = (sessionId: string): string | undefined => {
      if (!holders.has(sessionId)) holders.set(sessionId, this.planHolder(sessionId));
      return holders.get(sessionId);
    };
    for (const obj of [...intents].sort((a, b) => b.createdAt - a.createdAt)) {
      if (obj.validUntil === undefined || obj.validUntil <= now) continue;
      if (obj.content.kind !== 'intent') continue;
      const { description, resources } = obj.content;
      const sessionId = holderOf(obj.provenance.sessionId ?? obj.id);
      if (sessionId === undefined) continue;
      for (const raw of resources ?? []) {
        let resource: string;
        try {
          resource = normalizeResource(raw);
        } catch {
          continue;
        }
        if (planned.has(`${sessionId} ${resource}`)) continue;
        planned.add(`${sessionId} ${resource}`);
        out.push({
          kind: 'intent',
          id: obj.id,
          resource,
          sessionId,
          holderLabel: obj.provenance.description ?? 'unknown agent',
          since: obj.createdAt,
          expiresAt: obj.validUntil,
          description,
        });
      }
    }
    return out;
  }

  /** Claims by other sessions that conflict with the (already normalised) resources of `mySessionId`. */
  evaluate(repositoryId: string, mySessionId: string, resources: string[], now: number): DetectedConflict[] {
    const others = this.claims(repositoryId, now).filter((c) => c.sessionId !== mySessionId);
    const found: DetectedConflict[] = [];
    for (const myResource of resources) {
      for (const claim of others) {
        const relation = relateResources(myResource, claim.resource);
        const severity = classify(claim.kind, relation);
        if (severity === null) continue;
        found.push({
          severity,
          action: SEVERITY_ACTION[severity],
          myResource,
          claim,
          relation,
          message: describeConflict(claim),
        });
      }
    }
    return found.sort(
      (x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity] || x.claim.since - y.claim.since,
    );
  }

  /** Conflicting pairs among claims held by two different sessions, each unordered pair once. */
  between(
    repositoryId: string,
    now: number,
  ): { a: Claim; b: Claim; severity: ConflictSeverity; relation: ResourceRelation }[] {
    const claims = this.claims(repositoryId, now);
    const out: { a: Claim; b: Claim; severity: ConflictSeverity; relation: ResourceRelation }[] = [];
    for (let i = 0; i < claims.length; i++) {
      for (let j = i + 1; j < claims.length; j++) {
        const a = claims[i];
        const b = claims[j];
        if (a === undefined || b === undefined || a.sessionId === b.sessionId) continue;
        const relation = relateResources(a.resource, b.resource);
        const kind = a.kind === 'lease' || b.kind === 'lease' ? 'lease' : 'intent';
        const severity = classify(kind, relation);
        if (severity === null) continue;
        out.push({ a, b, severity, relation });
      }
    }
    return out;
  }
}
