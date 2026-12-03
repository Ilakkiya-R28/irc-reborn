import { describe, expect, it } from 'vitest';
import type { Message } from '@irc-reborn/shared';
import { buildFallbackDigest } from './fallback.js';
import { mentionsNick } from './text.js';
import { buildWindow } from './window.js';

const BASE = Date.parse('2026-03-01T12:00:00.000Z');

function message(
  id: string,
  nick: string,
  text: string,
  minute: number,
  threadId: string,
): Message {
  return {
    id,
    channel: '#general',
    nick,
    text,
    timestamp: new Date(BASE + minute * 60_000).toISOString(),
    threadId,
  };
}

const window = buildWindow(
  [
    message('d1', 'bob', 'the deploy is failing again', 0, 'deploy'),
    message('d2', 'carol', 'alice: can you look at the runner?', 1, 'deploy'),
    message('d3', 'dave', 'ok we decided to roll back', 2, 'deploy'),
    message('d4', 'alice', 'I will check, alice here', 3, 'deploy'),
    message('l1', 'erin', 'lunch on friday?', 20, 'lunch'),
    message('l2', 'bob', 'we will meet at noon', 21, 'lunch'),
    message('l3', 'carol', 'Agreed. Malice aforethought aside', 22, 'lunch'),
    message('x1', 'zed', 'unrelated note', 40, 'misc'),
  ],
  [],
);

describe('buildFallbackDigest', () => {
  const digest = buildFallbackDigest(window.messages, window.threads, 'alice');

  it('lists top threads by activity with a short summary', () => {
    expect(digest.topics.map((t) => t.threadIds)).toEqual([['deploy'], ['lunch'], ['misc']]);
    expect(digest.topics[0]).toEqual({
      title: 'the deploy is failing again',
      summary: '4 messages from bob, carol, dave and 1 more.',
      threadIds: ['deploy'],
    });
    expect(digest.summary).toBe(
      '8 messages in 3 threads from 6 people. Most active: "the deploy is failing again".',
    );
  });

  it('finds messages addressed to the nick, not from the nick, as a whole word', () => {
    expect(digest.addressedToYou).toEqual([
      {
        text: 'carol: alice: can you look at the runner?',
        messageIds: ['d2'],
        threadIds: ['deploy'],
      },
    ]);
  });

  it('finds questions and decision words', () => {
    expect(digest.openQuestions.map((i) => i.messageIds[0])).toEqual(['d2', 'l1']);
    expect(digest.decisions.map((i) => i.messageIds[0])).toEqual(['d3', 'l2', 'l3']);
  });

  it('keeps only the 10 most recent entries per list, in time order', () => {
    const many = buildWindow(
      Array.from({ length: 15 }, (_, i) =>
        message(`q${String(i)}`, 'bob', `question ${String(i)}?`, i, 'qs'),
      ),
      [],
    );
    const result = buildFallbackDigest(many.messages, many.threads, 'alice');
    expect(result.openQuestions.map((i) => i.messageIds[0])).toEqual(
      Array.from({ length: 10 }, (_, i) => `q${String(i + 5)}`),
    );
  });

  it('handles an empty window', () => {
    expect(buildFallbackDigest([], [], 'alice')).toEqual({
      summary: 'No new messages.',
      topics: [],
      decisions: [],
      openQuestions: [],
      addressedToYou: [],
    });
  });
});

describe('mentionsNick', () => {
  it.each([
    ['alice: hi', true],
    ['hi @Alice', true],
    ['thanks alice!', true],
    ['malice', false],
    ['alice_2 said', false],
    ['[alice] bracketed', false],
  ])('%s -> %s', (text, expected) => {
    expect(mentionsNick(text, 'alice')).toBe(expected);
  });

  it('escapes nicks with regex characters', () => {
    expect(mentionsNick('hey [bot]: up?', '[bot]')).toBe(true);
    expect(mentionsNick('hey xbotx', '[bot]')).toBe(false);
  });
});
