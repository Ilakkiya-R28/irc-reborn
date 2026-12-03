# Tasks: ai-digest

- [x] 1. Rework `Digest` in `/shared`: `source`, `fallbackReason`, topics, decisions, open questions, addressed items (requirement 7)
- [x] 2. Store: `getWindowMessages` (newest N in a window) and `getThreadsByIds` (requirement 1)
- [x] 3. `buildWindow` and `rankThreads` (requirement 1.3)
- [x] 4. `buildDigestPrompt` with aliases, a mentions section, activity-ranked truncation and a hard size limit (requirement 2)
- [x] 5. `parseLlmDigest`, `resolveLlmDigest` and `restrictToWindow` (requirement 4)
- [x] 6. `buildFallbackDigest` (requirement 5)
- [x] 7. LLM client: Anthropic and OpenAI over `fetch`, timeout, one retry, redaction; `loadLlmConfig` (requirement 3)
- [x] 8. `DigestService`: default window, LLM with one output retry and a deadline, fallback (requirements 1, 4, 5)
- [x] 9. `GET /api/digest` and wiring in `server/src/index.ts` (requirement 6)
- [x] 10. `.env.example` and README
- [x] 11. Unit tests: prompt, schema, fallback, client, service with a mocked LLM, route, config (requirement 8.1)
- [x] 12. Property tests: no ids outside the window, prompt within the size limit, threads kept by activity (requirement 8.2)
