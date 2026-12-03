# Structure

## Layout

npm workspaces monorepo.

```
irc-reborn/
├── shared/       @irc-reborn/shared      Shared types (Message, Thread, Digest, ChannelEvent)
├── server/       @irc-reborn/server      Fastify + ws + irc-framework + better-sqlite3
│   ├── src/        Application code
│   └── scripts/    Dev tooling, including dev-irc-server.ts
├── web/          @irc-reborn/web         React + Vite UI
├── mcp-server/   @irc-reborn/mcp-server  MCP server
├── .kiro/steering/                       Project guidance
├── tsconfig.base.json                    Shared strict compiler settings
└── eslint.config.js, .prettierrc.json    Shared lint and format config
```

## Rule: shared types live only in `/shared`

Any type used by more than one package (messages, threads, digests, channel events, and WebSocket or API payloads) is defined in `shared/src` and exported from `shared/src/index.ts`. Other packages import it from `@irc-reborn/shared`. Do not duplicate or redefine these types in `server`, `web` or `mcp-server`. Types used by a single package stay in that package.

`shared` holds types only, with no runtime dependencies.

## Dependencies between packages

`server`, `web` and `mcp-server` may depend on `shared`. They must not import from each other.

## Naming conventions

- Files and folders: `kebab-case` (`thread-grouping.ts`). React components: `PascalCase.tsx` (`CatchMeUp.tsx`).
- Tests sit next to the source as `*.test.ts`, or `*.test.tsx` for components.
- Types, interfaces, classes and React components: `PascalCase`. Do not prefix interfaces with `I`.
- Variables and functions: `camelCase`. Constants: `UPPER_SNAKE_CASE`.
- Prefer named exports over default exports.
- Pure logic (IRC parsing, thread grouping) goes in its own modules, separate from I/O code, so it is easy to test.
- Package names use the `@irc-reborn/` scope.
- Environment variables: `UPPER_SNAKE_CASE`, documented in `.env.example`.
