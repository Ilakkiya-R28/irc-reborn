import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShareResult, ShareTargets } from '@irc-reborn/shared';
import type { ShareConfig } from '../config.js';
import { DigestService } from '../digest/service.js';
import { MessageStore } from '../store/message-store.js';
import { registerApi } from './routes.js';

const NOW = Date.parse('2026-03-02T12:00:00.000Z');
const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/SECRETSECRET';
const ORIGIN = 'http://localhost:5173';

let app: FastifyInstance;
let store: MessageStore;
let posted: { url: string; body: unknown }[];
let logs: string[];

function setup(
  config: Partial<ShareConfig>,
  respond: () => Response = () => new Response('ok'),
): void {
  store = MessageStore.open(':memory:', { now: () => new Date(NOW) });
  store.addMessage({
    id: 'a',
    channel: '#general',
    nick: 'alice',
    text: 'ok, we agreed to ship on Friday',
    timestamp: new Date(NOW - 60_000).toISOString(),
  });
  store.addMessage({
    id: 'b',
    channel: '#general',
    nick: 'alice',
    text: '@bob can you tag it?',
    timestamp: new Date(NOW - 30_000).toISOString(),
  });
  posted = [];
  logs = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    posted.push({ url, body });
    return Promise.resolve(respond());
  };
  const digest = new DigestService({
    store,
    now: () => new Date(NOW),
    logger: { info: () => undefined, warn: () => undefined },
  });
  app = Fastify();
  registerApi(app, store, {
    allowedOrigins: [ORIGIN],
    digest,
    share: {
      config: {
        slackWebhookUrl: undefined,
        discordWebhookUrl: undefined,
        timeoutMs: 1000,
        ...config,
      },
      fetch: fetchFn,
    },
    log: (line) => logs.push(line),
  });
}

afterEach(async () => {
  await app.close();
  store.close();
});

const share = (body: unknown, query = '') =>
  app.inject({
    method: 'POST',
    url: `/api/digest/share${query}`,
    payload: body as object,
    headers: { origin: ORIGIN },
  });

describe('GET /api/digest/share', () => {
  it('reports which targets are configured', async () => {
    setup({ slackWebhookUrl: SLACK_URL });
    const res = await app.inject({ method: 'GET', url: '/api/digest/share' });
    expect(res.json<ShareTargets>()).toEqual({
      slack: { configured: true },
      discord: { configured: false },
    });
    expect(res.body).not.toContain('SECRET');
  });
});

describe('POST /api/digest/share', () => {
  it('posts the formatted digest to the configured Slack webhook', async () => {
    setup({ slackWebhookUrl: SLACK_URL });
    const res = await share({ channel: '#general', nick: 'bob', target: 'slack' });
    expect(res.statusCode).toBe(200);
    expect(res.json<ShareResult>()).toMatchObject({
      target: 'slack',
      dryRun: false,
      sent: true,
      digest: { channel: '#general', source: 'fallback', messageCount: 2 },
    });
    expect(res.json<ShareResult>().payload).toBeUndefined();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe(SLACK_URL);
    expect(JSON.stringify(posted[0]?.body)).toContain('*For bob*');
    expect(res.body).not.toContain('SECRET');
    expect(logs).toEqual(['share target=slack channel=#general sent=true']);
  });

  it('ignores any URL in the request body', async () => {
    setup({ slackWebhookUrl: SLACK_URL });
    await share({
      channel: '#general',
      target: 'slack',
      url: 'https://evil.example/hook',
      webhookUrl: 'https://evil.example',
    });
    expect(posted.map((p) => p.url)).toEqual([SLACK_URL]);
  });

  it('returns 400 when the target is not configured, without building a digest', async () => {
    setup({ slackWebhookUrl: SLACK_URL });
    const res = await share({ channel: '#general', target: 'discord' });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string; message: string } }>().error).toEqual({
      code: 'webhook_not_configured',
      message:
        'Discord sharing is not configured. Set DISCORD_WEBHOOK_URL on the server, or add ?dryRun=true to preview the payload.',
    });
    expect(posted).toHaveLength(0);
  });

  it('returns the payload without sending in dry-run mode, configured or not', async () => {
    setup({ slackWebhookUrl: SLACK_URL });
    for (const target of ['discord', 'slack'] as const) {
      const res = await share({ channel: '#general', target }, '?dryRun=true');
      expect(res.statusCode).toBe(200);
      const body = res.json<ShareResult>();
      expect(body).toMatchObject({ target, dryRun: true, sent: false });
      expect(body.payload).toBeDefined();
    }
    const discord = await share({ channel: '#general', target: 'discord' }, '?dryRun=1');
    expect(discord.json<ShareResult>().payload).toMatchObject({ allowed_mentions: { parse: [] } });
    expect(posted).toHaveLength(0);
  });

  it('maps webhook failures to 502 without leaking the URL', async () => {
    setup(
      { slackWebhookUrl: SLACK_URL },
      () => new Response(`no_service ${SLACK_URL}`, { status: 404 }),
    );
    const res = await share({ channel: '#general', target: 'slack' });
    expect(res.statusCode).toBe(502);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('webhook_failed');
    expect(res.body).not.toContain('SECRET');
    expect(logs.join('\n')).not.toContain('SECRET');
  });

  it.each([
    [{ target: 'slack' }, ''],
    [{ channel: 'general', target: 'slack' }, ''],
    [{ channel: '#general', target: 'teams' }, ''],
    [{ channel: '#general' }, ''],
    [{ channel: '#general', target: 'slack', nick: 'bad nick' }, ''],
    [{ channel: '#general', target: 'slack', since: 'yesterday' }, ''],
    [{ channel: '#general', target: 'slack' }, '?dryRun=maybe'],
    [[1, 2], ''],
  ])('rejects %j %s with 400', async (body, query) => {
    setup({ slackWebhookUrl: SLACK_URL });
    const res = await share(body, query);
    expect(res.statusCode).toBe(400);
    expect(posted).toHaveLength(0);
  });

  it('refuses cross-site requests', async () => {
    setup({ slackWebhookUrl: SLACK_URL });
    const res = await app.inject({
      method: 'POST',
      url: '/api/digest/share',
      payload: { channel: '#general', target: 'slack' },
      headers: { origin: 'http://evil.example' },
    });
    expect(res.statusCode).toBe(403);
    expect(posted).toHaveLength(0);
  });
});
