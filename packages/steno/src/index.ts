/**
 * Context Steno — compact serialization for AI context.
 *
 * - Canonical storage is structured context, NOT Steno.
 * - Steno is a derived transport representation.
 * - Optimize tokens, not characters.
 * - Natural language is retained for semantic meaning.
 * - Avoid invented rare codes.
 */

export * from './grammar.js';
export * from './serializer.js';
export * from './token-estimator.js';
