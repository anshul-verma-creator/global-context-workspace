import type Database from 'better-sqlite3';
import { generateId, nowMs, StorageError, NotFoundError } from '@context-workspace/shared';

/** A session counts as active for this long after it started and after each sign of life. */
const SESSION_IDLE_MS = 10 * 60_000;
/** A turn may read or think for a while without a sign. One the user interrupts never reports its end. */
const SESSION_TURN_MS = 30 * 60_000;
/** After a sign of life a session counts as working for this long: an agent reads and thinks between two calls. */
const SESSION_WORKING_MS = 3 * 60_000;
/** After a longer silence a sign of life begins a new piece of work. */
const SAME_WORK_MS = 3_600_000;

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
  /** Of a killed session: when somebody noticed that its server was gone. */
  endedAt?: number;
  /** Its last sign of life. */
  lastSeenAt?: number;
  /** Its work was handed over or closed then, and it has announced nothing new since. */
  workClosedAt?: number;
  /** It has heard of every agent that stopped until then. */
  stopsToldAt?: number;
  /** When its present piece of work began, if not at its start: with a new task, or after a long silence. */
  workSince?: number;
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
  last_seen_at: number | null;
  work_closed_at: number | null;
  stops_told_at: number | null;
  work_since: number | null;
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
    ...(row.last_seen_at !== null ? { lastSeenAt: row.last_seen_at } : {}),
    ...(row.work_closed_at !== null ? { workClosedAt: row.work_closed_at } : {}),
    ...(row.stops_told_at !== null ? { stopsToldAt: row.stops_told_at } : {}),
    ...(row.work_since !== null ? { workSince: row.work_since } : {}),
  };
}

/**
 * Data access object for the sessions table.
 */
export class SessionsStore {
  private readonly db: Database.Database;

  /** `hasEnded` tells whether a server process is certainly gone, as for LeasesStore. */
  constructor(
    db: Database.Database,
    private readonly hasEnded: (serverProcess: string) => boolean = () => false,
  ) {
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
          (id, capsule_id, user_id, device_id, agent_id, native_session_id, host_pid, server_process, folder, status,
           started_at, last_seen_at, stops_told_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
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
        now,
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
      lastSeenAt: now,
      stopsToldAt: now,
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

  /** Sessions of the repository seen since then, whatever became of them, the last seen first. */
  listSeenSince(repositoryId: string, since: number): LocalSession[] {
    return this.db
      .prepare<[string, number], SessionRow>(
        `SELECT s.* FROM sessions s JOIN capsules c ON c.id = s.capsule_id
         WHERE c.repository_id = ? AND COALESCE(s.last_seen_at, s.started_at) >= ?
         ORDER BY COALESCE(s.last_seen_at, s.started_at) DESC, s.started_at DESC`,
      )
      .all(repositoryId, since)
      .map(rowToSession);
  }

  /** A killed server ends no session, so whoever looks next does, as with its leases. */
  endKilled(repositoryId: string, now: number): void {
    for (const { id, serverProcess } of this.listOpen(repositoryId)) {
      if (serverProcess !== undefined && this.hasEnded(serverProcess)) this.end(id, now);
    }
  }

  /** Somebody else noticed that it is over. Its last sign of life stays as it was. */
  end(id: string, now: number): void {
    this.db.prepare("UPDATE sessions SET status = 'ended', ended_at = ? WHERE id = ? AND status != 'ended'").run(now, id);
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
      SET status = ?, ended_at = COALESCE(?, ended_at), last_seen_at = COALESCE(?, last_seen_at)
      WHERE id = ?
    `);
    const result = stmt.run(status, endedAt, endedAt, id);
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

  /** Its last sign of life came in the middle of a turn: a turn is given more time than anything else. */
  stoppedInTurn({ activeUntil, lastSeenAt, startedAt }: LocalSession): boolean {
    return activeUntil !== undefined && activeUntil - (lastSeenAt ?? startedAt) > SESSION_IDLE_MS;
  }

  /** A sign of life, such as a tool call. It never shortens the time a turn was given. */
  noteActivity(id: string, now: number): void {
    this.noteSilence(id, now);
    this.db
      .prepare("UPDATE sessions SET status = 'active', active_until = MAX(COALESCE(active_until, 0), ?), last_seen_at = ? WHERE id = ? AND status != 'ended'")
      .run(now + SESSION_IDLE_MS, now, id);
  }

  private noteSilence(id: string, now: number): void {
    this.db
      .prepare('UPDATE sessions SET work_since = ? WHERE id = ? AND COALESCE(last_seen_at, started_at) < ?')
      .run(now, id, now - SAME_WORK_MS);
  }

  noteTurn(id: string, turn: 'started' | 'ended', now: number): void {
    this.noteSilence(id, now);
    this.db
      .prepare("UPDATE sessions SET status = ?, active_until = ?, last_seen_at = ? WHERE id = ? AND status != 'ended'")
      .run(turn === 'started' ? 'active' : 'idle', now + (turn === 'started' ? SESSION_TURN_MS : SESSION_IDLE_MS), now, id);
  }

  /** The same task again is no news, so its time stays. A new one opens the work again. Until the first, nothing was to do. */
  setTask(id: string, task: string, now: number): void {
    const { changes } = this.db
      .prepare('UPDATE sessions SET work_since = CASE WHEN task IS NULL THEN ? ELSE work_since END, task = ?, task_at = ? WHERE id = ? AND task IS NOT ?')
      .run(now, task, now, id, task);
    if (changes > 0) this.reopenWork(id, now);
  }

  /** What follows is another piece of work than what it did before. */
  beginWork(id: string, now: number): void {
    this.db.prepare('UPDATE sessions SET work_since = ? WHERE id = ?').run(now, id);
  }

  /** One server may work in several checkouts of the repository, one after the other. */
  setFolder(id: string, folder: string): void {
    this.db.prepare('UPDATE sessions SET folder = ? WHERE id = ? AND folder IS NOT ?').run(folder, id, folder);
  }

  /** Its work was handed over, or somebody finished it or gave it up. */
  closeWork(id: string, now: number): void {
    this.db.prepare('UPDATE sessions SET work_closed_at = ? WHERE id = ?').run(now, id);
  }

  reopenWork(id: string, now: number): void {
    this.db.prepare('UPDATE sessions SET work_closed_at = NULL, work_since = ? WHERE id = ? AND work_closed_at IS NOT NULL').run(now, id);
  }

  /** When this was noted for the session, such as something it was told that it must hear only once. */
  markedAt(id: string, name: string): number | undefined {
    return this.db.prepare<[string, string], { at: number }>('SELECT at FROM session_marks WHERE session_id = ? AND name = ?').get(id, name)?.at;
  }

  mark(id: string, name: string, now: number): void {
    this.db.prepare('INSERT OR REPLACE INTO session_marks (session_id, name, at) VALUES (?, ?, ?)').run(id, name, now);
  }

  /** Whether anything that starts like this was noted since then. */
  isMarkedSince(id: string, start: string, since: number): boolean {
    return this.db.prepare('SELECT 1 FROM session_marks WHERE session_id = ? AND substr(name, 1, ?) = ? AND at >= ? LIMIT 1').get(id, start.length, start, since) !== undefined;
  }

  /** Forgets it, and returns when it was noted. */
  unmark(id: string, name: string): number | undefined {
    return this.db
      .prepare<[string, string], { at: number }>('DELETE FROM session_marks WHERE session_id = ? AND name = ? RETURNING at')
      .get(id, name)?.at;
  }

  noteStopsTold(id: string, now: number): void {
    this.db.prepare('UPDATE sessions SET stops_told_at = MAX(COALESCE(stops_told_at, 0), ?) WHERE id = ?').run(now, id);
  }

  /** Get the current sequence number for a session (max client_sequence in events). */
  getCurrentSequence(sessionId: string): number {
    const stmt = this.db.prepare<[string], { seq: number | null }>(
      'SELECT MAX(client_sequence) as seq FROM events WHERE session_id = ?',
    );
    return stmt.get(sessionId)?.seq ?? 0;
  }
}
