# Requirements: irc-protocol

Scope: the IRC protocol layer in `/server`. It does not include storage, threads or AI.

## 1. Parser

**User story:** As a developer, I want a pure parser for raw IRC lines so that protocol handling is safe and testable.

1. WHEN `parseIrcLine(line)` receives a line, THEN it SHALL return a result with `tags`, `prefix`, `command` and `params`.
2. WHEN the line is malformed (empty, too long, bad tags, missing or invalid command, too many params, or contains NUL or embedded CR/LF), THEN the parser SHALL return an error result with a code. It SHALL NOT throw, for any input.
3. The parser SHALL perform no I/O.

## 2. Mapping to shared types

1. WHEN a parsed line is PRIVMSG to a channel, THEN the mapper SHALL produce a shared `Message`.
2. WHEN a parsed line is JOIN, PART, QUIT, NICK or TOPIC, THEN the mapper SHALL produce shared `ChannelEvent` values. QUIT and NICK produce one event per channel the nick shared with us.
3. Lines that are not mappable (other commands, private messages, missing fields) SHALL map to nothing.
4. Types needed by more than one package SHALL be added in `/shared` only.
5. The mapper SHALL be pure. The clock and id generator are passed in.

## 3. Serializer

1. The serializer SHALL build outgoing PRIVMSG, JOIN, PART and NICK lines, and a generic line from tags, prefix, command and params.
2. IF a value contains NUL, CR or LF, or is otherwise invalid for its position, THEN the serializer SHALL return an error result. This prevents command injection.
3. A serialized line SHALL be at most 512 bytes including CRLF. A PRIVMSG with long text SHALL be split into several lines on UTF-8 code point boundaries, leaving room for the prefix a server adds when relaying.
4. WHEN a serialized line is parsed, THEN the result SHALL equal the original input.

## 4. Connection service

1. The service SHALL connect with `irc-framework` using host, port and nick from environment variables, and join the configured channels.
2. WHEN the connection drops, THEN the service SHALL reconnect with exponential backoff and jitter, and rejoin its channels.
3. The service SHALL emit typed events (message, channel event, connection state, error) to subscribers.
4. The service SHALL accept send-message and join-channel requests and validate them.

## 5. WebSocket gateway

1. The gateway SHALL use Fastify and `ws` and stream all service events to connected browser clients as JSON.
2. WHEN a client sends `send_message` or `join_channel`, THEN the gateway SHALL validate the command (size, JSON, type, channel, text) before acting. Invalid commands SHALL get an error event and SHALL NOT affect other clients.
3. The gateway SHALL reject WebSocket upgrades from origins that are not allowed.
4. The gateway SHALL drop clients that fall too far behind.

## 6. Testing

1. Unit tests SHALL cover the parser, mapper, serializer, backoff and config.
2. Property tests (`fast-check`) SHALL show that: parsing any valid line never throws, serialize then parse round-trips, and arbitrary garbage input never throws.
3. An integration test SHALL run the service and gateway against `server/scripts/dev-irc-server.ts`.
