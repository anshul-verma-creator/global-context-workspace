import { SEVERITY_ACTION, classify } from '@context-workspace/runtime';
import type { ContextRuntime } from '@context-workspace/runtime';
import type { LocalLease } from '@context-workspace/database';
import { relateResources } from '@context-workspace/shared';

interface HeldLease {
  resource: string;
  expiresAt: number;
}

/**
 * Remembers which leases this session held when its previous tool call ended,
 * so a lease that lapsed while the agent was idle is reported on its next call.
 * Leases an edit hook took are left out: the agent never asked for them, and its next edit takes them again.
 */
export class LeaseWatch {
  private held = new Map<string, HeldLease>();
  private pending: string[] = [];

  constructor(
    private readonly runtime: ContextRuntime,
    private readonly repositoryId: string,
    private readonly sessionId: string,
  ) {}

  /** Call before the session's leases are touched: every remembered lease that is no longer active is lost. */
  check(now: number): void {
    const active = this.runtime.leases.listActive(this.repositoryId, now);
    const mine = new Set(active.filter((lease) => lease.sessionId === this.sessionId).map((lease) => lease.id));
    for (const [id, lost] of [...this.held]) {
      if (mine.has(id)) continue;
      this.held.delete(id);
      const others = active.filter((lease) => lease.sessionId !== this.sessionId);
      this.pending.push(this.line(lost, others));
    }
  }

  /** Call after each handler: what the session holds now is what it may later lose. */
  refresh(now: number): void {
    this.held = new Map(
      this.runtime.leases
        .listActive(this.repositoryId, now)
        .filter((lease) => lease.sessionId === this.sessionId && lease.source === 'agent')
        .map((lease) => [lease.id, { resource: lease.resource, expiresAt: lease.expiresAt }]),
    );
  }

  /** The lost-lease lines found so far, once each. */
  drain(): string[] {
    const lines = this.pending;
    this.pending = [];
    return lines;
  }

  private line(lost: HeldLease, others: LocalLease[]): string {
    const holder = others.find((lease) => {
      const severity = classify('lease', relateResources(lost.resource, lease.resource));
      if (severity === null) return false;
      const action = SEVERITY_ACTION[severity];
      return action === 'block' || action === 'confirm';
    });
    const by = holder !== undefined ? `; now held by ${holder.holderLabel}` : '';
    return `LEASE LOST: your lease on ${lost.resource} expired at ${new Date(lost.expiresAt).toISOString()}${by}. Stop editing ${lost.resource} until you hold a lease again.`;
  }
}
