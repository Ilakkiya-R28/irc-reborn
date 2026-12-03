# irc-reborn

TypeScript monorepo (npm workspaces). This commit contains structure, configs and scripts only; there is no feature code yet.

| Package      | Purpose                                                     |
| ------------ | ----------------------------------------------------------- |
| `shared`     | Shared types: `Message`, `Thread`, `Digest`, `ChannelEvent` |
| `server`     | Node 20, Fastify, `ws`, `irc-framework`, `better-sqlite3`   |
| `web`        | React + Vite                                                |
| `mcp-server` | MCP server built on `@modelcontextprotocol/sdk`             |

## Prerequisites

- Node.js 20 or newer (`.nvmrc` pins 20)
- npm 10 or newer

## Setup

```sh
npm install
cp .env.example .env     # PowerShell: Copy-Item .env.example .env
npm run irc:up           # starts the dev IRC server on 127.0.0.1:6667 (keep it running)
npm run dev              # builds shared, then runs server and web
```

If your npm blocks install scripts (npm 11.x+ with `allowScripts`), approve the native builds so
`better-sqlite3` compiles: `npm install-scripts approve better-sqlite3 esbuild`, then
`npm rebuild better-sqlite3`.

## Environment

Copy `.env.example` to `.env`.

| Variable      | Description                  | Default                |
| ------------- | ---------------------------- | ---------------------- |
| `IRC_HOST`    | IRC server host              | `localhost`            |
| `IRC_PORT`    | IRC server port              | `6667`                 |
| `LLM_API_KEY` | API key for the LLM provider | (empty)                |
| `DB_PATH`     | SQLite database file         | `./data/irc-reborn.db` |

## IRC protocol layer

Spec: `.kiro/specs/irc-protocol/`. The server connects to IRC with `irc-framework` and streams events to browsers over WebSocket.

- `server/src/irc/`: pure parser, mapper, serializer and backoff, plus `IrcConnection` (reconnects with exponential backoff and jitter).
- `server/src/gateway/`: Fastify + `ws` gateway. Browsers connect to `ws://127.0.0.1:3000/ws` and receive `ServerEvent` JSON. They send `{"type":"send_message","channel":"#general","text":"hi"}` or `{"type":"join_channel","channel":"#general"}`. `GET /health` returns the IRC state.
- Settings come from the environment (see `.env.example`). The server does not read `.env` itself, so export the variables or rely on the defaults, which match the dev IRC server.

Run both: `npm run irc:up` in one terminal, `npm run dev -w server` in another.

## Message store and REST API

Spec: `.kiro/specs/message-store-threads/`. Messages are saved to SQLite at `DB_PATH` (default `./data/irc-reborn.db`, relative to where the server starts; a migration runs at startup) and grouped into threads. Channel names are stored lower-cased.

| Endpoint                                   | Purpose                                                |
| ------------------------------------------ | ------------------------------------------------------ |
| `GET /api/channels?user=`                  | Channels with message and unread counts                |
| `GET /api/messages?channel=&since=&limit=` | Messages in time order. `since` is an ISO 8601 time    |
| `GET /api/threads?channel=&since=&limit=`  | Threads, most recently active first                    |
| `GET /api/threads/:id`                     | One thread with its messages                           |
| `GET /api/search?q=&channel=&limit=`       | Full-text search                                       |
| `POST /api/channels/:name/read`            | Body `{"user"?, "at"?}`. Encode the name: `%23general` |

Errors are `{"error":{"code","message"}}`. Browsers can call the API from the origins in `ALLOWED_ORIGINS`. There is no login yet, so read state belongs to a `user` name that defaults to `default`.

## Catch-up digest

Spec: `.kiro/specs/ai-digest/`. `GET /api/digest?channel=%23general&nick=alice&since=&user=` summarizes the messages since `since`. Without `since`, the window starts at the user's last-seen time for the channel, or 24 hours ago. The response is a `Digest` (see `shared/src/types.ts`) with key topics, decisions, open questions and messages addressed to `nick`. Each item links to message and thread ids.

- `source: "llm"`: written by the model configured with `LLM_PROVIDER` (`anthropic` or `openai`), `LLM_API_KEY` and `LLM_MODEL`.
- `source: "fallback"`: an offline extractive digest. `fallbackReason` says why: `no_api_key`, `llm_error`, `invalid_output` or `empty_window`.

The server does not read `.env` itself, so export `LLM_API_KEY` before starting it. The key and the prompts are never logged. Each digest with a key costs one or two model calls.

## Scripts

Run from the repository root.

| Script              | Action                                                       |
| ------------------- | ------------------------------------------------------------ |
| `npm run dev`       | Build `shared`, then run server (`tsx watch`) and web (Vite) |
| `npm run dev:mcp`   | Run the MCP server in watch mode                             |
| `npm run build`     | Build all packages (`shared` first)                          |
| `npm test`          | Run Vitest in every package                                  |
| `npm run lint`      | ESLint (typescript-eslint strict, type-checked)              |
| `npm run typecheck` | `tsc --noEmit` in every package                              |
| `npm run format`    | Prettier write (`format:check` to verify)                    |
| `npm run irc:up`    | Start the local dev IRC server (Ctrl+C to stop)              |

Use `-w <package>` to target one package, for example `npm run test -w server`.

## Testing

Vitest is the test runner and `fast-check` is available for property-based tests. Name test files
`*.test.ts` next to the source. Packages pass when they have no tests yet.

## Local IRC server

The dev IRC server needs no Docker or other external services. It is a small Node server in
`server/scripts/dev-irc-server.ts`, started with `npm run irc:up` (or `npm run irc:dev -w server`).
It listens on `127.0.0.1:6667`; set `IRC_PORT` to change the port (use the same value in `.env`).

Supported: CAP (no capabilities), NICK, USER, JOIN, PART, PRIVMSG/NOTICE to channels and nicks, TOPIC,
QUIT, PING/PONG and nick changes. Channels are created on first JOIN and state lives in memory.
There is no auth, TLS or channel modes, so use it for development only.

Connect with any IRC client to `localhost:6667`.

Dev only: if a client sends a PRIVMSG or NOTICE with an `@time=<ISO 8601 UTC>` tag, the dev server
relays that tag, and the gateway uses it as the message timestamp. This lets test scripts backdate
messages. Real IRC servers set `time` themselves.

Smoke scripts (run from the repo root with the dev IRC server and `npm run dev -w server` running):

- `npm run smoke:ws -w server`: connects to the WebSocket gateway, prints events and sends one message.
- `npm run smoke:messages -w server`: joins `#general` as `alice` (set `SMOKE_NICK` to change it)
  and sends 12 backdated messages in three topics, including `bob: ...`, `@mentions`, questions and
  "we agreed to ship on Friday". Check `GET /api/threads?channel=%23general`: you should see three
  threads (5, 4 and 3 messages). `GET /api/digest?channel=%23general&nick=bob` lists the messages
  addressed to bob.

## Conventions

- Strict TypeScript, shared settings in `tsconfig.base.json`.
- `server` and `mcp-server` are ESM (`NodeNext`), so relative imports need a `.js` extension.
- `server`, `web` and `mcp-server` import `@irc-reborn/shared`, which resolves to `shared/dist`.
  Run `npm run build -w shared` after changing types (the root scripts do this for you).
