# Requirements: message-store-threads

Scope: persistence, thread grouping and a REST API in `/server`. It does not include AI digests or UI.

## 1. SQLite store

1. The store SHALL use `better-sqlite3` at the path in `DB_PATH` (default `./data/irc-reborn.db`). `:memory:` SHALL work for tests.
2. At startup a migration step SHALL create or upgrade the schema using `PRAGMA user_version`. Running it again SHALL change nothing.
3. The schema SHALL have tables for messages, threads and per-user last-seen timestamps per channel, plus an FTS5 index over message text and nick.
4. Channel names SHALL be stored lower-cased, because IRC channel names are case-insensitive.

## 2. Persisting events

1. The server SHALL subscribe to the connection service and persist every `message` event with channel, nick, text, timestamp and thread id.
2. A message with an id that is already stored SHALL be ignored.
3. A failure to store one message SHALL be logged and SHALL NOT stop the connection or other subscribers.

## 3. Thread grouping

1. `groupIntoThreads(messages)` SHALL be a pure function that returns `Thread[]`.
2. Messages SHALL be grouped per channel using these signals:
   - a reply addressing a nick (`alice: ...` or `alice, ...`),
   - an `@mention`,
   - shared quoted text (a `> ` line or text in double quotes, at least 8 characters),
   - a gap of more than 10 minutes since the previous message in the channel, which starts a new thread.
3. A quote, addressed nick or mention SHALL link a message to the matching earlier message in the same channel, up to 60 minutes back, even if the 10 minute gap has closed that thread.
4. A message with no signal SHALL continue the thread of the previous message in the channel, or start a new thread if that message is more than 10 minutes older.
5. Each message (by id) SHALL be in exactly one thread.
6. Messages inside a thread SHALL be in timestamp order.
7. The result SHALL be deterministic and SHALL NOT depend on the order of the input.
8. Assigning threads one message at a time as messages arrive in time order SHALL give the same assignment as grouping them all at once.

## 4. Store queries

The store SHALL provide: messages since a timestamp, threads in a channel, a thread by id with its messages, full-text search, mark channel as read, get last-seen, and a channel list with unread counts. Search SHALL accept any user input without throwing.

## 5. REST API

All on the existing Fastify server:

- `GET /api/channels`
- `GET /api/messages?channel=&since=`
- `GET /api/threads?channel=&since=`
- `GET /api/threads/:id`
- `GET /api/search?q=`
- `POST /api/channels/:name/read`

Every parameter SHALL be validated and invalid input SHALL return 400 with a JSON error. An unknown thread SHALL return 404. Cross-origin requests SHALL only be allowed from the configured origins.

## 6. Testing

1. Unit tests for grouping, the store, the API and the persistence subscriber.
2. Property tests (`fast-check`): every message is in exactly one thread, grouping is deterministic, order within a thread respects timestamps, and shuffled input gives the same threads.
