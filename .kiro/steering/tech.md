# Tech

## Stack

- **Language:** TypeScript in strict mode. Never use `any`; use `unknown` and narrow it.
- **Server:** Fastify and `ws` (WebSocket).
- **IRC:** `irc-framework`.
- **Storage:** `better-sqlite3`.
- **Web:** React and Vite.
- **MCP:** `@modelcontextprotocol/sdk`.
- **Tests:** Vitest and `fast-check`.
- **Lint and format:** ESLint (typescript-eslint strict, type-checked) and Prettier.

## Rules

- All IRC parsing and thread-grouping logic must be pure functions with no I/O. Keep sockets, the database, the clock and randomness outside them and pass in plain data. Cover these functions with `fast-check` property tests where practical.
- Secrets only come from environment variables (see `.env.example`). Never put them in code, logs or committed files.
- Use the exact dependency versions already in the `package.json` files and `package-lock.json`. Do not upgrade or downgrade any dependency without asking the user first.
- ESM only. Every package sets `"type": "module"`. In `server`, `shared` and `mcp-server` (NodeNext), relative imports must use the `.js` extension, for example `import { x } from './x.js'`. `web` uses Vite with Bundler resolution but is still ESM.
- Do not add Docker or any other external service dependency.

## Local development

- The local IRC server is the Node script `server/scripts/dev-irc-server.ts`. Start it with `npm run irc:up`. It listens on `127.0.0.1` and reads `IRC_PORT`, default 6667.
- If the `better-sqlite3` native binding is missing, run `npm rebuild better-sqlite3`.
- npm blocks install scripts by default here. Packages that need a build step are listed in `allowScripts` in the root `package.json`.
- `shared` is consumed from `shared/dist`. Build it first with `npm run build -w shared`. The root scripts do this for you.

## Scripts (run from the repo root)

- `npm run dev`, `npm run build`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run format`
- Target one package with `-w <package>`, for example `npm run test -w server`.
