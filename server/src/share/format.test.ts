import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Digest, DigestItem } from '@irc-reborn/shared';
import {
  cutTo,
  DISCORD_LIMITS,
  discordEmbedLength,
  escapeSlack,
  formatDigestForDiscord,
  formatDigestForSlack,
  SLACK_LIMITS,
  slackBlocksLength,
  type DiscordPayload,
  type SlackPayload,
} from './format.js';

const item = (text: string): DigestItem => ({ text, messageIds: ['m1'], threadIds: ['t1'] });

const digest: Digest = {
  id: 'd1',
  channel: '#general',
  nick: 'bob',
  from: '2026-03-01T09:00:00.000Z',
  to: '2026-03-01T12:00:00.000Z',
  generatedAt: '2026-03-01T12:00:00.000Z',
  source: 'fallback',
  fallbackReason: 'no_api_key',
  summary: '12 messages in 3 threads.',
  topics: [{ title: 'Release', summary: '4 messages from alice.', threadIds: ['t1'] }],
  decisions: [item('alice: we agreed to ship on Friday')],
  openQuestions: [item('alice: is everything for v2.3 merged?')],
  addressedToYou: [item('alice: @bob can you tag the release?')],
  threadIds: ['t1'],
  messageCount: 12,
  truncated: false,
};

const sectionTexts = (payload: SlackPayload): string[] =>
  payload.blocks.flatMap((b) => (b.type === 'section' ? [b.text.text] : []));

describe('formatDigestForSlack', () => {
  it('builds a header, summary, context and one section per list', () => {
    const payload = formatDigestForSlack(digest);
    expect(payload.blocks[0]).toEqual({
      type: 'header',
      text: { type: 'plain_text', text: 'Catch-up: #general', emoji: true },
    });
    expect(sectionTexts(payload)).toEqual([
      '12 messages in 3 threads.',
      '*For bob*\n\u2022 alice: @bob can you tag the release?',
      '*Decisions*\n\u2022 alice: we agreed to ship on Friday',
      '*Open questions*\n\u2022 alice: is everything for v2.3 merged?',
      '*Key topics*\n\u2022 Release: 4 messages from alice.',
    ]);
    expect(payload.blocks[2]).toEqual({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: '12 messages since 2026-03-01 09:00 UTC \u00b7 offline summary (no LLM key) \u00b7 IRC Reborn',
        },
      ],
    });
    expect(payload.text).toBe('Catch-up for #general: 12 messages in 3 threads.');
    expect(payload.unfurl_links).toBe(false);
  });

  it('escapes chat text so it cannot ping or link', () => {
    const payload = formatDigestForSlack({
      ...digest,
      summary: 'hey <!channel> & <https://evil.example|click>',
      decisions: [item('<@U123> ok')],
    });
    const all = JSON.stringify(payload.blocks) + payload.text;
    expect(all).not.toMatch(/[<>]/);
    expect(sectionTexts(payload)[0]).toBe(
      'hey &lt;!channel&gt; &amp; &lt;https://evil.example|click&gt;',
    );
  });

  it('leaves out the reader section without a nick and skips empty lists', () => {
    const payload = formatDigestForSlack({ ...digest, nick: '', decisions: [], openQuestions: [] });
    expect(sectionTexts(payload).map((t) => t.split('\n')[0])).toEqual([
      '12 messages in 3 threads.',
      '*Key topics*',
    ]);
  });

  it('cuts long lists with an ellipsis and a count', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      item(`question ${String(i)} ${'x'.repeat(100)}?`),
    );
    const text =
      sectionTexts(formatDigestForSlack({ ...digest, openQuestions: many })).find((t) =>
        t.startsWith('*Open questions*'),
      ) ?? '';
    expect(text.length).toBeLessThanOrEqual(SLACK_LIMITS.sectionText);
    expect(text).toMatch(/\u2026 and \d+ more$/);
  });
});

describe('formatDigestForDiscord', () => {
  it('builds one embed with fields and disables mentions', () => {
    const payload = formatDigestForDiscord(digest);
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.username).toBe('IRC Reborn');
    const embed = payload.embeds[0];
    expect(embed?.title).toBe('Catch-up: #general');
    expect(embed?.description).toBe('12 messages in 3 threads.');
    expect(embed?.fields.map((f) => f.name)).toEqual([
      'For bob',
      'Decisions',
      'Open questions',
      'Key topics',
    ]);
    expect(embed?.fields[1]?.value).toBe('\u2022 alice: we agreed to ship on Friday');
    expect(embed?.timestamp).toBe('2026-03-01T12:00:00.000Z');
    expect(embed?.footer.text).toContain('offline summary (no LLM key)');
  });

  it('makes @everyone and @here inert', () => {
    const payload = formatDigestForDiscord({ ...digest, summary: 'ping @everyone and @here' });
    expect(payload.embeds[0]?.description).toBe('ping @\u200beveryone and @\u200bhere');
  });

  it('omits the timestamp when generatedAt is not a date', () => {
    expect(
      formatDigestForDiscord({ ...digest, generatedAt: 'nope' }).embeds[0]?.timestamp,
    ).toBeUndefined();
  });
});

describe('helpers', () => {
  it('cutTo respects the limit and never splits an emoji', () => {
    expect(cutTo('abcdef', 4)).toBe('abc\u2026');
    expect(cutTo('😀😀😀', 4)).toBe('😀\u2026');
    expect(cutTo('abc', 0)).toBe('');
  });

  it('escapeSlack escapes the three control characters', () => {
    expect(escapeSlack('a & <b> c')).toBe('a &amp; &lt;b&gt; c');
  });
});

// Property tests. size: 'max' so inputs reach the limits (fast-check prefers small values),
// and endOnFailure because shrinking inputs this large is very slow.
const text = fc.oneof(
  fc.string({ maxLength: 6000, size: 'max' }),
  fc.string({ unit: 'grapheme', maxLength: 800, size: 'max' }),
  fc.constantFrom(
    '<!channel> & <@U1>',
    '@everyone @here',
    '&amp;&lt;'.repeat(400),
    '😀'.repeat(3000),
  ),
);
const itemArb = fc.record({
  text,
  messageIds: fc.array(fc.string(), { maxLength: 3 }),
  threadIds: fc.array(fc.string(), { maxLength: 3 }),
});
const listArb = fc.array(itemArb, { maxLength: 40, size: 'max' });
const digestArb: fc.Arbitrary<Digest> = fc.record({
  id: fc.string(),
  channel: fc.oneof(fc.constant('#general'), fc.string({ maxLength: 400, size: 'max' })),
  nick: fc.oneof(fc.constant(''), fc.constant('bob'), fc.string({ maxLength: 300, size: 'max' })),
  from: fc.oneof(fc.constant('2026-03-01T09:00:00.000Z'), fc.string()),
  to: fc.string(),
  generatedAt: fc.oneof(fc.constant('2026-03-01T12:00:00.000Z'), fc.string()),
  source: fc.constantFrom('llm' as const, 'fallback' as const),
  summary: text,
  topics: fc.array(
    fc.record({ title: text, summary: text, threadIds: fc.array(fc.string(), { maxLength: 3 }) }),
    { maxLength: 40, size: 'max' },
  ),
  decisions: listArb,
  openQuestions: listArb,
  addressedToYou: listArb,
  threadIds: fc.array(fc.string(), { maxLength: 5 }),
  messageCount: fc.nat(),
  truncated: fc.boolean(),
});

function checkSlack(payload: SlackPayload): void {
  expect(payload.blocks.length).toBeLessThanOrEqual(SLACK_LIMITS.blocks);
  expect(payload.text.length).toBeLessThanOrEqual(SLACK_LIMITS.fallbackText);
  expect(slackBlocksLength(payload.blocks)).toBeLessThanOrEqual(SLACK_LIMITS.totalText);
  for (const block of payload.blocks) {
    if (block.type === 'header') {
      expect(block.text.type).toBe('plain_text');
      expect(block.text.text.length).toBeGreaterThan(0);
      expect(block.text.text.length).toBeLessThanOrEqual(SLACK_LIMITS.headerText);
    } else if (block.type === 'section') {
      expect(block.text.text.length).toBeGreaterThan(0);
      expect(block.text.text.length).toBeLessThanOrEqual(SLACK_LIMITS.sectionText);
    } else if (block.type === 'context') {
      expect(block.elements.length).toBeLessThanOrEqual(SLACK_LIMITS.contextElements);
      for (const element of block.elements)
        expect(element.text.length).toBeLessThanOrEqual(SLACK_LIMITS.contextText);
    }
  }
  // No raw angle brackets in mrkdwn: chat text cannot create mentions or links.
  const mrkdwn = payload.blocks.flatMap((b) =>
    b.type === 'section'
      ? [b.text.text]
      : b.type === 'context'
        ? b.elements.map((e) => e.text)
        : [],
  );
  for (const value of [...mrkdwn, payload.text]) expect(value).not.toMatch(/[<>]/);
}

function checkDiscord(payload: DiscordPayload): void {
  expect(payload.allowed_mentions).toEqual({ parse: [] });
  expect(payload.username.length).toBeLessThanOrEqual(DISCORD_LIMITS.username);
  expect(payload.embeds.length).toBeGreaterThan(0);
  expect(payload.embeds.length).toBeLessThanOrEqual(DISCORD_LIMITS.embeds);
  for (const embed of payload.embeds) {
    expect(embed.title.length).toBeLessThanOrEqual(DISCORD_LIMITS.title);
    expect(embed.description.length).toBeGreaterThan(0);
    expect(embed.description.length).toBeLessThanOrEqual(DISCORD_LIMITS.description);
    expect(embed.footer.text.length).toBeLessThanOrEqual(DISCORD_LIMITS.footer);
    expect(embed.fields.length).toBeLessThanOrEqual(DISCORD_LIMITS.fields);
    for (const field of embed.fields) {
      expect(field.name.length).toBeGreaterThan(0);
      expect(field.name.length).toBeLessThanOrEqual(DISCORD_LIMITS.fieldName);
      expect(field.value.length).toBeGreaterThan(0);
      expect(field.value.length).toBeLessThanOrEqual(DISCORD_LIMITS.fieldValue);
    }
    expect(discordEmbedLength(embed)).toBeLessThanOrEqual(DISCORD_LIMITS.embedTotal);
  }
  expect(JSON.stringify(payload)).not.toMatch(/@(everyone|here)/i);
}

describe('formatter properties', () => {
  it('Slack output never exceeds the Block Kit limits', () => {
    fc.assert(
      fc.property(digestArb, (d) => {
        checkSlack(formatDigestForSlack(d));
      }),
      { numRuns: 80, endOnFailure: true },
    );
  }, 20_000);

  it('Discord output never exceeds the embed limits', () => {
    fc.assert(
      fc.property(digestArb, (d) => {
        checkDiscord(formatDigestForDiscord(d));
      }),
      { numRuns: 80, endOnFailure: true },
    );
  }, 20_000);

  it('large input is actually truncated (the properties above are not vacuous)', () => {
    const huge: Digest = {
      ...digest,
      summary: 'S'.repeat(10_000),
      decisions: Array.from({ length: 100 }, (_, i) => item(`${String(i)} ${'d'.repeat(500)}`)),
      openQuestions: Array.from({ length: 100 }, (_, i) =>
        item(`${String(i)} ${'q'.repeat(500)}?`),
      ),
      topics: Array.from({ length: 100 }, (_, i) => ({
        title: `T${String(i)}`,
        summary: 't'.repeat(500),
        threadIds: [],
      })),
    };
    const slack = formatDigestForSlack(huge);
    checkSlack(slack);
    expect(slackBlocksLength(slack.blocks)).toBeGreaterThan(SLACK_LIMITS.totalText / 2);
    expect(JSON.stringify(slack)).toContain('\u2026 and ');
    const discord = formatDigestForDiscord(huge);
    checkDiscord(discord);
    expect(
      discordEmbedLength(
        discord.embeds[0] ?? {
          title: '',
          description: '',
          color: 0,
          fields: [],
          footer: { text: '' },
        },
      ),
    ).toBeGreaterThan(DISCORD_LIMITS.embedTotal / 2);
  });
});
