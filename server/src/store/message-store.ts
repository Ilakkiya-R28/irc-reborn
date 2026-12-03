import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { ChannelSummary, Message, Thread, ThreadDetail } from '@irc-reborn/shared';
import {
  chooseThread,
  REFERENCE_HORIZON_MS,
  threadIdFor,
  titleOf,
  type PlacedMessage,
} from '../threads/group.js';
import { migrate } from './schema.js';

interface MessageRow {
  id: string;
  channel: string;
  nick: string;
  text: string;
  timestamp: string;
  thread_id: string;
}

interface ThreadRow {
  id: string;
  channel: string;
  title: string;
  started_at: string;
  last_activity_at: string;
}

interface ChannelRow {
  name: string;
  message_count: number;
  last_message_at: string;
  last_seen_at: string | null;
  unread_count: number;
}

export interface MessageStoreOptions {
  now?: () => Date;
}

export interface ListOptions {
  /** Return only items after this ISO 8601 timestamp. */
  since?: string | undefined;
  limit?: number | undefined;
}

export interface SearchOptions {
  channel?: string | undefined;
  limit?: number | undefined;
}

const MESSAGE_COLUMNS = 'id, channel, nick, text, timestamp, thread_id';
const DEFAULT_MESSAGE_LIMIT = 500;
const DEFAULT_THREAD_LIMIT = 100;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_LIMIT = 1000;

const rowToMessage = (row: MessageRow): Message => ({
  id: row.id,
  channel: row.channel,
  nick: row.nick,
  text: row.text,
  timestamp: row.timestamp,
  threadId: row.thread_id,
});

const clampLimit = (limit: number | undefined, fallback: number): number =>
  Math.min(Math.max(Math.trunc(limit ?? fallback), 1), MAX_LIMIT);

/** Millisecond value of an ISO timestamp, or undefined if it is not a valid date. */
function parseTime(value: string): number | undefined {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Turn arbitrary user input into a safe FTS5 query: each word becomes a quoted
 * term and all terms must match. Returns undefined when there is nothing to search for.
 */
export function toFtsQuery(input: string): string | undefined {
  const terms = input.match(/[\p{L}\p{N}_]+/gu);
  if (terms === null) return undefined;
  return terms.map((term) => `"${term}"`).join(' ');
}

/** SQLite storage for messages, threads, read state and full-text search. */
export class MessageStore {
  private readonly now: () => Date;

  private readonly findMessage: Database.Statement;
  private readonly historyBefore: Database.Statement;
  private readonly insertMessage: Database.Statement;
  private readonly upsertThread: Database.Statement;
  private readonly messagesAfter: Database.Statement;
  private readonly latestMessages: Database.Statement;
  private readonly threadsAfter: Database.Statement;
  private readonly threadById: Database.Statement;
  private readonly threadMessages: Database.Statement;
  private readonly searchStmt: Database.Statement;
  private readonly upsertRead: Database.Statement;
  private readonly readState: Database.Statement;
  private readonly channelList: Database.Statement;
  private readonly windowMessages: Database.Statement;
  private readonly threadsByIds: Database.Statement;

  constructor(
    private readonly db: Database.Database,
    options: MessageStoreOptions = {},
  ) {
    this.now = options.now ?? ((): Date => new Date());
    migrate(db);

    this.findMessage = db.prepare('SELECT 1 FROM messages WHERE id = ?');
    this.historyBefore = db.prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE channel = @channel AND ts_ms >= @from
         AND (ts_ms < @ms OR (ts_ms = @ms AND id < @id))
       ORDER BY ts_ms, id`,
    );
    this.insertMessage = db.prepare(
      `INSERT INTO messages (id, channel, nick, text, timestamp, ts_ms, thread_id)
       VALUES (@id, @channel, @nick, @text, @timestamp, @ms, @threadId)`,
    );
    this.upsertThread = db.prepare(
      `INSERT INTO threads (id, channel, title, started_at, started_ms, last_activity_at, last_activity_ms)
       VALUES (@id, @channel, @title, @timestamp, @ms, @timestamp, @ms)
       ON CONFLICT (id) DO UPDATE SET
         started_at = CASE WHEN excluded.started_ms < started_ms THEN excluded.started_at ELSE started_at END,
         started_ms = MIN(started_ms, excluded.started_ms),
         last_activity_at = CASE WHEN excluded.last_activity_ms > last_activity_ms
                                 THEN excluded.last_activity_at ELSE last_activity_at END,
         last_activity_ms = MAX(last_activity_ms, excluded.last_activity_ms)`,
    );
    this.messagesAfter = db.prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE channel = @channel AND ts_ms > @since
       ORDER BY ts_ms, id LIMIT @limit`,
    );
    this.latestMessages = db.prepare(
      `SELECT * FROM (
         SELECT ${MESSAGE_COLUMNS}, ts_ms FROM messages WHERE channel = @channel
         ORDER BY ts_ms DESC, id DESC LIMIT @limit
       ) ORDER BY ts_ms, id`,
    );
    this.threadsAfter = db.prepare(
      `SELECT id, channel, title, started_at, last_activity_at FROM threads
       WHERE channel = @channel AND last_activity_ms > @since
       ORDER BY last_activity_ms DESC, id LIMIT @limit`,
    );
    this.threadById = db.prepare(
      'SELECT id, channel, title, started_at, last_activity_at FROM threads WHERE id = ?',
    );
    this.threadMessages = db.prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE thread_id = ? ORDER BY ts_ms, id`,
    );
    this.searchStmt = db.prepare(
      `SELECT m.id, m.channel, m.nick, m.text, m.timestamp, m.thread_id
       FROM messages_fts
       JOIN messages m ON m.seq = messages_fts.rowid
       WHERE messages_fts MATCH @query AND (@channel IS NULL OR m.channel = @channel)
       ORDER BY bm25(messages_fts), m.ts_ms DESC, m.id
       LIMIT @limit`,
    );
    this.upsertRead = db.prepare(
      `INSERT INTO read_state (user_id, channel, last_seen_at, last_seen_ms)
       VALUES (@user, @channel, @at, @ms)
       ON CONFLICT (user_id, channel) DO UPDATE SET
         last_seen_at = CASE WHEN excluded.last_seen_ms > last_seen_ms THEN excluded.last_seen_at ELSE last_seen_at END,
         last_seen_ms = MAX(last_seen_ms, excluded.last_seen_ms)`,
    );
    this.readState = db.prepare(
      'SELECT last_seen_at FROM read_state WHERE user_id = ? AND channel = ?',
    );
    this.windowMessages = db.prepare(
      `SELECT * FROM (
         SELECT ${MESSAGE_COLUMNS}, ts_ms FROM messages
         WHERE channel = @channel AND ts_ms > @since AND ts_ms <= @until
         ORDER BY ts_ms DESC, id DESC LIMIT @limit
       ) ORDER BY ts_ms, id`,
    );
    this.threadsByIds = db.prepare(
      `SELECT id, channel, title, started_at, last_activity_at FROM threads
       WHERE id IN (SELECT value FROM json_each(@ids))`,
    );
    this.channelList = db.prepare(
      `SELECT m.channel AS name,
              COUNT(*) AS message_count,
              (SELECT x.timestamp FROM messages x WHERE x.channel = m.channel
               ORDER BY x.ts_ms DESC, x.id DESC LIMIT 1) AS last_message_at,
              r.last_seen_at AS last_seen_at,
              SUM(CASE WHEN m.ts_ms > COALESCE(r.last_seen_ms, -1) THEN 1 ELSE 0 END) AS unread_count
       FROM messages m
       LEFT JOIN read_state r ON r.channel = m.channel AND r.user_id = @user
       GROUP BY m.channel
       ORDER BY m.channel`,
    );
  }

  /** Open (and create if needed) the database at `path`. Use `:memory:` for tests. */
  static open(path: string, options: MessageStoreOptions = {}): MessageStore {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new Database(path);
    try {
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');
      return new MessageStore(db, options);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  /**
   * Store a message and assign it to a thread. Returns the stored message, or
   * undefined if a message with the same id already exists.
   */
  addMessage(message: Message): Message | undefined {
    const channel = message.channel.toLowerCase();
    const ms = parseTime(message.timestamp) ?? this.now().getTime();
    const timestamp = new Date(ms).toISOString();

    const run = this.db.transaction((): Message | undefined => {
      if (this.findMessage.get(message.id) !== undefined) return undefined;

      const rows = this.historyBefore.all({
        channel,
        from: ms - REFERENCE_HORIZON_MS,
        ms,
        id: message.id,
      }) as MessageRow[];
      const history: PlacedMessage[] = rows.map((row) => ({
        ...rowToMessage(row),
        threadId: row.thread_id,
      }));

      const stored: Message = { ...message, channel, timestamp };
      const threadId = chooseThread(stored, history) ?? threadIdFor(stored);

      this.insertMessage.run({
        id: message.id,
        channel,
        nick: message.nick,
        text: message.text,
        timestamp,
        ms,
        threadId,
      });
      this.upsertThread.run({
        id: threadId,
        channel,
        title: titleOf(message.text),
        timestamp,
        ms,
      });
      return { ...stored, threadId };
    });
    return run();
  }

  /**
   * Messages in a channel in time order. With `since`, the oldest messages after it;
   * without, the latest messages.
   */
  getMessages(channel: string, options: ListOptions = {}): Message[] {
    const params = {
      channel: channel.toLowerCase(),
      limit: clampLimit(options.limit, DEFAULT_MESSAGE_LIMIT),
    };
    const since = options.since === undefined ? undefined : parseTime(options.since);
    const rows = (
      since === undefined
        ? this.latestMessages.all(params)
        : this.messagesAfter.all({ ...params, since })
    ) as MessageRow[];
    return rows.map(rowToMessage);
  }

  /** Threads in a channel with activity after `since`, most recently active first. */
  getThreads(channel: string, options: ListOptions = {}): Thread[] {
    const since = (options.since === undefined ? undefined : parseTime(options.since)) ?? -1;
    const rows = this.threadsAfter.all({
      channel: channel.toLowerCase(),
      since,
      limit: clampLimit(options.limit, DEFAULT_THREAD_LIMIT),
    }) as ThreadRow[];
    return rows.map((row) => this.toThread(row));
  }

  /** One thread with all of its messages, or undefined if the id is unknown. */
  getThread(id: string): ThreadDetail | undefined {
    const row = this.threadById.get(id) as ThreadRow | undefined;
    if (row === undefined) return undefined;
    const messages = (this.threadMessages.all(id) as MessageRow[]).map(rowToMessage);
    return { thread: this.toThread(row, messages), messages };
  }

  /**
   * The newest `limit` messages in a channel with a timestamp in `(since, until]`,
   * in time order. `truncated` is true when older messages in the window were left out.
   */
  getWindowMessages(
    channel: string,
    since: string,
    until: string,
    limit: number,
  ): { messages: Message[]; truncated: boolean } {
    const sinceMs = parseTime(since) ?? 0;
    const untilMs = parseTime(until) ?? this.now().getTime();
    const max = Math.max(Math.trunc(limit), 1);
    const rows = this.windowMessages.all({
      channel: channel.toLowerCase(),
      since: sinceMs,
      until: untilMs,
      limit: max + 1,
    }) as MessageRow[];
    const truncated = rows.length > max;
    // Rows are ascending, so the extra row (the oldest) is first.
    return { messages: (truncated ? rows.slice(1) : rows).map(rowToMessage), truncated };
  }

  /**
   * Threads with the given ids, without their message lists (messageIds is empty).
   * Unknown ids are ignored.
   */
  getThreadsByIds(ids: readonly string[]): Thread[] {
    if (ids.length === 0) return [];
    const rows = this.threadsByIds.all({ ids: JSON.stringify([...new Set(ids)]) }) as ThreadRow[];
    return rows.map((row) => ({
      id: row.id,
      channel: row.channel,
      title: row.title,
      messageIds: [],
      startedAt: row.started_at,
      lastActivityAt: row.last_activity_at,
    }));
  }
  /** Full-text search over message text and nick. Any input is accepted. */
  search(query: string, options: SearchOptions = {}): Message[] {
    const match = toFtsQuery(query);
    if (match === undefined) return [];
    const rows = this.searchStmt.all({
      query: match,
      channel: options.channel?.toLowerCase() ?? null,
      limit: clampLimit(options.limit, DEFAULT_SEARCH_LIMIT),
    }) as MessageRow[];
    return rows.map(rowToMessage);
  }

  /**
   * Record that `user` has read `channel` up to `at` (default: now, never later than now).
   * The stored time never moves backwards. Returns the stored last-seen time.
   */
  markRead(user: string, channel: string, at?: string): string {
    const nowMs = this.now().getTime();
    const requested = at === undefined ? undefined : parseTime(at);
    const ms = Math.min(requested ?? nowMs, nowMs);
    const key = channel.toLowerCase();
    this.upsertRead.run({ user, channel: key, at: new Date(ms).toISOString(), ms });
    return this.getLastSeen(user, key) ?? new Date(ms).toISOString();
  }

  /** ISO timestamp the user last marked the channel as read, or undefined if never. */
  getLastSeen(user: string, channel: string): string | undefined {
    const row = this.readState.get(user, channel.toLowerCase()) as
      { last_seen_at: string } | undefined;
    return row?.last_seen_at;
  }

  /** All channels that have messages, with unread counts for `user`. */
  getChannels(user: string): ChannelSummary[] {
    const rows = this.channelList.all({ user }) as ChannelRow[];
    return rows.map((row) => ({
      name: row.name,
      messageCount: row.message_count,
      lastMessageAt: row.last_message_at,
      ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
      unreadCount: row.unread_count,
    }));
  }

  private toThread(row: ThreadRow, messages?: readonly MessageRow[] | readonly Message[]): Thread {
    // Rows are in time order, so the Set keeps nicks in order of first message.
    const list = messages ?? (this.threadMessages.all(row.id) as MessageRow[]);
    return {
      id: row.id,
      channel: row.channel,
      title: row.title,
      messageIds: list.map((m) => m.id),
      participants: [...new Set(list.map((m) => m.nick))],
      startedAt: row.started_at,
      lastActivityAt: row.last_activity_at,
    };
  }
}
