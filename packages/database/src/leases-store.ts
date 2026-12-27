import type Database from 'better-sqlite3';
import { generateId, resourceKey } from '@context-workspace/shared';

export const LEASE_DEFAULT_TTL_MS = 900_000; // 15 min (D9)
export const LEASE_MAX_TTL_MS = 3_600_000; // 60 min
export const LEASE_MIN_TTL_MS = 10_000;

/** 'agent': the agent asked for it. 'hook': an edit hook took it for the file being edited. */
export type LeaseSource = 'agent' | 'hook';

export interface LocalLease {
  id: string;
  repositoryId: string;
  resource: string;
  resourceKey: string;
  sessionId: string;
  agentId: string;
  holderLabel: string;
  reason?: string;
  branch?: string;
  grantedAt: number;
  expiresAt: number;
  ttlMs: number;
  status: 'active' | 'released' | 'expired';
  source: LeaseSource;
}

export interface LeaseRequest {
  repositoryId: string;
  resource: string;
  sessionId: string;
  agentId: string;
  holderLabel: string;
  reason?: string;
  branch?: string;
  ttlMs: number;
  now: number;
  /** Default 'agent'. */
  source?: LeaseSource;
}

export type LeaseAttempt =
  | { granted: true; lease: LocalLease; renewed: boolean }
  | { granted: false; blockers: LocalLease[] };

interface LeaseRow {
  id: string;
  repository_id: string;
  resource: string;
  resource_key: string;
  session_id: string;
  agent_id: string;
  holder_label: string;
  reason: string | null;
  branch: string | null;
  granted_at: number;
  expires_at: number;
  ttl_ms: number;
  status: 'active' | 'released' | 'expired';
  source: LeaseSource;
}

function rowToLease(row: LeaseRow): LocalLease {
  return {
    id: row.id,
    repositoryId: row.repository_id,
    resource: row.resource,
    resourceKey: row.resource_key,
    sessionId: row.session_id,
    agentId: row.agent_id,
    holderLabel: row.holder_label,
    ...(row.reason !== null ? { reason: row.reason } : {}),
    ...(row.branch !== null ? { branch: row.branch } : {}),
    grantedAt: row.granted_at,
    expiresAt: row.expires_at,
    ttlMs: row.ttl_ms,
    status: row.status,
    source: row.source,
  };
}

function clampTtl(ttlMs: number): number {
  return Math.min(LEASE_MAX_TTL_MS, Math.max(LEASE_MIN_TTL_MS, ttlMs));
}

/**
 * Data access object for the leases table.
 *
 * Leases are shared by every process using the same SQLite file, so each
 * mutation that depends on other rows runs in an IMMEDIATE transaction.
 */
export class LeasesStore {
  private readonly db: Database.Database;

  /** `hasEnded` tells whether a server process is certainly gone. Without it, only time ends a lease nobody released. */
  constructor(
    db: Database.Database,
    private readonly hasEnded: (serverProcess: string) => boolean = () => false,
  ) {
    this.db = db;
  }

  /** One IMMEDIATE transaction: expire stale, load other sessions' active leases, ask findBlockers, then insert or renew. */
  acquire(req: LeaseRequest, findBlockers: (othersActive: LocalLease[]) => LocalLease[]): LeaseAttempt {
    return this.db
      .transaction((): LeaseAttempt => {
        this.expireStale(req.repositoryId, req.now);
        const key = resourceKey(req.resource);
        const source = req.source ?? 'agent';
        const ttlMs = clampTtl(req.ttlMs);

        const own = this.db
          .prepare<[string, string, string], LeaseRow>(
            `SELECT * FROM leases
             WHERE repository_id = ? AND resource_key = ? AND session_id = ? AND status = 'active'`,
          )
          .get(req.repositoryId, key, req.sessionId);
        if (own !== undefined) {
          // A hook only keeps the lease alive; what the agent asked for stays as it asked.
          const kept = source === 'hook' ? { ttlMs: own.ttl_ms, source: own.source } : { ttlMs, source };
          this.db
            .prepare('UPDATE leases SET expires_at = ?, ttl_ms = ?, source = ?, asked_at = ? WHERE id = ?')
            .run(req.now + kept.ttlMs, kept.ttlMs, kept.source, req.now, own.id);
          return { granted: true, lease: this.requireById(own.id), renewed: true };
        }

        const others = this.db
          .prepare<[string, string], LeaseRow>(
            `SELECT * FROM leases
             WHERE repository_id = ? AND status = 'active' AND session_id != ?
             ORDER BY granted_at ASC`,
          )
          .all(req.repositoryId, req.sessionId)
          .map(rowToLease);
        const blockers = findBlockers(others);
        if (blockers.length > 0) {
          return { granted: false, blockers };
        }

        const id = generateId();
        this.db
          .prepare(
            `INSERT INTO leases (
               id, repository_id, resource, resource_key, session_id, agent_id,
               holder_label, reason, branch, granted_at, asked_at, expires_at, ttl_ms, source, status
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
          )
          .run(
            id,
            req.repositoryId,
            req.resource,
            key,
            req.sessionId,
            req.agentId,
            req.holderLabel,
            req.reason ?? null,
            req.branch ?? null,
            req.now,
            req.now,
            req.now + ttlMs,
            ttlMs,
            source,
          );
        return { granted: true, lease: this.requireById(id), renewed: false };
      })
      .immediate();
  }

  /**
   * Extends each active lease the agent asked for to now + that lease's own ttlMs. Returns how many.
   * Leases taken by an edit hook are left out, or every file ever edited would stay held.
   */
  touchSession(repositoryId: string, sessionId: string, now: number): number {
    return this.db
      .prepare(
        `UPDATE leases SET expires_at = ? + ttl_ms
         WHERE repository_id = ? AND session_id = ? AND status = 'active' AND source = 'agent'`,
      )
      .run(now, repositoryId, sessionId).changes;
  }

  release(repositoryId: string, sessionId: string, now: number, resource?: string): LocalLease[] {
    return this.db
      .transaction((): LocalLease[] => {
        const rows =
          resource === undefined
            ? this.db
                .prepare<[string, string], LeaseRow>(
                  `SELECT * FROM leases
                   WHERE repository_id = ? AND session_id = ? AND status = 'active'`,
                )
                .all(repositoryId, sessionId)
            : this.db
                .prepare<[string, string, string], LeaseRow>(
                  `SELECT * FROM leases
                   WHERE repository_id = ? AND session_id = ? AND status = 'active' AND resource_key = ?`,
                )
                .all(repositoryId, sessionId, resourceKey(resource));
        const mark = this.db.prepare(`UPDATE leases SET status = 'released', ended_at = ? WHERE id = ?`);
        for (const row of rows) mark.run(now, row.id);
        return rows.map((row) => rowToLease({ ...row, status: 'released' }));
      })
      .immediate();
  }

  listActive(repositoryId: string, now: number): LocalLease[] {
    return this.db
      .transaction((): LocalLease[] => {
        this.expireStale(repositoryId, now);
        return this.db
          .prepare<[string], LeaseRow>(
            `SELECT * FROM leases WHERE repository_id = ? AND status = 'active'
             ORDER BY granted_at ASC`,
          )
          .all(repositoryId)
          .map(rowToLease);
      })
      .immediate();
  }

  /** Who held what since then, whether or not they still do, and when they last asked for it. */
  listHeldSince(repositoryId: string, since: number): { sessionId: string; resource: string; at: number }[] {
    return this.db
      .prepare<[string, number], { sessionId: string; resource: string; at: number }>(
        `SELECT session_id AS sessionId, resource, MAX(expires_at - ttl_ms) AS at FROM leases
         WHERE repository_id = ? AND expires_at - ttl_ms >= ?
         GROUP BY session_id, resource`,
      )
      .all(repositoryId, since);
  }

  /**
   * Who asked for what since then, and when last: with each edit that a hook sees, and with each call for the file.
   * Unlike the end of a lease, this does not move when the agent does something else.
   */
  listAskedSince(repositoryId: string, since: number): { sessionId: string; resource: string; at: number }[] {
    return this.db
      .prepare<[string, number], { sessionId: string; resource: string; at: number }>(
        `SELECT session_id AS sessionId, resource, MAX(COALESCE(asked_at, granted_at)) AS at FROM leases
         WHERE repository_id = ? AND COALESCE(asked_at, granted_at) >= ?
         GROUP BY session_id, resource`,
      )
      .all(repositoryId, since);
  }

  private expireStale(repositoryId: string, now: number): void {
    this.db
      .prepare(
        `UPDATE leases SET status = 'expired', ended_at = ?
         WHERE repository_id = ? AND status = 'active' AND expires_at <= ?`,
      )
      .run(now, repositoryId, now);

    // A killed agent releases nothing.
    const holders = this.db
      .prepare<[string], { id: string; server_process: string }>(
        `SELECT DISTINCT s.id, s.server_process FROM leases l JOIN sessions s ON s.id = l.session_id
         WHERE l.repository_id = ? AND l.status = 'active' AND s.server_process IS NOT NULL`,
      )
      .all(repositoryId);
    for (const holder of holders) {
      if (!this.hasEnded(holder.server_process)) continue;
      this.db
        .prepare(
          `UPDATE leases SET status = 'released', ended_at = ?
           WHERE repository_id = ? AND session_id = ? AND status = 'active'`,
        )
        .run(now, repositoryId, holder.id);
    }
  }

  private requireById(id: string): LocalLease {
    const row = this.db.prepare<[string], LeaseRow>('SELECT * FROM leases WHERE id = ?').get(id);
    if (row === undefined) {
      throw new Error(`Lease not found: ${id}`);
    }
    return rowToLease(row);
  }
}
