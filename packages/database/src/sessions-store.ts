import type Database from 'better-sqlite3';
import { generateId, nowMs, StorageError, NotFoundError } from '@context-workspace/shared';

/** A session counts as active for this long after it started and after each sign of life. */
const SESSION_IDLE_MS = 10 * 60_000;
/** A turn may read or think for a while without a sign. One the user interrupts never reports its end. */
const SESSION_TURN_MS = 30 * 60_000;
/** After a sign of life a session counts as working for this long: an agent reads and thinks between two calls. */
const SESSION_WORKING_MS = 3 * 60_000;

/**
 * Session record — one execution inside a capsule.
 */
export interface LocalSession {
  id: string;
  capsuleId: string;
  userId: string;
  deviceId: string;
  agentId?: string;
  nativeSessionId?: string;
  /** Process id of the client that started this session's server. */
  hostPid?: number;
  /** The server process of this session. Once it has ended, nobody works in the session any more. */
  serverProcess?: string;
  /** 'idle' between two turns, for clients that report them. */
  status: 'active' | 'idle' | 'ended';
  startedAt: number;
  /** From then on nobody seems to work in it, although its client may still run. Absent before its first sign of life. */
  activeUntil?: number;
  /** What it was asked to do, in one line. */
  task?: string;
  taskAt?: number;
  /** The checkout it works in: a worktree of the repository is a folder of its own. */
  folder?: string;
  endedAt?: number;
}

interface SessionRow {
  id: string;
  capsule_id: string;
  user_id: string;
  device_id: string;
  agent_id: string | null;
  native_session_id: string | null;
  host_pid: number | null;
  server_process: string | null;
  status: string;
  started_at: number;
  active_until: number | null;
  task: string | null;
  task_at: number | null;
  folder: string | null;
  ended_at: number | null;
}

function rowToSession(row: SessionRow): LocalSession {
  return {
    id: row.id,
    capsuleId: row.capsule_id,
    userId: row.user_id,
    deviceId: row.device_id,
    ...(row.agent_id !== null ? { agentId: row.agent_id } : {}),
    ...(row.native_session_id !== null ? { nativeSessionId: row.native_session_id } : {}),
    ...(row.host_pid !== null ? { hostPid: row.host_pid } : {}),
    ...(row.server_process !== null ? { serverProcess: row.server_process } : {}),
    status: row.status as LocalSession['status'],
    startedAt: row.started_at,
    ...(row.active_until !== null ? { activeUntil: row.active_until } : {}),
    ...(row.task !== null ? { task: row.task } : {}),
    ...(row.task_at !== null ? { taskAt: row.task_at } : {}),
    ...(row.folder !== null ? { folder: row.folder } : {}),
    ...(row.ended_at !== null ? { endedAt: row.ended_at } : {}),
  };
}

/**
 * Data access object for the sessions table.
 */
export class SessionsStore {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  create(params: {
    capsuleId: string;
    userId: string;
    deviceId: string;
    agentId?: string;
    nativeSessionId?: string;
    hostPid?: number;
    serverProcess?: string;
    folder?: string;
    id?: string;
  }): LocalSession {
    const id = params.id ?? generateId();
    const now = nowMs();

    try {
      const stmt = this.db.prepare(`
        INSERT INTO sessions
          (id, capsule_id, user_id, device_id, agent_id, native_session_id, host_pid, server_process, folder, status, started_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
      `);
      stmt.run(
        id,
        params.capsuleId,
        params.userId,
        params.deviceId,
        params.agentId ?? null,
        params.nativeSessionId ?? null,
        params.hostPid ?? null,
        params.serverProcess ?? null,
        params.folder ?? null,
        now,
      );
    } catch (e) {
      throw new StorageError(`Failed to create session: ${String(e)}`, e instanceof Error ? e : undefined);
    }

    return {
      id,
      capsuleId: params.capsuleId,
      userId: params.userId,
      deviceId: params.deviceId,
      ...(params.agentId !== undefined ? { agentId: params.agentId } : {}),
      ...(params.nativeSessionId !== undefined ? { nativeSessionId: params.nativeSessionId } : {}),
      ...(params.hostPid !== undefined ? { hostPid: params.hostPid } : {}),
      ...(params.serverProcess !== undefined ? { serverProcess: params.serverProcess } : {}),
      ...(params.folder !== undefined ? { folder: params.folder } : {}),
      status: 'active',
      startedAt: now,
    };
  }

  getById(id: string): LocalSession | undefined {
    const stmt = this.db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE id = ?');
    const row = stmt.get(id);
    return row !== undefined ? rowToSession(row) : undefined;
  }

  requireById(id: string): LocalSession {
    const session = this.getById(id);
    if (session === undefined) {
      throw new NotFoundError('Session', id);
    }
    return session;
  }

  findByNativeSessionId(nativeSessionId: string): LocalSession | undefined {
    const stmt = this.db.prepare<[string, string], SessionRow>(
      'SELECT * FROM sessions WHERE native_session_id = ? AND status != ? ORDER BY started_at DESC LIMIT 1',
    );
    const row = stmt.get(nativeSessionId, 'ended');
    return row !== undefined ? rowToSession(row) : undefined;
  }

  /** Sessions of the repository that have not ended, newest first. A killed process leaves its session open. */
  listOpen(repositoryId: string): LocalSession[] {
    return this.db
      .prepare<[string], SessionRow>(
        `SELECT s.* FROM sessions s JOIN capsules c ON c.id = s.capsule_id
         WHERE c.repository_id = ? AND s.status != 'ended'
         ORDER BY s.started_at DESC`,
      )
      .all(repositoryId)
      .map(rowToSession);
  }

  listByCapsule(capsuleId: string, status?: LocalSession['status']): LocalSession[] {
    if (status !== undefined) {
      const stmt = this.db.prepare<[string, string], SessionRow>(
        'SELECT * FROM sessions WHERE capsule_id = ? AND status = ? ORDER BY started_at DESC',
      );
      return stmt.all(capsuleId, status).map(rowToSession);
    }
    const stmt = this.db.prepare<[string], SessionRow>(
      'SELECT * FROM sessions WHERE capsule_id = ? ORDER BY started_at DESC',
    );
    return stmt.all(capsuleId).map(rowToSession);
  }

  updateStatus(id: string, status: LocalSession['status']): LocalSession {
    const endedAt = status === 'ended' ? nowMs() : null;

    const stmt = this.db.prepare(`
      UPDATE sessions
      SET status = ?, ended_at = COALESCE(?, ended_at)
      WHERE id = ?
    `);
    const result = stmt.run(status, endedAt, id);
    if (result.changes === 0) {
      throw new NotFoundError('Session', id);
    }
    return this.requireById(id);
  }

  isIdle(session: LocalSession, now: number): boolean {
    return (session.activeUntil ?? session.startedAt + SESSION_IDLE_MS) <= now;
  }

  /** In a turn, or it gave a sign of life a moment ago. */
  isWorking(session: LocalSession, now: number): boolean {
    return session.status === 'active' && session.activeUntil !== undefined && session.activeUntil - now > SESSION_IDLE_MS - SESSION_WORKING_MS;
  }

  /** A sign of life, such as a tool call. It never shortens the time a turn was given. */
  noteActivity(id: string, now: number): void {
    this.db
      .prepare("UPDATE sessions SET status = 'active', active_until = MAX(COALESCE(active_until, 0), ?) WHERE id = ? AND status != 'ended'")
      .run(now + SESSION_IDLE_MS, id);
  }

  noteTurn(id: string, turn: 'started' | 'ended', now: number): void {
    this.db
      .prepare("UPDATE sessions SET status = ?, active_until = ? WHERE id = ? AND status != 'ended'")
      .run(turn === 'started' ? 'active' : 'idle', now + (turn === 'started' ? SESSION_TURN_MS : SESSION_IDLE_MS), id);
  }

  /** The same task again is no news, so its time stays. */
  setTask(id: string, task: string, now: number): void {
    this.db.prepare('UPDATE sessions SET task = ?, task_at = ? WHERE id = ? AND task IS NOT ?').run(task, now, id, task);
  }

  /** Get the current sequence number for a session (max client_sequence in events). */
  getCurrentSequence(sessionId: string): number {
    const stmt = this.db.prepare<[string], { seq: number | null }>(
      'SELECT MAX(client_sequence) as seq FROM events WHERE session_id = ?',
    );
    return stmt.get(sessionId)?.seq ?? 0;
  }
}
