import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Digest, Message } from '@irc-reborn/shared';
import { err, ok, type Result } from '../result.js';
import type { LlmClient, LlmError, LlmRequest, Logger } from '../llm/types.js';
import { MessageStore } from '../store/message-store.js';
import { DigestService, type DigestServiceOptions } from './service.js';

const NOW = Date.parse('2026-03-02T12:00:00.000Z');
const MIN = 60_000;
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * MIN).toISOString();

const silent: Logger = { info: () => undefined, warn: () => undefined };

/** A scripted LLM client: replies are returned in order and every request is recorded. */
function mockLlm(
  replies: (string | LlmError | ((request: LlmRequest) => string))[],
): LlmClient & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  return {
    provider: 'anthropic',
    model: 'test-model',
    requests,
    complete(request): Promise<Result<string, LlmError>> {
      requests.push(request);
      const next = replies.shift();
      if (next === undefined)
        return Promise.resolve(err({ code: 'network', message: 'no reply scripted' }));
      if (typeof next === 'function') return Promise.resolve(ok(next(request)));
      return Promise.resolve(typeof next === 'string' ? ok(next) : err(next));
    },
  };
}

let store: MessageStore;
let counter = 0;

function add(nick: string, text: string, minutesAgo: number, channel = '#general'): Message {
  counter++;
  const stored = store.addMessage({
    id: `msg${String(counter)}`,
    channel,
    nick,
    text,
    timestamp: at(minutesAgo),
  });
  if (!stored) throw new Error('duplicate');
  return stored;
}

function service(options: Partial<DigestServiceOptions> = {}): DigestService {
  return new DigestService({
    store,
    now: () => new Date(NOW),
    newId: () => 'digest-1',
    logger: silent,
    ...options,
  });
}

const reply = (body: object): string => JSON.stringify(body);
const emptyReply = {
  summary: 'ok',
  topics: [],
  decisions: [],
  openQuestions: [],
  addressedToYou: [],
};

beforeEach(() => {
  store = MessageStore.open(':memory:', { now: () => new Date(NOW) });
});

afterEach(() => {
  store.close();
});

describe('DigestService', () => {
  it('uses the LLM and maps its aliases to real ids', async () => {
    const q = add('bob', 'alice: can you review the PR?', 30);
    add('carol', 'we agreed to ship friday', 29);
    const llm = mockLlm([
      reply({
        summary: 'PR review and a ship date.',
        topics: [{ title: 'Release', summary: 'Ship friday', threadIds: ['t1'] }],
        decisions: [{ text: 'Ship friday', messageIds: ['m2'] }],
        openQuestions: [],
        addressedToYou: [{ text: 'bob asks for a review', messageIds: ['m1'] }],
      }),
    ]);
    const digest = await service({ llm }).createDigest({
      channel: '#General',
      nick: 'alice',
      since: at(60),
      user: 'default',
    });

    expect(digest).toMatchObject({
      id: 'digest-1',
      channel: '#general',
      nick: 'alice',
      from: at(60),
      to: at(0),
      source: 'llm',
      messageCount: 2,
      truncated: false,
      summary: 'PR review and a ship date.',
    });
    expect(digest.fallbackReason).toBeUndefined();
    expect(digest.addressedToYou).toEqual([
      { text: 'bob asks for a review', messageIds: [q.id], threadIds: [q.threadId] },
    ]);
    expect(digest.topics[0]?.threadIds).toEqual([q.threadId]);
    expect(digest.threadIds).toEqual([q.threadId]);
    // The prompt is built from the window and the request carries a deadline signal.
    expect(llm.requests[0]?.user).toContain('alice: can you review the PR?');
    expect(llm.requests[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('retries once on invalid output, then succeeds', async () => {
    add('bob', 'hello', 10);
    const llm = mockLlm(['not json at all', reply(emptyReply)]);
    const digest = await service({ llm }).createDigest({
      channel: '#general',
      nick: 'alice',
      user: 'default',
    });
    expect(digest.source).toBe('llm');
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[1]?.user).toContain(
      'Your previous reply was rejected (reply is not valid JSON)',
    );
  });

  it('falls back after two invalid replies', async () => {
    add('bob', 'is the build green?', 10);
    const llm = mockLlm(['{"summary": 1}', '```\nstill wrong\n```']);
    const digest = await service({ llm }).createDigest({
      channel: '#general',
      nick: 'alice',
      user: 'default',
    });
    expect(digest).toMatchObject({ source: 'fallback', fallbackReason: 'invalid_output' });
    expect(digest.openQuestions).toHaveLength(1);
    expect(llm.requests).toHaveLength(2);
  });

  it('falls back when the LLM client fails, without asking again', async () => {
    add('bob', 'hello', 10);
    const llm = mockLlm([{ code: 'http', message: 'HTTP 500', status: 500 }]);
    const digest = await service({ llm }).createDigest({
      channel: '#general',
      nick: 'alice',
      user: 'default',
    });
    expect(digest).toMatchObject({ source: 'fallback', fallbackReason: 'llm_error' });
    expect(llm.requests).toHaveLength(1);
  });

  it('uses the fallback without an LLM client', async () => {
    add('bob', 'alice: ping', 10);
    const digest = await service().createDigest({
      channel: '#general',
      nick: 'alice',
      user: 'default',
    });
    expect(digest).toMatchObject({
      source: 'fallback',
      fallbackReason: 'no_api_key',
      messageCount: 1,
    });
    expect(digest.addressedToYou).toHaveLength(1);
  });

  it('returns an empty digest without calling the LLM when there are no messages', async () => {
    const llm = mockLlm([]);
    const digest = await service({ llm }).createDigest({
      channel: '#general',
      nick: 'alice',
      user: 'default',
    });
    expect(digest).toMatchObject({
      source: 'fallback',
      fallbackReason: 'empty_window',
      messageCount: 0,
      summary: 'No new messages.',
    });
    expect(llm.requests).toHaveLength(0);
  });

  it('defaults since to the last-seen time, or 24 hours ago', async () => {
    add('bob', 'very old', 25 * 60);
    add('bob', 'older', 120);
    add('bob', 'newer', 30);
    const svc = service();
    const first = await svc.createDigest({ channel: '#general', nick: 'alice', user: 'me' });
    expect(first.from).toBe(at(24 * 60));
    expect(first.messageCount).toBe(2);

    store.markRead('me', '#general', at(60));
    const second = await svc.createDigest({ channel: '#general', nick: 'alice', user: 'me' });
    expect(second.from).toBe(at(60));
    expect(second.messageCount).toBe(1);
  });

  it('marks the digest truncated when the window has more messages than the limit', async () => {
    for (let i = 0; i < 5; i++) add('bob', `m${String(i)}`, 10 - i);
    const digest = await service({ maxWindowMessages: 3 }).createDigest({
      channel: '#general',
      nick: 'alice',
      user: 'default',
    });
    expect(digest).toMatchObject({ messageCount: 3, truncated: true });
  });

  it('stops asking when the overall deadline passes', async () => {
    add('bob', 'hello', 10);
    const llm: LlmClient = {
      provider: 'openai',
      model: 'slow',
      complete: (request) =>
        new Promise((resolve) => {
          request.signal?.addEventListener('abort', () => {
            resolve(err({ code: 'aborted', message: 'request was aborted' }));
          });
        }),
    };
    const digest = await service({ llm, deadlineMs: 20 }).createDigest({
      channel: '#general',
      nick: 'alice',
      user: 'default',
    });
    expect(digest).toMatchObject({ source: 'fallback', fallbackReason: 'llm_error' });
  });
});

// Property: whatever the LLM replies, the digest only references ids in the window.
const aliasArb = fc.oneof(
  fc.integer({ min: 0, max: 40 }).map((n) => `m${String(n)}`),
  fc.integer({ min: 0, max: 15 }).map((n) => `t${String(n)}`),
  fc.integer({ min: 0, max: 60 }).map((n) => `msg${String(n)}`), // real ids, maybe outside the window
  fc.string({ maxLength: 8 }),
);
const itemArb = fc.record({
  text: fc.string({ minLength: 1, maxLength: 30 }),
  messageIds: fc.array(aliasArb, { maxLength: 4 }),
});
const llmReplyArb = fc.record({
  summary: fc.string({ maxLength: 40 }),
  topics: fc.array(
    fc.record({
      title: fc.string({ minLength: 1, maxLength: 20 }),
      summary: fc.string({ maxLength: 20 }),
      threadIds: fc.array(aliasArb, { maxLength: 4 }),
    }),
    { maxLength: 5 },
  ),
  decisions: fc.array(itemArb, { maxLength: 5 }),
  openQuestions: fc.array(itemArb, { maxLength: 5 }),
  addressedToYou: fc.array(itemArb, { maxLength: 5 }),
});
const historyArb = fc.array(
  fc.record({
    nick: fc.constantFrom('alice', 'bob', 'carol'),
    text: fc.constantFrom('alice: ping?', 'we agreed', 'hello @alice', 'random', 'decided: yes?'),
    minutesAgo: fc.integer({ min: -30, max: 300 }), // negative: after "now"
    channel: fc.constantFrom('#general', '#other'),
  }),
  { maxLength: 40 },
);

function referencedIds(digest: Digest): { messages: string[]; threads: string[] } {
  const items = [...digest.decisions, ...digest.openQuestions, ...digest.addressedToYou];
  return {
    messages: items.flatMap((i) => i.messageIds),
    threads: [
      ...digest.topics.flatMap((t) => t.threadIds),
      ...items.flatMap((i) => i.threadIds),
      ...digest.threadIds,
    ],
  };
}

describe('DigestService properties', () => {
  it('never references ids outside the requested window or that do not exist', async () => {
    await fc.assert(
      fc.asyncProperty(
        historyArb,
        llmReplyArb,
        fc.integer({ min: 0, max: 240 }),
        fc.boolean(),
        async (history, llmReply, sinceMinutes, useLlm) => {
          store.close();
          store = MessageStore.open(':memory:', { now: () => new Date(NOW) });
          counter = 0;
          const all = history.map((h) => add(h.nick, h.text, h.minutesAgo, h.channel));

          const sinceMs = NOW - sinceMinutes * MIN;
          const inWindow = all.filter(
            (m) =>
              m.channel === '#general' &&
              Date.parse(m.timestamp) > sinceMs &&
              Date.parse(m.timestamp) <= NOW,
          );
          const windowMessages = new Set(inWindow.map((m) => m.id));
          const windowThreads = new Set(inWindow.map((m) => m.threadId));

          const llm = useLlm ? mockLlm([reply(llmReply)]) : undefined;
          const digest = await service({ llm }).createDigest({
            channel: '#general',
            nick: 'alice',
            since: new Date(sinceMs).toISOString(),
            user: 'default',
          });
          const refs = referencedIds(digest);
          for (const id of refs.messages) expect(windowMessages.has(id)).toBe(true);
          for (const id of refs.threads) expect(windowThreads.has(id)).toBe(true);
          expect(digest.messageCount).toBe(inWindow.length);
        },
      ),
      { numRuns: 150 },
    );
  });
});
