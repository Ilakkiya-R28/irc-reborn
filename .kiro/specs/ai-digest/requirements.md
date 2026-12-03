# Requirements: ai-digest

Scope: the "Catch me up" digest in `/server`. It does not include UI.

## 1. Digest service

1. Given a channel, a reader nick and an optional `since`, the service SHALL load the messages and threads in the window `(since, now]` and return a structured `Digest`.
2. WHEN `since` is missing, THEN it SHALL default to the user's last-seen time for the channel, or to 24 hours ago if the user has never read it.
3. Threads in the digest SHALL contain only the message ids that fall inside the window.
4. WHEN the window has no messages, THEN the service SHALL return an empty digest without calling the LLM.

## 2. Prompt building

1. `buildDigestPrompt(messages, threads, nick, options)` SHALL be a pure function that returns the prompt text and the ids it included.
2. The total prompt size (system plus user text, in characters) SHALL never exceed `options.maxChars`.
3. WHEN the window is too large, THEN the prompt SHALL keep the most active threads (by message count in the window, then most recent activity) and drop the rest. Messages that mention the reader SHALL be kept in their own section first.
4. Messages SHALL be referred to by short aliases (`m1`, `t1`) that map back to real ids. Message text SHALL be treated as untrusted data.

## 3. LLM client

1. A provider interface SHALL support Anthropic and OpenAI, selected by `LLM_PROVIDER`, with the key in `LLM_API_KEY` and the model in `LLM_MODEL`.
2. Each request SHALL have a timeout (`LLM_TIMEOUT_MS`) and SHALL be retried once on a timeout, network error, HTTP 429 or HTTP 5xx.
3. The API key and full prompts SHALL never be logged or included in error messages.
4. The client SHALL never throw. It SHALL return a result.

## 4. Output validation

1. The LLM SHALL return JSON with: a summary, key topics (title, one-line summary, thread ids), decisions, open questions, and items addressed to the reader's nick (with message ids).
2. The output SHALL be validated. WHEN it is not valid JSON or does not match the schema, THEN the service SHALL ask once more, and THEN fall back.
3. Ids that are not in the prompt window SHALL be removed. An item left with no valid ids SHALL be dropped.

## 5. Offline fallback

1. WHEN no API key is set, or the LLM fails, THEN the service SHALL build an extractive digest from: top threads by activity, messages containing the reader's nick, messages with a question mark, and messages containing "decided", "agreed" or "we will".
2. The response SHALL say which source produced it (`llm` or `fallback`) and why it fell back.

## 6. REST API

1. `GET /api/digest?channel=&nick=&since=&user=` SHALL return a `Digest`. `channel` and `nick` are required.
2. Invalid input SHALL return 400 with a JSON error.

## 7. Shared types

The shared `Digest` type SHALL be updated with the new structure, including `source`.

## 8. Testing

1. Unit tests for prompt building, schema validation and the fallback, using a mocked LLM client.
2. Property tests: a digest never references message or thread ids outside the requested window or that do not exist, and a prompt never exceeds the size limit.
