import type Database from 'better-sqlite3';

/** 'plugin' and 'connector' bring tools of their own; 'skill' is one that belongs to no plugin. */
export type PluginKind = 'plugin' | 'connector' | 'skill';

export interface PluginUse {
  name: string;
  kind: PluginKind;
  lastUsedAt: number;
}

interface PluginUseRow {
  name: string;
  kind: string;
  last_used_at: number;
}

const KEEP_MS = 24 * 60 * 60 * 1000;

/** Which plugins a session used last. Only their names are kept: not what they were asked or answered. */
export class PluginUsesStore {
  constructor(private readonly db: Database.Database) {}

  record(sessionId: string, use: { name: string; kind: PluginKind }, now: number): void {
    this.db.prepare('DELETE FROM plugin_uses WHERE last_used_at < ?').run(now - KEEP_MS);
    // Hooks run side by side, so an older one may arrive last.
    this.db
      .prepare(
        `INSERT INTO plugin_uses (session_id, name, kind, last_used_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (session_id, name) DO UPDATE SET
           kind = excluded.kind, last_used_at = MAX(last_used_at, excluded.last_used_at)`,
      )
      .run(sessionId, use.name, use.kind, now);
  }

  /** Newest first. */
  listSince(sessionId: string, since: number): PluginUse[] {
    return this.db
      .prepare<[string, number], PluginUseRow>(
        'SELECT name, kind, last_used_at FROM plugin_uses WHERE session_id = ? AND last_used_at >= ? ORDER BY last_used_at DESC, name',
      )
      .all(sessionId, since)
      .map((row) => ({ name: row.name, kind: row.kind as PluginKind, lastUsedAt: row.last_used_at }));
  }
}
