import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Message } from '@irc-reborn/shared';
import { MessageStore } from '../store/message-store.js';
import { registerApi } from './routes.js';

const BASE = Date.parse('2026-03-01T12:00:00.000Z');
const MIN = 60_000;
const ORIGIN = 'http://localhost:5173';

let app: FastifyInstance;
let store: MessageStore;
let seeded: Message[];

function seed(
  id: string,
  nick: string,
  text: string,
  offsetMs: number,
  channel = '#general',
): Message {
  const stored = store.addMessage({
    id,
    channel,
    nick,
    text,
    timestamp: new Date(BASE + offsetMs).toISOString(),
  });
  if (!stored) throw new Error('seed failed');
  return stored;
}

beforeEach(() => {
  store = MessageStore.open(':memory:', { now: () => new Date(BASE + 24 * 60 * MIN) });
  seeded = [
    seed('m1', 'alice', 'deploy is broken', 0),
    seed('m2', 'bob', 'looking now', MIN),
    seed('m3', 'carol', 'new topic about lunch', 30 * MIN),
    seed('m4', 'dave', 'hello from elsewhere', 31 * MIN, '#other'),
  ];
  app = Fastify();
  registerApi(app, store, { allowedOrigins: [ORIGIN] });
});

afterEach(async () => {
  await app.close();
  store.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });
const errorCode = (body: string): string =>
  (JSON.parse(body) as { error: { code: string } }).error.code;

describe('GET /api/channels', () => {
  it('lists channels with unread counts', async () => {
    const res = await get('/api/channels');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject([
      { name: '#general', messageCount: 3, unreadCount: 3 },
      { name: '#other', messageCount: 1, unreadCount: 1 },
    ]);
  });

  it('rejects an invalid user', async () => {
    const res = await get('/api/channels?user=bad%20user');
    expect(res.statusCode).toBe(400);
    expect(errorCode(res.body)).toBe('invalid_request');
  });
});

describe('GET /api/messages', () => {
  it('returns messages for a channel', async () => {
    const res = await get('/api/messages?channel=%23general');
    expect(res.statusCode).toBe(200);
    expect(res.json<Message[]>().map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('filters by since and limit', async () => {
    const since = encodeURIComponent(seeded[0]?.timestamp ?? '');
    const res = await get(`/api/messages?channel=%23general&since=${since}&limit=1`);
    expect(res.json<Message[]>().map((m) => m.id)).toEqual(['m2']);
  });

  it.each([
    '/api/messages',
    '/api/messages?channel=general',
    '/api/messages?channel=%23a%20b',
    '/api/messages?channel=%23a&channel=%23b',
    '/api/messages?channel=%23general&since=yesterday',
    '/api/messages?channel=%23general&since=2026-13-45T99:00:00Z',
    '/api/messages?channel=%23general&limit=0',
    '/api/messages?channel=%23general&limit=99999',
    '/api/messages?channel=%23general&limit=abc',
  ])('rejects %s with 400', async (url) => {
    const res = await get(url);
    expect(res.statusCode).toBe(400);
    expect(errorCode(res.body)).toBe('invalid_request');
  });
});

describe('GET /api/threads', () => {
  it('lists threads, newest first', async () => {
    const res = await get('/api/threads?channel=%23general');
    expect(res.statusCode).toBe(200);
    expect(res.json<{ messageIds: string[] }[]>().map((t) => t.messageIds)).toEqual([
      ['m3'],
      ['m1', 'm2'],
    ]);
  });

  it('filters by since', async () => {
    const since = encodeURIComponent(seeded[1]?.timestamp ?? '');
    const res = await get(`/api/threads?channel=%23general&since=${since}`);
    expect(res.json<{ messageIds: string[] }[]>().map((t) => t.messageIds)).toEqual([['m3']]);
  });

  it('requires a valid channel', async () => {
    expect((await get('/api/threads')).statusCode).toBe(400);
  });
});

describe('GET /api/threads/:id', () => {
  it('returns a thread and its messages', async () => {
    const res = await get('/api/threads/t_m1');
    expect(res.statusCode).toBe(200);
    const body = res.json<{ thread: { id: string }; messages: Message[] }>();
    expect(body.thread.id).toBe('t_m1');
    expect(body.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('returns 404 for an unknown thread', async () => {
    const res = await get('/api/threads/nope');
    expect(res.statusCode).toBe(404);
    expect(errorCode(res.body)).toBe('not_found');
  });
});

describe('GET /api/search', () => {
  it('finds messages', async () => {
    const res = await get('/api/search?q=deploy');
    expect(res.json<Message[]>().map((m) => m.id)).toEqual(['m1']);
  });

  it('can be limited to a channel', async () => {
    expect((await get('/api/search?q=hello&channel=%23general')).json()).toEqual([]);
    expect((await get('/api/search?q=hello&channel=%23other')).json<Message[]>().length).toBe(1);
  });

  it('handles search syntax safely and requires q', async () => {
    expect((await get('/api/search?q=%22%20AND%20(')).statusCode).toBe(200);
    expect((await get('/api/search')).statusCode).toBe(400);
    expect((await get('/api/search?q=%20%20')).statusCode).toBe(400);
    expect((await get(`/api/search?q=${'a'.repeat(201)}`)).statusCode).toBe(400);
    expect((await get('/api/search?q=a&channel=nochannel')).statusCode).toBe(400);
  });
});

describe('POST /api/channels/:name/read', () => {
  const post = (url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url,
      headers,
      ...(payload === undefined ? {} : { payload }),
    });

  it('marks a channel as read and reduces unread counts', async () => {
    const res = await post('/api/channels/%23general/read', { at: seeded[1]?.timestamp });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ channel: '#general', lastSeenAt: seeded[1]?.timestamp });

    const channels = (await get('/api/channels')).json<{ name: string; unreadCount: number }[]>();
    expect(channels.find((c) => c.name === '#general')?.unreadCount).toBe(1);
  });

  it('defaults to now and works without a body', async () => {
    const res = await post('/api/channels/%23general/read');
    expect(res.statusCode).toBe(200);
    expect(res.json<{ lastSeenAt: string }>().lastSeenAt).toBe(
      new Date(BASE + 24 * 60 * MIN).toISOString(),
    );
  });

  it('keeps read state per user', async () => {
    await post('/api/channels/%23general/read', { user: 'zoe' });
    const channels = (await get('/api/channels?user=zoe')).json<
      {
        name: string;
        lastSeenAt?: string;
      }[]
    >();
    expect(channels.find((c) => c.name === '#general')?.lastSeenAt).toBeDefined();
    const other = (await get('/api/channels')).json<{ name: string; lastSeenAt?: string }[]>();
    expect(other.find((c) => c.name === '#general')?.lastSeenAt).toBeUndefined();
  });

  it.each([
    ['/api/channels/general/read', {}],
    ['/api/channels/%23general/read', { at: 'soon' }],
    ['/api/channels/%23general/read', { user: 'bad user' }],
    ['/api/channels/%23general/read', [1, 2]],
  ])('rejects %s %j with 400', async (url, body) => {
    expect((await post(url, body)).statusCode).toBe(400);
  });
});

describe('CORS and cross-site protection', () => {
  it('allows configured origins and answers preflight', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/channels/%23general/read',
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(res.headers['access-control-allow-methods']).toContain('POST');
  });

  it('adds the CORS header on normal responses', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/channels',
      headers: { origin: ORIGIN },
    });
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
  });

  it('gives other origins no CORS header and blocks their writes', async () => {
    const evil = { origin: 'http://evil.example' };
    const read = await app.inject({ method: 'GET', url: '/api/channels', headers: evil });
    expect(read.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/channels/%23general/read',
      headers: evil,
    });
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    const write = await app.inject({
      method: 'POST',
      url: '/api/channels/%23general/read',
      headers: evil,
    });
    expect(write.statusCode).toBe(403);
    expect(store.getLastSeen('default', '#general')).toBeUndefined();
  });
});
