import { describe, expect, it } from 'vitest';
import { createLlmClient, redact, type LlmClientConfig } from './client.js';
import { buildRequest, parseResponse } from './providers.js';
import type { Logger } from './types.js';

const KEY = 'sk-test-SECRET-key-1234567890';
const request = { system: 'SYSTEM PROMPT TEXT', user: 'USER PROMPT TEXT', maxOutputTokens: 100 };

interface Call {
  url: string;
  init: RequestInit;
}

/** Fake fetch that returns scripted responses or errors in order. */
function fakeFetch(steps: (Response | Error | 'hang')[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    const step = steps.shift();
    if (step === 'hang') {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    }
    if (step instanceof Error) return Promise.reject(step);
    return Promise.resolve(step ?? new Response('{}', { status: 500 }));
  };
  return { fetch: fetchFn, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function capture(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return { lines, info: (m) => lines.push(m), warn: (m) => lines.push(m) };
}

const anthropic: LlmClientConfig = {
  provider: 'anthropic',
  apiKey: KEY,
  model: 'claude-haiku-5-5',
  timeoutMs: 1000,
};
const noSleep = (): Promise<void> => Promise.resolve();

describe('providers', () => {
  it('builds an Anthropic Messages request', () => {
    expect(buildRequest('anthropic', 'm', request)).toEqual({
      url: 'https://api.anthropic.com/v1/messages',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: {
        model: 'm',
        max_tokens: 100,
        system: 'SYSTEM PROMPT TEXT',
        messages: [{ role: 'user', content: 'USER PROMPT TEXT' }],
      },
    });
  });

  it('builds an OpenAI Chat Completions request in JSON mode', () => {
    expect(buildRequest('openai', 'm', request).body).toEqual({
      model: 'm',
      max_completion_tokens: 100,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'SYSTEM PROMPT TEXT' },
        { role: 'user', content: 'USER PROMPT TEXT' },
      ],
    });
  });

  it('parses replies and rejects odd shapes', () => {
    expect(
      parseResponse('anthropic', {
        content: [
          { type: 'thinking', thinking: 'x' },
          { type: 'text', text: '{"a":1}' },
        ],
      }),
    ).toEqual({ ok: true, value: '{"a":1}' });
    expect(parseResponse('anthropic', { content: [] }).ok).toBe(false);
    expect(parseResponse('openai', { choices: [{ message: { content: '{}' } }] })).toEqual({
      ok: true,
      value: '{}',
    });
    expect(
      parseResponse('openai', { choices: [{ message: { content: null, refusal: 'no' } }] }).ok,
    ).toBe(false);
    expect(parseResponse('openai', 'nope').ok).toBe(false);
  });
});

describe('createLlmClient', () => {
  it('sends the key in the provider header and returns the text', async () => {
    const { fetch, calls } = fakeFetch([json({ content: [{ type: 'text', text: 'hi' }] })]);
    const client = createLlmClient(anthropic, { fetch, logger: capture(), sleep: noSleep });
    expect(await client.complete(request)).toEqual({ ok: true, value: 'hi' });
    expect((calls[0]?.init.headers as Record<string, string>)['x-api-key']).toBe(KEY);

    const openai = fakeFetch([json({ choices: [{ message: { content: 'yo' } }] })]);
    const other = createLlmClient(
      { ...anthropic, provider: 'openai' },
      { fetch: openai.fetch, logger: capture(), sleep: noSleep },
    );
    await other.complete(request);
    expect(openai.calls[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect((openai.calls[0]?.init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${KEY}`,
    );
  });

  it('retries once on 5xx, 429 and network errors', async () => {
    for (const first of [
      json({}, 503),
      json({}, 429, { 'retry-after': '1' }),
      new Error('ECONNRESET'),
    ]) {
      const { fetch, calls } = fakeFetch([
        first,
        json({ content: [{ type: 'text', text: 'ok' }] }),
      ]);
      const waits: number[] = [];
      const client = createLlmClient(anthropic, {
        fetch,
        logger: capture(),
        sleep: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      });
      expect(await client.complete(request)).toEqual({ ok: true, value: 'ok' });
      expect(calls).toHaveLength(2);
      expect(waits).toHaveLength(1);
    }
  });

  it('does not retry a 4xx error and gives up after the second failure', async () => {
    const bad = fakeFetch([json({ error: { message: 'invalid model' } }, 400)]);
    const client = createLlmClient(anthropic, {
      fetch: bad.fetch,
      logger: capture(),
      sleep: noSleep,
    });
    expect(await client.complete(request)).toEqual({
      ok: false,
      error: { code: 'http', message: 'HTTP 400: invalid model', status: 400 },
    });
    expect(bad.calls).toHaveLength(1);

    const down = fakeFetch([json({}, 500), json({}, 502)]);
    const second = createLlmClient(anthropic, {
      fetch: down.fetch,
      logger: capture(),
      sleep: noSleep,
    });
    expect(await second.complete(request)).toMatchObject({ ok: false, error: { status: 502 } });
    expect(down.calls).toHaveLength(2);
  });

  it('times out each attempt and retries once', async () => {
    const { fetch, calls } = fakeFetch(['hang', 'hang']);
    const client = createLlmClient(
      { ...anthropic, timeoutMs: 20 },
      { fetch, logger: capture(), sleep: noSleep },
    );
    expect(await client.complete(request)).toMatchObject({ ok: false, error: { code: 'timeout' } });
    expect(calls).toHaveLength(2);
  });

  it('stops when the caller aborts', async () => {
    const { fetch, calls } = fakeFetch(['hang', 'hang']);
    const client = createLlmClient(
      { ...anthropic, timeoutMs: 5000 },
      { fetch, logger: capture(), sleep: noSleep },
    );
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 10);
    expect(await client.complete({ ...request, signal: controller.signal })).toMatchObject({
      ok: false,
      error: { code: 'aborted' },
    });
    expect(calls).toHaveLength(1);
  });

  it('never logs or returns the key or the prompts', async () => {
    const logger = capture();
    const { fetch } = fakeFetch([
      json(
        {
          error: { message: `bad key ${KEY} for USER PROMPT TEXT? no: Incorrect API key provided` },
        },
        500,
      ),
      new Error(`connect failed with ${KEY}`),
    ]);
    const client = createLlmClient(anthropic, { fetch, logger, sleep: noSleep });
    const result = await client.complete(request);
    const everything = JSON.stringify(result) + logger.lines.join('\n');
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain('SYSTEM PROMPT TEXT');
    expect(logger.lines.some((l) => l.includes('prompt_chars=34'))).toBe(true);
  });

  it('returns an error for a reply that is not JSON', async () => {
    const { fetch } = fakeFetch([new Response('<html>oops</html>', { status: 200 })]);
    const client = createLlmClient(anthropic, { fetch, logger: capture(), sleep: noSleep });
    expect(await client.complete(request)).toMatchObject({
      ok: false,
      error: { code: 'bad_response' },
    });
  });
});

describe('redact', () => {
  it('removes the key and key-like strings and caps the length', () => {
    expect(redact(`x ${KEY} y`, KEY)).toBe('x [redacted] y');
    expect(redact('token sk-abcdefghijklmnop', 'other-key-xyz')).toBe('token [redacted]');
    expect(redact('a'.repeat(500), KEY).length).toBeLessThanOrEqual(201);
  });
});
