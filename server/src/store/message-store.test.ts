import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Message, ServerEvent } from '@irc-reborn/shared';
import { groupIntoThreads } from '../threads/group.js';
import { MessageStore, toFtsQuery } from './message-store.js';
import { persistMessages } from './persist.js';
import { MIGRATIONS, SCHEMA_VERSION } from './schema.js';

const BASE = Date.parse('2026-03-01T12:00:00.000Z');
const MIN = 60_000;
let counter = 0;

function msg(nick: string, text: string, offsetMs: number, channel = '#general'): Message {
  counter++;
  return {
    id: `s${String(counter)}`,
    channel,
    nick,
    text,
    timestamp: new Date(BASE + offsetMs).toISOString(),
  };
}

let store: MessageStore;
let nowMs: number;

beforeEach(() => {
  nowMs = BASE + 24 * 60 * MIN;
  store = MessageStore.open(':memory:', { now: () => new Date(nowMs) });
});

afterEach(() => {
  store.close();
});

describe('migrations', () => {
  it('sets the schema version and is safe to run again', () => {
    const db = new Database(':memory:');
    new MessageStore(db);
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    new MessageStore(db); // second start applies nothing and does not throw
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(MIGRATIONS.length).toBe(SCHEMA_VERSION);
    db.close();
  });

  it('refuses a database from a newer version', () => {
    const db = new Database(':memory:');
    db.pragma(`user_version = ${String(SCHEMA_VERSION + 1)}`);
    expect(() => new MessageStore(db)).toThrow(/newer/);
    db.close();
  });

  it('persists data in a file between opens and creates missing folders', () => {
    const dir = mkdtempSync(join(tmpdir(), 'irc-reborn-'));
    try {
      const path = join(dir, 'nested', 'db.sqlite');
      const first = MessageStore.open(path);
      first.addMessage(msg('alice', 'persisted', 0));
      first.close();
      const second = MessageStore.open(path);
      expect(second.getMessages('#general').map((m) => m.text)).toEqual(['persisted']);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('addMessage', () => {
  it('stores a message with channel, nick, text, timestamp and thread id', () => {
    const m = msg('alice', 'hello', 0, '#General');
    const stored = store.addMessage(m);
    expect(stored).toEqual({ ...m, channel: '#general', threadId: `t_${m.id}` });
    expect(store.getMessages('#general')).toEqual([stored]);
  });

  it('ignores a message whose id already exists', () => {
    const m = msg('alice', 'hello', 0);
    expect(store.addMessage(m)).toBeDefined();
    expect(store.addMessage(m)).toBeUndefined();
    expect(store.getMessages('#general')).toHaveLength(1);
  });

  it('groups messages into threads as they arrive', () => {
    const a = store.addMessage(msg('alice', 'hello', 0));
    const b = store.addMessage(msg('bob', 'hi', 2 * MIN));
    const c = store.addMessage(msg('carol', 'much later', 30 * MIN));
    expect(b?.threadId).toBe(a?.threadId);
    expect(c?.threadId).not.toBe(a?.threadId);
    expect(store.getThreads('#general').map((t) => t.messageIds.length)).toEqual([1, 2]);
  });

  it('updates the thread when a message arrives with an earlier timestamp', () => {
    const late = store.addMessage(msg('alice', 'second', 5 * MIN));
    const early = store.addMessage(msg('bob', 'first', 0));
    expect(early?.threadId).not.toBe(late?.threadId); // placed using earlier messages only
    expect(store.getMessages('#general').map((m) => m.text)).toEqual(['first', 'second']);
  });

  it('assigns the same threads as grouping all messages at once', () => {
    const texts = [
      'hello',
      'alice: hi',
      'bob, you there',
      'ping @carol',
      '> is it broken\nyes',
      'is it broken',
      'x',
    ];
    const arb = fc.array(
      fc.record({
        nick: fc.constantFrom('alice', 'bob', 'carol'),
        channel: fc.constantFrom('#a', '#b'),
        text: fc.constantFrom(...texts),
        offsetMs: fc.integer({ min: 0, max: 3 * 60 * MIN }),
      }),
      { maxLength: 30 },
    );
    fc.assert(
      fc.property(arb, (records) => {
        const messages = records.map((r, i): Message => ({
          id: `i${String(i)}`,
          channel: r.channel,
          nick: r.nick,
          text: r.text,
          timestamp: new Date(BASE + r.offsetMs).toISOString(),
        }));
        const fresh = MessageStore.open(':memory:');
        try {
          // Live messages arrive in time order; use the same total order as the grouping.
          const ordered = [...messages].sort(
            (x, y) =>
              Date.parse(x.timestamp) - Date.parse(y.timestamp) ||
              (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
          );
          for (const message of ordered) fresh.addMessage(message);
          const expected = new Map<string, string>();
          for (const thread of groupIntoThreads(messages)) {
            for (const id of thread.messageIds) expected.set(id, thread.id);
          }
          const actual = new Map<string, string>();
          for (const channel of ['#a', '#b']) {
            for (const m of fresh.getMessages(channel, { limit: 1000 }))
              actual.set(m.id, m.threadId ?? '');
          }
          expect(actual).toEqual(expected);
        } finally {
          fresh.close();
        }
      }),
      { numRuns: 50 },
    );
  });
});

describe('queries', () => {
  it('returns messages after a timestamp, oldest first, or the latest ones without it', () => {
    const msgs = [0, 1, 2, 3, 4].map((i) => msg('alice', `m${String(i)}`, i * MIN));
    for (const m of msgs) store.addMessage(m);
    const since = msgs[1]?.timestamp;
    expect(store.getMessages('#general', { since }).map((m) => m.text)).toEqual(['m2', 'm3', 'm4']);
    expect(store.getMessages('#general', { since, limit: 2 }).map((m) => m.text)).toEqual([
      'm2',
      'm3',
    ]);
    expect(store.getMessages('#general', { limit: 2 }).map((m) => m.text)).toEqual(['m3', 'm4']);
    expect(store.getMessages('#other')).toEqual([]);
  });

  it('lists threads in a channel, newest activity first, filtered by since', () => {
    const a = store.addMessage(msg('alice', 'old topic', 0));
    store.addMessage(msg('bob', 'new topic', 30 * MIN));
    store.addMessage(msg('carol', 'other channel', 31 * MIN, '#other'));
    const threads = store.getThreads('#general');
    expect(threads.map((t) => t.title)).toEqual(['new topic', 'old topic']);
    const recent = store.getThreads('#general', { since: a?.timestamp });
    expect(recent.map((t) => t.title)).toEqual(['new topic']);
  });

  it('returns a thread with its messages, or undefined', () => {
    const a = store.addMessage(msg('alice', 'question?', 0));
    const b = store.addMessage(msg('bob', 'answer', MIN));
    const detail = store.getThread(a?.threadId ?? '');
    expect(detail?.messages.map((m) => m.id)).toEqual([a?.id, b?.id]);
    expect(detail?.thread).toMatchObject({
      id: a?.threadId,
      channel: '#general',
      title: 'question?',
      messageIds: [a?.id, b?.id],
      participants: ['alice', 'bob'],
      startedAt: a?.timestamp,
      lastActivityAt: b?.timestamp,
    });
    store.addMessage(msg('alice', 'thanks', 2 * MIN));
    expect(store.getThreads('#general')[0]?.participants).toEqual(['alice', 'bob']);
    expect(store.getThread('nope')).toBeUndefined();
  });
});

describe('search', () => {
  beforeEach(() => {
    store.addMessage(msg('alice', 'The deploy pipeline is broken', 0));
    store.addMessage(msg('bob', 'fixing the pipeline now', MIN));
    store.addMessage(msg('carol', 'lunch? caf\u00E9 nearby', 2 * MIN, '#other'));
  });

  it('finds messages by word, case-insensitively, across channels or in one', () => {
    expect(store.search('PIPELINE')).toHaveLength(2);
    expect(store.search('deploy pipeline').map((m) => m.nick)).toEqual(['alice']);
    expect(store.search('pipeline', { channel: '#OTHER' })).toEqual([]);
    expect(store.search('caf\u00E9', { channel: '#other' }).map((m) => m.nick)).toEqual(['carol']);
  });

  it('matches nicks too and stays in sync with stored messages', () => {
    expect(store.search('bob').map((m) => m.text)).toEqual(['fixing the pipeline now']);
    store.addMessage(msg('dave', 'brand new unique word zebra', 3 * MIN));
    expect(store.search('zebra')).toHaveLength(1);
  });

  it('returns nothing for empty or symbol-only queries', () => {
    expect(store.search('')).toEqual([]);
    expect(store.search('*** ---')).toEqual([]);
  });

  it('never throws for arbitrary input, including FTS operators and quotes', () => {
    for (const q of [
      '"',
      'AND',
      'OR NOT',
      'NEAR(a b)',
      'a*',
      '(',
      ')',
      '"unterminated',
      'text:foo',
      "'; DROP TABLE messages; --",
    ]) {
      expect(() => store.search(q)).not.toThrow();
    }
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' })), (q) => {
        expect(() => store.search(q)).not.toThrow();
      }),
    );
    expect(store.getMessages('#general')).toHaveLength(2);
  });

  it('builds quoted terms', () => {
    expect(toFtsQuery('foo "bar" AND baz*')).toBe('"foo" "bar" "AND" "baz"');
    expect(toFtsQuery('   ')).toBeUndefined();
  });
});

describe('read state', () => {
  it('returns undefined until a channel is marked read', () => {
    expect(store.getLastSeen('me', '#general')).toBeUndefined();
  });

  it('marks a channel read at now, per user and case-insensitively', () => {
    const seen = store.markRead('me', '#General');
    expect(seen).toBe(new Date(nowMs).toISOString());
    expect(store.getLastSeen('me', '#general')).toBe(seen);
    expect(store.getLastSeen('someone-else', '#general')).toBeUndefined();
  });

  it('accepts an earlier time, never moves backwards and never goes into the future', () => {
    const at = new Date(BASE + 5 * MIN).toISOString();
    expect(store.markRead('me', '#general', at)).toBe(at);
    expect(store.markRead('me', '#general', new Date(BASE).toISOString())).toBe(at);
    const future = new Date(nowMs + 10 * MIN).toISOString();
    expect(store.markRead('me', '#general', future)).toBe(new Date(nowMs).toISOString());
  });

  it('reports channels with message counts and unread counts', () => {
    store.addMessage(msg('alice', 'one', 0));
    const second = store.addMessage(msg('alice', 'two', MIN));
    store.addMessage(msg('alice', 'three', 2 * MIN));
    store.addMessage(msg('bob', 'elsewhere', 3 * MIN, '#other'));

    expect(store.getChannels('me')).toEqual([
      {
        name: '#general',
        messageCount: 3,
        lastMessageAt: new Date(BASE + 2 * MIN).toISOString(),
        unreadCount: 3,
      },
      {
        name: '#other',
        messageCount: 1,
        lastMessageAt: new Date(BASE + 3 * MIN).toISOString(),
        unreadCount: 1,
      },
    ]);

    store.markRead('me', '#general', second?.timestamp);
    const general = store.getChannels('me').find((c) => c.name === '#general');
    expect(general).toMatchObject({ unreadCount: 1, lastSeenAt: second?.timestamp });
    expect(store.getChannels('other-user').find((c) => c.name === '#general')?.unreadCount).toBe(3);
  });
});

describe('persistMessages', () => {
  function fakeSource(): {
    emit: (event: ServerEvent) => void;
    source: Parameters<typeof persistMessages>[0];
  } {
    const listeners = new Set<(event: ServerEvent) => void>();
    return {
      emit: (event) => {
        for (const listener of listeners) listener(event);
      },
      source: {
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
  }

  it('stores message events only and stops after unsubscribing', () => {
    const { emit, source } = fakeSource();
    const stop = persistMessages(source, store);
    emit({ type: 'connection', state: 'connected' });
    emit({
      type: 'channel_event',
      event: {
        type: 'join',
        channel: '#general',
        nick: 'a',
        timestamp: new Date(BASE).toISOString(),
      },
    });
    emit({ type: 'message', message: msg('alice', 'stored', 0) });
    stop();
    emit({ type: 'message', message: msg('alice', 'not stored', MIN) });
    expect(store.getMessages('#general').map((m) => m.text)).toEqual(['stored']);
  });

  it('reports a storage error without throwing', () => {
    const { emit, source } = fakeSource();
    const errors: unknown[] = [];
    persistMessages(source, store, (error) => errors.push(error));
    store.close();
    expect(() => {
      emit({ type: 'message', message: msg('alice', 'x', 0) });
    }).not.toThrow();
    expect(errors).toHaveLength(1);
    store = MessageStore.open(':memory:'); // so afterEach can close
  });
});
