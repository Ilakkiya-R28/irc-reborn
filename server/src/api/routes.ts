import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ShareResult, ShareTarget, ShareTargets } from '@irc-reborn/shared';
import type { ShareConfig } from '../config.js';
import type { DigestService } from '../digest/service.js';
import { formatDigestForDiscord, formatDigestForSlack } from '../share/format.js';
import { postWebhook } from '../share/webhook.js';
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
  /** Enables GET /api/digest and the share endpoints. */
  digest?: DigestService | undefined;
  /** Webhook settings for POST /api/digest/share. Without it, only dry runs work. */
  share?: { config: ShareConfig; fetch?: typeof fetch } | undefined;
  /** Logs one line per share. Never receives webhook URLs. */
  log?: (message: string) => void;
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

    const shareConfig = options.share?.config;
    const webhookFor = (target: ShareTarget): string | undefined =>
      target === 'slack' ? shareConfig?.slackWebhookUrl : shareConfig?.discordWebhookUrl;
    const log =
      options.log ??
      ((message: string): void => {
        console.log(message);
      });

    app.get('/api/digest/share', (): ShareTargets => ({
      slack: { configured: webhookFor('slack') !== undefined },
      discord: { configured: webhookFor('discord') !== undefined },
    }));

    app.post('/api/digest/share', async (request, reply) => {
      const dryRun = parseDryRun((request.query as Query).dryRun);
      const body = parseBody(request.body);
      if (!dryRun.ok) return badRequest(reply, dryRun.error);
      if (!body.ok) return badRequest(reply, body.error);
      const channel = parseChannel(body.value.channel);
      const since = parseSince(body.value.since);
      const nick = body.value.nick === undefined ? undefined : parseNick(body.value.nick);
      const target = parseTarget(body.value.target);
      if (!channel.ok || !since.ok || nick?.ok === false || !target.ok) {
        return badRequest(
          reply,
          firstError(channel, since, ...(nick ? [nick] : []), target) ?? 'Invalid request',
        );
      }

      // Only the configured URL is ever used; any URL in the request body is ignored.
      const url = webhookFor(target.value);
      if (url === undefined && !dryRun.value) {
        const variable = target.value === 'slack' ? 'SLACK_WEBHOOK_URL' : 'DISCORD_WEBHOOK_URL';
        return reply.code(400).send({
          error: {
            code: 'webhook_not_configured',
            message: `${target.value === 'slack' ? 'Slack' : 'Discord'} sharing is not configured. Set ${variable} on the server, or add ?dryRun=true to preview the payload.`,
          },
        });
      }

      const built = await digest.createDigest({
        channel: channel.value,
        nick: nick?.value ?? '',
        since: since.value,
        user: 'default',
      });
      const payload =
        target.value === 'slack' ? formatDigestForSlack(built) : formatDigestForDiscord(built);
      const summary: ShareResult['digest'] = {
        id: built.id,
        channel: built.channel,
        source: built.source,
        ...(built.fallbackReason === undefined ? {} : { fallbackReason: built.fallbackReason }),
        messageCount: built.messageCount,
        from: built.from,
        to: built.to,
      };

      if (dryRun.value || url === undefined) {
        const result: ShareResult = {
          target: target.value,
          dryRun: true,
          sent: false,
          digest: summary,
          payload: { ...payload },
        };
        return result;
      }

      const sent = await postWebhook(target.value, url, payload, {
        timeoutMs: shareConfig?.timeoutMs ?? 10_000,
        ...(options.share?.fetch === undefined ? {} : { fetch: options.share.fetch }),
      });
      log(
        `share target=${target.value} channel=${built.channel} sent=${String(sent.ok)}${sent.ok ? '' : ` code=${sent.error.code}`}`,
      );
      if (!sent.ok) {
        return reply
          .code(sent.error.code === 'webhook_timeout' ? 504 : 502)
          .send({ error: { code: sent.error.code, message: sent.error.message } });
      }
      const result: ShareResult = {
        target: target.value,
        dryRun: false,
        sent: true,
        digest: summary,
      };
      return result;
    });
  }
}

function parseDryRun(value: unknown): Result<boolean, string> {
  if (value === undefined || value === 'false' || value === '0') return { ok: true, value: false };
  if (value === 'true' || value === '1' || value === '') return { ok: true, value: true };
  return { ok: false, error: 'dryRun must be true or false' };
}

function parseTarget(value: unknown): Result<ShareTarget, string> {
  return value === 'slack' || value === 'discord'
    ? { ok: true, value }
    : { ok: false, error: 'target must be "slack" or "discord"' };
}
