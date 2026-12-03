import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Message } from '@irc-reborn/shared';
import { extractReferences, groupIntoThreads, THREAD_GAP_MS } from './group.js';

const BASE = Date.parse('2026-03-01T12:00:00.000Z');

let counter = 0;
function msg(nick: string, text: string, offsetMs: number, channel = '#general'): Message {
  counter++;
  return {
    id: `m${String(counter)}`,
    channel,
    nick,
    text,
    timestamp: new Date(BASE + offsetMs).toISOString(),
  };
}

const MIN = 60_000;
const idsOf = (threads: ReturnType<typeof groupIntoThreads>): string[][] =>
  threads.map((t) => t.messageIds);

describe('extractReferences', () => {
  it('finds an addressed nick', () => {
    expect(extractReferences('Alice: are you there?').addressed).toBe('alice');
    expect(extractReferences('bob, ping').addressed).toBe('bob');
    expect(extractReferences('see http://example.com').addressed).toBeUndefined();
    expect(extractReferences('hello alice: later').addressed).toBeUndefined();
  });

  it('finds mentions but not email addresses', () => {
    expect(extractReferences('thanks @Bob and @carol, also @bob').mentions).toEqual([
      'bob',
      'carol',
    ]);
    expect(extractReferences('mail me at dave@example.com').mentions).toEqual([]);
  });

  it('finds quoted text of at least 8 characters', () => {
    expect(extractReferences('> the build is  broken\nyes').quotes).toEqual([
      'the build is broken',
    ]);
    expect(extractReferences('you said "Ship it on Friday" earlier').quotes).toEqual([
      'ship it on friday',
    ]);
    expect(extractReferences('he said \u201Ccurly quoted text\u201D ok').quotes).toEqual([
      'curly quoted text',
    ]);
    expect(extractReferences('"short" and > tiny').quotes).toEqual([]);
  });
});

describe('groupIntoThreads', () => {
  it('returns no threads for no messages', () => {
    expect(groupIntoThreads([])).toEqual([]);
  });

  it('keeps consecutive messages in one thread', () => {
    const a = msg('alice', 'hello everyone', 0);
    const b = msg('bob', 'hi', MIN);
    const threads = groupIntoThreads([a, b]);
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      id: `t_${a.id}`,
      channel: '#general',
      title: 'hello everyone',
      messageIds: [a.id, b.id],
      startedAt: a.timestamp,
      lastActivityAt: b.timestamp,
    });
  });

  it('starts a new thread after a gap of more than 10 minutes', () => {
    const a = msg('alice', 'morning', 0);
    const b = msg('bob', 'still here', THREAD_GAP_MS + 1);
    expect(idsOf(groupIntoThreads([a, b]))).toEqual([[a.id], [b.id]]);
  });

  it('keeps a gap of exactly 10 minutes in the same thread', () => {
    const a = msg('alice', 'morning', 0);
    const b = msg('bob', 'still here', THREAD_GAP_MS);
    expect(idsOf(groupIntoThreads([a, b]))).toEqual([[a.id, b.id]]);
  });

  it('measures the gap from the previous message, not from the thread start', () => {
    const msgs = [0, 9, 18, 27].map((m, i) => msg('alice', `line ${String(i)}`, m * MIN));
    expect(groupIntoThreads(msgs)).toHaveLength(1);
  });

  it('puts a reply that addresses a nick into that nick\u2019s thread', () => {
    const a = msg('alice', 'who can review my PR?', 0);
    const x = msg('bob', 'lunch anyone', 20 * MIN); // new thread after a gap
    const c = msg('carol', 'alice: i can look at it', 21 * MIN);
    const d = msg('alice', 'thanks!', 22 * MIN); // no reference: continues c
    expect(idsOf(groupIntoThreads([a, x, c, d]))).toEqual([[a.id, c.id, d.id], [x.id]]);
  });

  it('uses mentions to rejoin an earlier conversation after a gap', () => {
    const a = msg('alice', 'deploy is failing', 0);
    const b = msg('bob', 'what error?', 1 * MIN);
    const c = msg('dave', 'anyone want coffee', 20 * MIN);
    const e = msg('erin', 'maybe @dave knows', 21 * MIN);
    expect(idsOf(groupIntoThreads([a, b, c, e]))).toEqual([
      [a.id, b.id],
      [c.id, e.id],
    ]);

    const f = msg('erin', 'any update @alice?', 21 * MIN);
    expect(idsOf(groupIntoThreads([a, b, c, f]))).toEqual([[a.id, b.id, f.id], [c.id]]);
  });

  it('does not follow a reference older than the reference horizon', () => {
    const a = msg('alice', 'first topic here', 0);
    const b = msg('bob', 'much later', 61 * MIN);
    const c = msg('carol', '@alice are you there', 62 * MIN);
    expect(idsOf(groupIntoThreads([a, b, c]))).toEqual([[a.id], [b.id, c.id]]);
  });

  it('follows a quote to the thread containing the quoted text', () => {
    const a = msg('alice', 'we should ship it on friday', 0);
    const x = msg('bob', 'weather is nice', 20 * MIN);
    const y = msg('carol', 'agreed about the weather', 21 * MIN);
    const d = msg('dave', '> ship it on friday\nagreed', 22 * MIN);
    expect(idsOf(groupIntoThreads([a, x, y, d]))).toEqual([
      [a.id, d.id],
      [x.id, y.id],
    ]);
  });

  it('prefers a quote over an addressed nick', () => {
    const a = msg('alice', 'we should ship it on friday', 0);
    const x = msg('bob', 'weather is nice', 20 * MIN);
    const e = msg('erin', 'bob: see "ship it on friday"', 21 * MIN);
    expect(idsOf(groupIntoThreads([a, x, e]))).toEqual([[a.id, e.id], [x.id]]);
  });
  it('does not link a message to itself via its own nick', () => {
    const a = msg('alice', 'alice: talking to myself', 0);
    expect(groupIntoThreads([a])).toHaveLength(1);
  });

  it('keeps channels apart and matches channel names case-insensitively', () => {
    const a = msg('alice', 'in a', 0, '#a');
    const b = msg('bob', 'in b', MIN, '#b');
    const c = msg('carol', 'in A again', 2 * MIN, '#A');
    expect(idsOf(groupIntoThreads([a, b, c]))).toEqual([[a.id, c.id], [b.id]]);
  });

  it('treats messages with the same id as one message', () => {
    const a = msg('alice', 'hello', 0);
    expect(idsOf(groupIntoThreads([a, { ...a }]))).toEqual([[a.id]]);
  });

  it('shortens long titles', () => {
    const a = msg('alice', 'x'.repeat(200), 0);
    const title = groupIntoThreads([a])[0]?.title ?? '';
    expect(Array.from(title)).toHaveLength(80);
    expect(title.endsWith('\u2026')).toBe(true);
  });

  it('does not change its input', () => {
    const input = [msg('bob', 'b', MIN), msg('alice', 'a', 0)];
    const copy = structuredClone(input);
    groupIntoThreads(input);
    expect(input).toEqual(copy);
  });
});

// Property tests.
const NICKS = ['alice', 'bob', 'carol', 'dave'];
const TEXTS = [
  'hello there',
  'alice: are you around',
  'bob, can you check this',
  'ping @carol please',
  'thanks @dave and @alice',
  '> is the deploy broken\nyes',
  'did you say "the deploy is broken" earlier',
  'is the deploy broken',
  'random chatter',
];

const messagesArb = fc
  .array(
    fc.record({
      nick: fc.constantFrom(...NICKS),
      channel: fc.constantFrom('#a', '#b', '#A'),
      text: fc.oneof(fc.constantFrom(...TEXTS), fc.string({ maxLength: 30 })),
      // Spread over two hours so both short and long gaps occur.
      offsetMs: fc.integer({ min: 0, max: 2 * 60 * MIN }),
    }),
    { maxLength: 40 },
  )
  .map((records) =>
    records.map((r, i): Message => ({
      id: `p${String(i)}`,
      channel: r.channel,
      nick: r.nick,
      text: r.text,
      timestamp: new Date(BASE + r.offsetMs).toISOString(),
    })),
  );

describe('groupIntoThreads properties', () => {
  it('puts every message in exactly one thread', () => {
    fc.assert(
      fc.property(messagesArb, (messages) => {
        const threads = groupIntoThreads(messages);
        const placed = threads.flatMap((t) => t.messageIds);
        expect(placed).toHaveLength(messages.length);
        expect(new Set(placed)).toEqual(new Set(messages.map((m) => m.id)));
        // Thread ids are unique too.
        expect(new Set(threads.map((t) => t.id)).size).toBe(threads.length);
      }),
    );
  });

  it('is deterministic', () => {
    fc.assert(
      fc.property(messagesArb, (messages) => {
        expect(groupIntoThreads(messages)).toEqual(groupIntoThreads(messages));
      }),
    );
  });

  it('orders messages inside a thread by timestamp and keeps one channel per thread', () => {
    fc.assert(
      fc.property(messagesArb, (messages) => {
        const byId = new Map(messages.map((m) => [m.id, m]));
        for (const thread of groupIntoThreads(messages)) {
          const times = thread.messageIds.map((id) => Date.parse(byId.get(id)?.timestamp ?? ''));
          expect(times).toEqual([...times].sort((x, y) => x - y));
          expect(thread.startedAt).toBe(byId.get(thread.messageIds[0] ?? '')?.timestamp);
          const channels = new Set(
            thread.messageIds.map((id) => byId.get(id)?.channel.toLowerCase()),
          );
          expect(channels.size).toBe(1);
        }
      }),
    );
  });

  it('gives the same threads for any input order', () => {
    fc.assert(
      fc.property(
        messagesArb.chain((messages) =>
          fc.tuple(
            fc.constant(messages),
            fc.shuffledSubarray(messages, {
              minLength: messages.length,
              maxLength: messages.length,
            }),
          ),
        ),
        ([messages, shuffled]) => {
          expect(groupIntoThreads(shuffled)).toEqual(groupIntoThreads(messages));
        },
      ),
    );
  });

  it('without references, a gap of more than 10 minutes always starts a new thread', () => {
    const plain = messagesArb.map((messages) =>
      messages.map((m) => ({ ...m, text: 'plain words only' })),
    );
    fc.assert(
      fc.property(plain, (messages) => {
        const byId = new Map(messages.map((m) => [m.id, m]));
        for (const thread of groupIntoThreads(messages)) {
          const times = thread.messageIds.map((id) => Date.parse(byId.get(id)?.timestamp ?? ''));
          for (let i = 1; i < times.length; i++) {
            expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeLessThanOrEqual(THREAD_GAP_MS);
          }
        }
      }),
    );
  });
});
