import type { ContextEvent } from '@context-workspace/protocol';
import type { EventsStore } from '@context-workspace/database';
import { processEventThroughPipeline } from '@context-workspace/events';
import { createLogger } from '@context-workspace/shared';

const log = createLogger({ component: 'event-loop' });

export interface EventLoopResult {
  /** As it was stored, without secrets. */
  event: ContextEvent;
  stored: boolean;
  action: 'allow' | 'block' | 'redact' | 'duplicate';
  reason?: string;
}

/** The only way an event gets into the store: without secrets, and each one once. */
export class EventLoop {
  constructor(private readonly events: EventsStore) {}

  processEvent(event: ContextEvent): EventLoopResult {
    const { event: safe, action, reason } = processEventThroughPipeline(event);
    if (action === 'block') {
      log.warn('Event blocked', { eventId: event.eventId, reason });
      return { event, stored: false, action, ...(reason !== undefined ? { reason } : {}) };
    }
    return this.events.insertIdempotent(safe) ? { event: safe, stored: true, action } : { event: safe, stored: false, action: 'duplicate', reason: 'event ID already exists' };
  }
}
