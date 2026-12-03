# Design: message-store-threads

## Layout

```
shared/src/types.ts            + ChannelSummary, ThreadDetail
server/src/threads/group.ts    chooseThread, groupIntoThreads, extractReferences   (pure)
server/src/store/schema.ts     migrations (PRAGMA user_version)
server/src/store/message-store.ts  MessageStore (better-sqlite3), toFtsQuery
server/src/store/persist.ts    persistMessages(source, store): subscribe and store
server/src/api/params.ts       query and body validation                            (pure)
server/src/api/routes.ts       registerApi(app, store, options)
server/src/config.ts           + loadStoreConfig (DB_PATH)
server/src/index.ts            wiring
```

## Grouping algorithm

Messages are sorted by (time, id, then remaining fields), so the order is total and input order does not matter. Duplicate ids are dropped. For each message in turn, `chooseThread(message, history)` looks at earlier messages in the same channel, newest first, up to 60 minutes back (`REFERENCE_HORIZON_MS`), and returns the thread id to join:

1. A quote in the message that appears in a window message: that message's thread.
2. The addressed nick, then each `@mention` in order: the thread of that nick's latest window message (not the sender's own nick).
3. Otherwise, the thread of the newest window message, but only if it is at most 10 minutes older (`THREAD_GAP_MS`). A gap of exactly 10 minutes still continues the thread.
4. Otherwise no thread is returned and a new thread starts.

The 10 minute gap alone would make references pointless, because a window that short never holds two threads. Letting explicit references reach back 60 minutes lets a reply like `alice: re your question` rejoin alice's thread after a lull, while plain messages still split on a gap.

A new thread gets the id `t_<first message id>`, so ids are stable as the thread grows. Thread title is the first message text, shortened to 80 characters.

`groupIntoThreads` runs `chooseThread` over the sorted list. The store runs the same function with history read from the database, so live messages (which arrive in time order) get the same thread as a batch run. A message that arrives with an older timestamp than stored messages is placed using only the earlier messages. Existing assignments are never rewritten.

## Schema (version 1)

- `messages(seq PK autoincrement, id UNIQUE, channel, nick, text, timestamp, ts_ms, thread_id)`
- `threads(id PK, channel, title, started_at, started_ms, last_activity_at, last_activity_ms)`
- `read_state(user_id, channel, last_seen_at, last_seen_ms, PK(user_id, channel))`
- `messages_fts`: FTS5 external-content table on `messages(text, nick)`, kept in sync by triggers. `seq` is the rowid so it survives `VACUUM`.

Timestamps are stored as normalized ISO strings plus integer milliseconds for comparison and indexes.

## Key decisions

- **Single user for now.** There is no login. Read state uses a `user` name (default `default`), validated to letters, digits and `_ . -`.
- **Search input** is turned into quoted FTS5 terms (`"foo" "bar"`), so operators and quotes in user input cannot cause syntax errors. Terms are ANDed.
- **Mark read** never moves the timestamp backwards and clamps a client-supplied time to now.
- **API errors** use `{ "error": { "code", "message" } }`.
- **CORS and CSRF.** An `onRequest` hook adds CORS headers for allowed origins only, answers preflight, and returns 403 to non-GET requests from other origins. No new dependency.
- **Channel in the URL** must be encoded: `POST /api/channels/%23general/read`.
- **Limits.** Messages default to 500 (max 1000). Threads default to 100 (max 500). Search defaults to 50 (max 200).
- **Messages since.** With `since`, returns the oldest messages after it. Without it, returns the latest ones. Both in ascending time order.
