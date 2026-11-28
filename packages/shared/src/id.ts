import { createHash, randomUUID } from 'node:crypto';

/**
 * Generate a UUID v4 string.
 * All IDs in this system are UUIDs unless specified otherwise.
 */
export function generateId(): string {
  return randomUUID();
}

/**
 * Generate a prefixed ID for easier debugging.
 * e.g. prefixedId('evt') → 'evt_<uuid>'
 */
export function prefixedId(prefix: string): string {
  return `${prefix}_${generateId()}`;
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

/**
 * Type-safe branded ID types for preventing accidental cross-domain ID usage.
 */
export type WorkspaceId = string & { readonly __brand: 'WorkspaceId' };
export type RepositoryId = string & { readonly __brand: 'RepositoryId' };
export type CapsuleId = string & { readonly __brand: 'CapsuleId' };
export type SessionId = string & { readonly __brand: 'SessionId' };
export type EventId = string & { readonly __brand: 'EventId' };
export type UserId = string & { readonly __brand: 'UserId' };
export type DeviceId = string & { readonly __brand: 'DeviceId' };
export type AgentId = string & { readonly __brand: 'AgentId' };
export type ContextObjectId = string & { readonly __brand: 'ContextObjectId' };
export type RelationId = string & { readonly __brand: 'RelationId' };
export type LeaseId = string & { readonly __brand: 'LeaseId' };
export type ChunkId = string & { readonly __brand: 'ChunkId' };

export function asWorkspaceId(id: string): WorkspaceId {
  return id as WorkspaceId;
}

export function asRepositoryId(id: string): RepositoryId {
  return id as RepositoryId;
}

export function asCapsuleId(id: string): CapsuleId {
  return id as CapsuleId;
}

export function asSessionId(id: string): SessionId {
  return id as SessionId;
}

export function asEventId(id: string): EventId {
  return id as EventId;
}

export function asUserId(id: string): UserId {
  return id as UserId;
}

export function asDeviceId(id: string): DeviceId {
  return id as DeviceId;
}

export function asAgentId(id: string): AgentId {
  return id as AgentId;
}

export function asContextObjectId(id: string): ContextObjectId {
  return id as ContextObjectId;
}

export function asLeaseId(id: string): LeaseId {
  return id as LeaseId;
}

export function asChunkId(id: string): ChunkId {
  return id as ChunkId;
}
