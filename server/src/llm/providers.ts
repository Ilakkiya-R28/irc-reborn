import { err, ok, type Result } from '../result.js';
import type { LlmProvider, LlmRequest } from './types.js';

export interface HttpRequestSpec {
  url: string;
  /** Headers without the API key; the client adds it. */
  headers: Record<string, string>;
  body: unknown;
}

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

export const DEFAULT_MODELS: Readonly<Record<LlmProvider, string>> = {
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-6.1-terra',
};

/** Build the HTTP request for a provider. Pure. */
export function buildRequest(
  provider: LlmProvider,
  model: string,
  request: LlmRequest,
): HttpRequestSpec {
  if (provider === 'anthropic') {
    return {
      url: ANTHROPIC_URL,
      headers: { 'content-type': 'application/json', 'anthropic-version': ANTHROPIC_VERSION },
      body: {
        model,
        max_tokens: request.maxOutputTokens,
        system: request.system,
        messages: [{ role: 'user', content: request.user }],
      },
    };
  }
  return {
    url: OPENAI_URL,
    headers: { 'content-type': 'application/json' },
    body: {
      model,
      max_completion_tokens: request.maxOutputTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
    },
  };
}

/** The header that carries the API key for a provider. */
export function authHeader(provider: LlmProvider, apiKey: string): Record<string, string> {
  return provider === 'anthropic' ? { 'x-api-key': apiKey } : { authorization: `Bearer ${apiKey}` };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Pull the reply text out of a provider's JSON response. Pure; never throws. */
export function parseResponse(provider: LlmProvider, data: unknown): Result<string, string> {
  if (!isRecord(data)) return err('response is not a JSON object');
  if (provider === 'anthropic') {
    if (!Array.isArray(data.content)) return err('response has no content');
    // Only text blocks; thinking or tool blocks are skipped.
    const text = data.content
      .filter(
        (block): block is { type: 'text'; text: string } =>
          isRecord(block) && block.type === 'text' && typeof block.text === 'string',
      )
      .map((block) => block.text)
      .join('');
    return text === '' ? err('response has no text') : ok(text);
  }
  const choice: unknown = Array.isArray(data.choices) ? data.choices[0] : undefined;
  const message = isRecord(choice) ? choice.message : undefined;
  if (!isRecord(message)) return err('response has no message');
  if (typeof message.refusal === 'string' && message.refusal !== '') return err('model refused');
  return typeof message.content === 'string' && message.content !== ''
    ? ok(message.content)
    : err('response has no text');
}

/** Extract a provider's error message from an error body, if any. Pure. */
export function errorMessageOf(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  const error = data.error;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  return typeof data.message === 'string' ? data.message : undefined;
}
