/**
 * Protocol package — all wire types, event definitions, and validation.
 * What is written down, by whom, and what is made of it.
 *
 * Protocol version: 1 (incremented on breaking schema changes)
 */

export * from './event-types.js';
export * from './context-event.js';
export * from './context-object.js';

export const PROTOCOL_VERSION = 1 as const;
