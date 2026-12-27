import type { ContextEvent } from '@context-workspace/protocol';
import { SecretFilter } from '@context-workspace/security';
import { DEFAULT_FILTER_CONFIG } from '@context-workspace/security';
import { createLogger } from '@context-workspace/shared';

const log = createLogger({ component: 'event-pipeline' });

/** Takes the secrets out of an event before it is stored, or blocks it. */
export interface PipelineResult {
  event: ContextEvent;
  action: 'allow' | 'block' | 'redact';
  reason?: string;
}

export interface EventPipelineOptions {
  secretFilter?: SecretFilter;
  /** Called when an event is blocked (for metrics/logging) */
  onBlocked?: (eventId: string, reason: string) => void;
  /** Called when an event is redacted */
  onRedacted?: (eventId: string, redactions: string[]) => void;
}

/**
 * Process an event through the security pipeline.
 * Returns the processed event and action taken.
 */
export function processEventThroughPipeline(
  event: ContextEvent,
  options: EventPipelineOptions = {},
): PipelineResult {
  const filter = options.secretFilter ?? new SecretFilter(DEFAULT_FILTER_CONFIG);

  const result = filter.filter(event);

  if (result.action === 'block') {
    log.warn('Event blocked by secret filter', {
      eventId: event.eventId,
      repositoryId: event.repositoryId,
      reason: result.reason,
    });
    options.onBlocked?.(event.eventId, result.reason);
    return { event, action: 'block', reason: result.reason };
  }

  if (result.action === 'redact') {
    log.info('Event redacted by secret filter', {
      eventId: event.eventId,
      repositoryId: event.repositoryId,
      redactions: result.redactions.join(', '),
    });
    options.onRedacted?.(event.eventId, result.redactions);
    return { event: result.event, action: 'redact' };
  }

  return { event: result.event, action: 'allow' };
}
