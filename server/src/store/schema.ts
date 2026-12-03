import type Database from 'better-sqlite3';

/**
 * Ordered schema migrations. Entry N (1-based) upgrades the database from
 * version N-1 to N. Never edit an entry that has shipped; add a new one.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    channel TEXT NOT NULL,
    nick TEXT NOT NULL,
    text TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    ts_ms INTEGER NOT NULL,
    thread_id TEXT NOT NULL
  );
  CREATE INDEX messages_channel_time ON messages (channel, ts_ms, id);
  CREATE INDEX messages_thread ON messages (thread_id, ts_ms, id);

  CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    title TEXT NOT NULL,
    started_at TEXT NOT NULL,
    started_ms INTEGER NOT NULL,
    last_activity_at TEXT NOT NULL,
    last_activity_ms INTEGER NOT NULL
  );
  CREATE INDEX threads_channel_activity ON threads (channel, last_activity_ms DESC);

  CREATE TABLE read_state (
    user_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_seen_ms INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel)
  );

  CREATE VIRTUAL TABLE messages_fts USING fts5(
    text, nick,
    content = 'messages',
    content_rowid = 'seq',
    tokenize = 'unicode61'
  );
  CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts (rowid, text, nick) VALUES (new.seq, new.text, new.nick);
  END;
  CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts (messages_fts, rowid, text, nick)
    VALUES ('delete', old.seq, old.text, old.nick);
  END;
  CREATE TRIGGER messages_au AFTER UPDATE ON messages BEGIN
    INSERT INTO messages_fts (messages_fts, rowid, text, nick)
    VALUES ('delete', old.seq, old.text, old.nick);
    INSERT INTO messages_fts (rowid, text, nick) VALUES (new.seq, new.text, new.nick);
  END;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * Bring the database up to the latest schema version. Safe to run on every start:
 * migrations that already ran are skipped. Each one runs in a transaction.
 */
export function migrate(db: Database.Database): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${String(current)} is newer than this app supports (${String(SCHEMA_VERSION)})`,
    );
  }
  for (let version = current; version < SCHEMA_VERSION; version++) {
    const sql = MIGRATIONS[version];
    if (sql === undefined) continue;
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${String(version + 1)}`);
    })();
  }
}
