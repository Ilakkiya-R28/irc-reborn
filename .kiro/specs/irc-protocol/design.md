# Design: irc-protocol

## Layout

```
shared/src/types.ts           + ConnectionState, ServerEvent, ClientCommand
server/src/result.ts          Result<T, E>
server/src/config.ts          loadIrcConfig, loadGatewayConfig (pure, take an env object)
server/src/irc/validate.ts    isValidChannel, isValidNick, hasForbiddenChars
server/src/irc/parse.ts       parseIrcLine                      (pure)
server/src/irc/map.ts         mapParsedLine                     (pure)
server/src/irc/serialize.ts   serializeIrcLine, serializePrivmsg/Join/Part/Nick (pure)
server/src/irc/backoff.ts     backoffDelay                      (pure)
server/src/irc/connection.ts  IrcConnection (I/O: irc-framework, timers)
server/src/gateway/commands.ts parseClientCommand               (pure)
server/src/gateway/gateway.ts createGateway (I/O: Fastify, ws)
server/src/index.ts           wiring only
```

Everything except `connection.ts`, `gateway.ts` and `index.ts` is pure.

## Data flow

```
IRC server -> irc-framework 'raw' line -> parseIrcLine -> mapParsedLine -> ServerEvent
           -> IrcConnection subscribers -> Gateway -> JSON -> browser (ws)
browser -> ws text -> parseClientCommand -> IrcConnection.sendMessage/joinChannel
        -> serializePrivmsg/Join -> irc-framework raw()
```

`irc-framework` handles registration, CAP and PING. Our code parses the raw lines it receives, so protocol logic stays in pure functions.

## Key decisions

- **Results, not exceptions.** `parseIrcLine`, the serializers, config loaders and command parser return `Result`. Nothing in the pure layer throws.
- **Tags are a `Map`.** Avoids `__proto__` pollution from untrusted tag keys.
- **QUIT and NICK need channels.** A raw line carries none, so the connection service tracks channel membership and passes the shared channels to the mapper.
- **Own messages.** IRC does not echo our PRIVMSG, so the service emits a `Message` event itself after sending.
- **Reconnect.** `irc-framework` auto-reconnect is off. The service creates a fresh client per attempt, waits `backoffDelay(attempt)` (equal jitter, capped) and resets the attempt counter on registration.
- **Line limit.** 510 bytes plus CRLF. PRIVMSG text is split by UTF-8 bytes with a 110 byte reserve for the relay prefix.
- **Gateway.** Fastify serves `/health`. A `ws` server in `noServer` mode handles upgrades on `/ws`, checks `Origin` against an allowlist, limits payload to 16 KiB and terminates clients with more than 1 MiB buffered.
- **Defaults.** Host defaults to `127.0.0.1` because `localhost` may resolve to IPv6 and the dev server listens on IPv4 only.

## Environment variables

`IRC_HOST`, `IRC_PORT`, `IRC_NICK`, `IRC_CHANNELS` (comma separated), `SERVER_HOST`, `SERVER_PORT`, `ALLOWED_ORIGINS` (comma separated).

## Error codes

- Parse: `empty`, `invalid_input`, `too_long`, `invalid_character`, `invalid_tags`, `invalid_prefix`, `missing_command`, `invalid_command`, `too_many_params`.
- Service: `not_connected`, `invalid_channel`, `invalid_text`, `not_in_channel`, `line_too_long`.
- Gateway: `invalid_command` plus the service codes.
