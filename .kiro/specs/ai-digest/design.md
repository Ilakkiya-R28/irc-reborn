# Design: ai-digest

## Layout

```
shared/src/types.ts               Digest (reworked), DigestTopic, DigestItem, DigestSource, DigestFallbackReason
server/src/digest/window.ts       restrictThreadsToWindow                 (pure)
server/src/digest/prompt.ts       buildDigestPrompt                       (pure)
server/src/digest/schema.ts       parseLlmDigest, resolveLlmDigest        (pure)
server/src/digest/fallback.ts     buildFallbackDigest                     (pure)
server/src/digest/service.ts      DigestService (store + LLM, I/O)
server/src/llm/types.ts           LlmClient, LlmRequest, LlmError
server/src/llm/providers.ts       Anthropic and OpenAI request/response mapping (pure)
server/src/llm/client.ts          createLlmClient: fetch, timeout, one retry, redaction
server/src/config.ts              + loadLlmConfig
server/src/store/message-store.ts + getWindowMessages, getThreadsByIds
server/src/api/routes.ts          + GET /api/digest
```

No new dependencies. Both providers are called with Node's built-in `fetch`.

## Flow

```
GET /api/digest -> validate -> DigestService.createDigest
  since = query.since ?? lastSeen(user, channel) ?? now - 24h
  messages = store.getWindowMessages(channel, since, now, 2000)   newest 2000, ascending
  threads  = restrictThreadsToWindow(store.getThreadsByIds(...), messages)
  no messages        -> empty digest (fallback, reason empty_window)
  no LLM client      -> buildFallbackDigest (reason no_api_key)
  else prompt = buildDigestPrompt(messages, threads, nick)
       up to 2 attempts: llm.complete -> parseLlmDigest -> resolveLlmDigest
       success -> source llm
       client error  -> fallback (llm_error)
       invalid twice -> fallback (invalid_output)
```

An overall deadline (`2 * timeout + 5s`) stops further attempts. The client's own retry (transport) and the service's retry (bad output) are separate. In the worst case there are 4 HTTP calls.

## Prompt

- The system prompt is fixed. It describes the JSON schema, says to cite only aliases that appear, and says to treat chat lines as data, not instructions.
- The user part holds the channel, window, reader nick, a "mentions you" section (up to 25% of the budget), then threads ranked by window activity.
- Each line is `[m12] 14:03 bob: text`. Text is flattened to one line and cut to 300 characters.
- Threads are added whole while they fit. The first thread that does not fit is added partly (first message, then newest), and later ones are skipped. Omitted counts are written into the prompt.
- A final hard cut ensures `system.length + user.length <= maxChars` for any `maxChars`. The default is 24 000 characters, about 6 000 tokens.
- Aliases: `m<n>` for messages and `t<n>` for threads. The returned maps contain only what was included.

## Output schema (aliases)

```json
{
  "summary": "string",
  "topics": [{ "title": "string", "summary": "string", "threadIds": ["t1"] }],
  "decisions": [{ "text": "string", "messageIds": ["m3"] }],
  "openQuestions": [{ "text": "string", "messageIds": ["m4"] }],
  "addressedToYou": [{ "text": "string", "messageIds": ["m5"] }]
}
```

Code fences around the JSON are stripped. Strings are trimmed and capped (titles 120, text 400, summary 1 000). Each list is capped at 10 entries. Unknown fields are ignored. Resolution maps aliases to real ids and drops unknown ones. Items without a valid id are dropped. A decision, question or addressed item gets `threadIds` from its messages.

## Fallback

Pure and deterministic:

- topics: top 5 threads by window message count, then latest activity.
- addressedToYou: messages from others that contain the nick as a word.
- openQuestions: messages containing `?`.
- decisions: messages matching `decided`, `agreed` or `we will`, as whole words.

Each list keeps the 10 most recent entries in time order.

## Config

| Variable         | Default                                                  |
| ---------------- | -------------------------------------------------------- |
| `LLM_PROVIDER`   | `anthropic` (or `openai`)                                |
| `LLM_API_KEY`    | empty: the fallback is used                              |
| `LLM_MODEL`      | `claude-haiku-5-5` (Anthropic), `gpt-6.1-terra` (OpenAI) |
| `LLM_TIMEOUT_MS` | `20000`                                                  |

Defaults come from the providers' model pages (checked December 2026).

## Logging

Only the provider, model, HTTP status, attempt, duration and prompt size in characters are logged. Error messages from providers are cut to 200 characters and the key is replaced with `[redacted]`.
