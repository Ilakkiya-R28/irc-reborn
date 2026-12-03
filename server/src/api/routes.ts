import type { FastifyInstance, FastifyReply } from 'fastify';
import type { DigestService } from '../digest/service.js';
import type { MessageStore } from '../store/message-store.js';
import type { Result } from '../result.js';
import {
  parseBody,
  parseChannel,
  parseLimit,
  parseNick,
  parseSearchQuery,
  parseSince,
  parseThreadId,
  parseUser,
} from './params.js';

export interface ApiOptions {
  /** Browser origins allowed to call the API. */
  allowedOrigins: readonly string[];
  /** Enables GET /api/digest. */
  digest?: DigestService | undefined;
}

const MAX_MESSAGE_LIMIT = 1000;
const MAX_THREAD_LIMIT = 500;
const MAX_SEARCH_LIMIT = 200;

type Query = Record<string, unknown>;

function badRequest(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(400).send({ error: { code: 'invalid_request', message } });
}

/** Return the first failed parse as a message, or undefined if all succeeded. */
function firstError(...results: Result<unknown, string>[]): string | undefined {
  for (const result of results) if (!result.ok) return result.error;
  return undefined;
}

/**
 * Register the REST API on an existing Fastify instance. Call before `listen`.
 * Responses are JSON. Errors look like `{ "error": { "code", "message" } }`.
 */
export function registerApi(app: FastifyInstance, store: MessageStore, options: ApiOptions): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    const origin = request.headers.origin;
    const allowed = origin !== undefined && options.allowedOrigins.includes(origin);
    if (allowed) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      if (allowed) {
        reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        reply.header('Access-Control-Allow-Headers', 'Content-Type');
        reply.header('Access-Control-Max-Age', '600');
      }
      return reply.code(204).send();
    }
    // Block cross-site writes from browsers (CSRF). Non-browser clients send no Origin.
    if (request.method !== 'GET' && origin !== undefined && !allowed) {
      return reply
        .code(403)
        .send({ error: { code: 'forbidden_origin', message: 'Origin not allowed' } });
    }
  });

  app.get('/api/channels', (request, reply) => {
    const query = request.query as Query;
    const user = parseUser(query.user);
    if (!user.ok) return badRequest(reply, user.error);
    return store.getChannels(user.value);
  });

  app.get('/api/messages', (request, reply) => {
    const query = request.query as Query;
    const channel = parseChannel(query.channel);
    const since = parseSince(query.since);
    const limit = parseLimit(query.limit, MAX_MESSAGE_LIMIT);
    if (!channel.ok || !since.ok || !limit.ok) {
      return badRequest(reply, firstError(channel, since, limit) ?? 'Invalid request');
    }
    return store.getMessages(channel.value, { since: since.value, limit: limit.value });
  });

  app.get('/api/threads', (request, reply) => {
    const query = request.query as Query;
    const channel = parseChannel(query.channel);
    const since = parseSince(query.since);
    const limit = parseLimit(query.limit, MAX_THREAD_LIMIT);
    if (!channel.ok || !since.ok || !limit.ok) {
      return badRequest(reply, firstError(channel, since, limit) ?? 'Invalid request');
    }
    return store.getThreads(channel.value, { since: since.value, limit: limit.value });
  });

  app.get('/api/threads/:id', (request, reply) => {
    const id = parseThreadId((request.params as Query).id);
    if (!id.ok) return badRequest(reply, id.error);
    const detail = store.getThread(id.value);
    if (detail === undefined) {
      return reply.code(404).send({ error: { code: 'not_found', message: 'Thread not found' } });
    }
    return detail;
  });

  app.get('/api/search', (request, reply) => {
    const query = request.query as Query;
    const q = parseSearchQuery(query.q);
    const channel = query.channel === undefined ? undefined : parseChannel(query.channel);
    const limit = parseLimit(query.limit, MAX_SEARCH_LIMIT);
    if (!q.ok || channel?.ok === false || !limit.ok) {
      return badRequest(
        reply,
        firstError(q, ...(channel ? [channel] : []), limit) ?? 'Invalid request',
      );
    }
    return store.search(q.value, { channel: channel?.value, limit: limit.value });
  });

  app.post('/api/channels/:name/read', (request, reply) => {
    const channel = parseChannel((request.params as Query).name, 'channel name');
    const body = parseBody(request.body);
    if (!channel.ok) return badRequest(reply, channel.error);
    if (!body.ok) return badRequest(reply, body.error);
    const user = parseUser(body.value.user);
    const at = parseSince(body.value.at, 'at');
    if (!user.ok || !at.ok) return badRequest(reply, firstError(user, at) ?? 'Invalid request');
    const lastSeenAt = store.markRead(user.value, channel.value, at.value);
    return { channel: channel.value, lastSeenAt };
  });

  const digest = options.digest;
  if (digest !== undefined) {
    app.get('/api/digest', async (request, reply) => {
      const query = request.query as Query;
      const channel = parseChannel(query.channel);
      const nick = parseNick(query.nick);
      const since = parseSince(query.since);
      const user = parseUser(query.user);
      if (!channel.ok || !nick.ok || !since.ok || !user.ok) {
        return badRequest(reply, firstError(channel, nick, since, user) ?? 'Invalid request');
      }
      return digest.createDigest({
        channel: channel.value,
        nick: nick.value,
        since: since.value,
        user: user.value,
      });
    });
  }
}
