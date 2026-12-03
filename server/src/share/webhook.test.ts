import { describe, expect, it } from 'vitest';
import { postWebhook, redactWebhooks } from './webhook.js';

const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/SECRETSECRET';
const DISCORD_URL = 'https://discord.com/api/webhooks/123/SECRETTOKEN';

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(step: Response | Error | 'hang'): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      init: init ?? {},
    });
    if (step === 'hang') {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    }
    return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
  };
  return { fetch: fetchFn, calls };
}

describe('postWebhook', () => {
  it('posts JSON to the given URL without following redirects', async () => {
    const { fetch, calls } = fakeFetch(new Response('ok', { status: 200 }));
    expect(
      await postWebhook('slack', SLACK_URL, { text: 'hi' }, { timeoutMs: 1000, fetch }),
    ).toEqual({ ok: true, value: { status: 200 } });
    expect(calls[0]?.url).toBe(SLACK_URL);
    expect(calls[0]?.init).toMatchObject({
      method: 'POST',
      body: '{"text":"hi"}',
      redirect: 'error',
    });
  });

  it('reports a rejection with the status and body, but never the URL', async () => {
    const { fetch } = fakeFetch(new Response(`invalid_blocks for ${SLACK_URL}`, { status: 400 }));
    const result = await postWebhook('slack', SLACK_URL, {}, { timeoutMs: 1000, fetch });
    expect(result).toMatchObject({ ok: false, error: { code: 'webhook_failed', status: 400 } });
    expect(JSON.stringify(result)).not.toContain('SECRETSECRET');
    if (!result.ok)
      expect(result.error.message).toBe(
        'Slack rejected the message (HTTP 400: invalid_blocks for [webhook]).',
      );
  });

  it('times out and reports network errors without the URL', async () => {
    const slow = await postWebhook(
      'discord',
      DISCORD_URL,
      {},
      { timeoutMs: 20, fetch: fakeFetch('hang').fetch },
    );
    expect(slow).toEqual({
      ok: false,
      error: { code: 'webhook_timeout', message: 'Discord did not answer within 0 s.' },
    });
    const down = await postWebhook(
      'discord',
      DISCORD_URL,
      {},
      { timeoutMs: 1000, fetch: fakeFetch(new Error(`ENOTFOUND ${DISCORD_URL}`)).fetch },
    );
    expect(down).toMatchObject({ ok: false, error: { code: 'webhook_unreachable' } });
    expect(JSON.stringify(down)).not.toContain('SECRETTOKEN');
  });
});

describe('redactWebhooks', () => {
  it('removes Slack and Discord webhook URLs and secret paths', () => {
    expect(redactWebhooks(`see ${SLACK_URL} and ${DISCORD_URL}`)).toBe(
      'see [webhook] and [webhook]',
    );
    expect(redactWebhooks('path /services/T1/B2/abc and /api/webhooks/1/tok')).toBe(
      'path /[redacted] and /[redacted]',
    );
  });
});
