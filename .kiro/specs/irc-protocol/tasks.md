# Tasks: irc-protocol

- [x] 1. Add `ConnectionState`, `ServerEvent` and `ClientCommand` to `/shared` (requirements 2.4, 5.1)
- [x] 2. Add `Result` type and validators (`server/src/result.ts`, `irc/validate.ts`)
- [x] 3. Implement `parseIrcLine` (requirement 1)
- [x] 4. Implement `mapParsedLine` for PRIVMSG, JOIN, PART, QUIT, NICK, TOPIC (requirement 2)
- [x] 5. Implement serializers and the 512 byte limit with PRIVMSG splitting (requirement 3)
- [x] 6. Implement `backoffDelay` and env config loaders (requirement 4.1, 4.2)
- [x] 7. Implement `IrcConnection` with irc-framework: connect, join, reconnect, typed events (requirement 4)
- [x] 8. Implement `parseClientCommand` and the Fastify + ws gateway (requirement 5)
- [x] 9. Wire `server/src/index.ts`
- [x] 10. Unit tests for parser, mapper, serializer, backoff, config, commands (requirement 6.1)
- [x] 11. Property tests: valid lines never throw, round-trip, garbage never throws (requirement 6.2)
- [x] 12. Integration tests against `scripts/dev-irc-server.ts`: connection, reconnect, gateway (requirement 6.3)
