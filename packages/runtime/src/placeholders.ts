import type { ContextObjectsStore } from '@context-workspace/database';
import type { ContextEvent, ContextObject, ContextObjectStatus } from '@context-workspace/protocol';
import { generateId, nowMs, createLogger } from '@context-workspace/shared';

const log = createLogger({ component: 'placeholders' });

export type PlaceholderLifecycleStatus = 'candidate' | 'active' | 'confirmed' | 'resolved' | 'rejected';

export type DetectionMethod = 'explicit_marker' | 'static_signal' | 'agent_declaration';

export interface PlaceholderContextView {
  id: string;
  resource: string;
  description: string;
  status: PlaceholderLifecycleStatus;
  detectionMethod: DetectionMethod;
  intendedReplacement?: string;
  authoritative: false;
  warning: string;
}

// Regex patterns for explicit markers
const EXPLICIT_PATTERNS: { regex: RegExp; marker: string }[] = [
  { regex: /(?:\/\/|\/\*|#|<!--)\s*(?:TODO|FIXME|STUB|MOCK|PLACEHOLDER|HACK):\s*([^\n\r*]+)/i, marker: 'TODO' },
  { regex: /(?:\/\/|\/\*|#)\s*(?:TEMP|TEMPORARY|UNIMPLEMENTED):\s*([^\n\r*]+)/i, marker: 'TEMP' },
];

// Regex patterns for static/code signals
const STATIC_SIGNAL_PATTERNS: { regex: RegExp; signal: string }[] = [
  { regex: /throw new (?:Error|NotImplementedError|UnsupportedOperationException)\(['"`](?:Not implemented|TODO|stub)['"`]\)/i, signal: 'throw_not_implemented' },
  { regex: /unimplemented!\(\)/, signal: 'rust_unimplemented' },
  { regex: /raise NotImplementedError/i, signal: 'python_not_implemented' },
  { regex: /return\s+null;\s*\/\/\s*(?:stub|placeholder|temporary|mock)/i, signal: 'dummy_return' },
];

/**
 * PlaceholderManager — Manages the full placeholder lifecycle and retrieval views.
 *
 * Lifecycle:
 *   candidate → active → confirmed → resolved | rejected
 *
 * Acceptance invariant:
 *   An AI retrieving a placeholder receives its placeholder status and intended replacement
 *   rather than treating placeholder data as authoritative.
 */
export class PlaceholderManager {
  constructor(private readonly objectsStore: ContextObjectsStore) {}

  /**
   * Produce the AI retrieval view for a placeholder.
   * Explicitly presents placeholder status and intended replacement,
   * guaranteeing that the AI is warned NOT to treat placeholder data as authoritative.
   */
  formatForRetrieval(obj: ContextObject): PlaceholderContextView {
    const content = (obj.content ?? {}) as Record<string, any>;
    const status: PlaceholderLifecycleStatus = content['placeholderStatus'] ?? (obj.status as any) ?? 'active';
    const resource: string = content['resource'] ?? obj.resource ?? 'unknown';
    const description: string = content['description'] ?? 'Placeholder implementation';
    const intendedReplacement: string | undefined = content['intendedReplacement'];
    const detectionMethod: DetectionMethod = content['detectionMethod'] ?? 'agent_declaration';

    return {
      id: obj.id,
      resource,
      description,
      status,
      detectionMethod,
      ...(intendedReplacement !== undefined ? { intendedReplacement } : {}),
      authoritative: false,
      warning: `[NON-AUTHORITATIVE PLACEHOLDER] Resource '${resource}' is currently a ${status.toUpperCase()} placeholder. Intended replacement: ${intendedReplacement ?? 'Not specified'}. Do not treat existing mock/stub values as authoritative.`,
    };
  }

  /**
   * List all active / confirmed placeholders for a repository.
   */
  listActive(repositoryId: string): PlaceholderContextView[] {
    const objects = this.objectsStore.list({
      repositoryId,
      types: ['PLACEHOLDER'],
    });

    const active = objects.filter((o: ContextObject) => {
      const content = (o.content ?? {}) as Record<string, any>;
      const status = content['placeholderStatus'] ?? o.status;
      return status === 'active' || status === 'confirmed' || status === 'candidate';
    });

    return active.map((o: ContextObject) => this.formatForRetrieval(o));
  }
}
