import { relateResources } from '@context-workspace/shared';
import type { LocalLease } from '@context-workspace/database';
import { SEVERITY_ACTION, classify } from './conflict-engine.js';
import type { ContextRuntime } from './runtime.js';

const WAITS = 'waits';

/** Another agent held a file that this one was about to change. */
export function noteWait(runtime: ContextRuntime, sessionId: string, now: number): void {
  runtime.rawSessions.mark(sessionId, WAITS, now);
}

/** Whether it had to wait since this was last asked. */
export function hadToWait(runtime: ContextRuntime, sessionId: string): boolean {
  return runtime.rawSessions.unmark(sessionId, WAITS) !== undefined;
}

/** The one rule for what stops a lease: block always, confirm unless the developer confirmed. */
export function leaseBlockers(resource: string, others: LocalLease[], confirmed: boolean): LocalLease[] {
  return others.filter((lease) => {
    const severity = classify('lease', relateResources(resource, lease.resource));
    if (severity === null) return false;
    const action = SEVERITY_ACTION[severity];
    return action === 'block' || (action === 'confirm' && !confirmed);
  });
}
