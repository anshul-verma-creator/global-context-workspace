import { relateResources } from '@context-workspace/shared';
import type { LocalLease } from '@context-workspace/database';
import { SEVERITY_ACTION, classify } from './conflict-engine.js';

/** The one rule for what stops a lease: block always, confirm unless the developer confirmed. */
export function leaseBlockers(resource: string, others: LocalLease[], confirmed: boolean): LocalLease[] {
  return others.filter((lease) => {
    const severity = classify('lease', relateResources(resource, lease.resource));
    if (severity === null) return false;
    const action = SEVERITY_ACTION[severity];
    return action === 'block' || (action === 'confirm' && !confirmed);
  });
}
