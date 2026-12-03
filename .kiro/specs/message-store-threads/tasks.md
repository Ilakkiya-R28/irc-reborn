# Tasks: message-store-threads

- [x] 1. Add `ChannelSummary` and `ThreadDetail` to `/shared`
- [x] 2. Implement `groupIntoThreads`, `chooseThread` and `extractReferences` (requirement 3)
- [x] 3. Schema and migration with `PRAGMA user_version` and FTS5 (requirement 1)
- [x] 4. `MessageStore`: add message with thread assignment, messages, threads, thread by id, search, mark read, last-seen, channels (requirements 1 and 4)
- [x] 5. `persistMessages` subscriber and `DB_PATH` config (requirement 2)
- [x] 6. REST routes, parameter validation, CORS and cross-site write protection (requirement 5)
- [x] 7. Wire the store and API into `server/src/index.ts`
- [x] 8. Unit tests for grouping, store, API and persistence (requirement 6.1)
- [x] 9. Property tests: exactly one thread, deterministic, timestamp order, input-order independence, incremental equals batch, search never throws (requirement 6.2)
