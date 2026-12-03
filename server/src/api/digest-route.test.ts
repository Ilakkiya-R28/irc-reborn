import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Digest } from '@irc-reborn/shared';
import { DigestService } from '../digest/service.js';
import { ok } from '../result.js';
import { MessageStore } from '../store/message-store.js';
import { registerApi } from './routes.js';

const NOW = Date.parse('2026-03-02T12:00:00.000Z');
const silent = { info: () => undefined, warn: () => undefined };

let app: FastifyInstance;
let store: MessageStore;

function setup(withLlm: boolean): void {
  store = MessageStore.open(':memory:', { now: () => new Date(NOW) });
  store.addMessage({
    id: 'a',
    channel: '#general',
    nick: 'bob',
    text: 'alice: are you there?',
    timestamp: new Date(NOW - 60_000).toISOString(),
  });
  const llm = withLlm
    ? {
        provider: 'openai' as const,
        model: 'test',
        complete: () =>
          Promise.resolve(
            ok(
              JSON.stringify({
                summary: 'One ping.',
                topics: [],
                decisions: [],
                openQuestions: [],
                addressedToYou: [{ text: 'bob pinged you', messageIds: ['m1'] }],
              }),
            ),
          ),
      }
    : undefined;
  const digest = new DigestService({ store, llm, now: () => new Date(NOW), logger: silent });
  app = Fastify();
  registerApi(app, store, { allowedOrigins: [], digest });
}

afterEach(async () => {
  await app.close();
  store.close();
});

describe('GET /api/digest', () => {
  describe('with an LLM', () => {
    beforeEach(() => {
      setup(true);
    });

    it('returns an LLM digest', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/digest?channel=%23general&nick=alice',
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<Digest>();
      expect(body).toMatchObject({
        source: 'llm',
        channel: '#general',
        nick: 'alice',
        summary: 'One ping.',
        messageCount: 1,
      });
      expect(body.addressedToYou[0]?.messageIds).toEqual(['a']);
    });
  });

  describe('without an LLM', () => {
    beforeEach(() => {
      setup(false);
    });

    it('returns a fallback digest', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/digest?channel=%23general&nick=alice&since=2026-03-02T00:00:00Z',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<Digest>()).toMatchObject({
        source: 'fallback',
        fallbackReason: 'no_api_key',
        from: '2026-03-02T00:00:00.000Z',
      });
    });

    it.each([
      '/api/digest?nick=alice',
      '/api/digest?channel=%23general',
      '/api/digest?channel=general&nick=alice',
      '/api/digest?channel=%23general&nick=bad%20nick',
      '/api/digest?channel=%23general&nick=alice&since=yesterday',
      '/api/digest?channel=%23general&nick=alice&user=bad%20user',
    ])('rejects %s with 400', async (url) => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('invalid_request');
    });
  });
});
