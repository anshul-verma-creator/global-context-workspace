import { createHash, randomUUID } from 'node:crypto';

/**
 * Generate a UUID v4 string.
 * All IDs in this system are UUIDs unless specified otherwise.
 */
export function generateId(): string {
  return randomUUID();
}

/**
 * Deterministic UUID-v4-shaped id derived from a seed (sha256, first 32 hex
 * chars, version nibble forced to 4, variant nibble forced to 8/9/a/b).
 * Same seed always yields the same id, so replays are idempotent.
 */
export function derivedId(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 32);
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}
