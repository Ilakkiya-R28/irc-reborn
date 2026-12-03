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

## Conventions

- Strict TypeScript, shared settings in `tsconfig.base.json`.
- `server` and `mcp-server` are ESM (`NodeNext`), so relative imports need a `.js` extension.
- `server`, `web` and `mcp-server` import `@irc-reborn/shared`, which resolves to `shared/dist`.
  Run `npm run build -w shared` after changing types (the root scripts do this for you).
