import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseLlmDigest, resolveLlmDigest, restrictToWindow } from './schema.js';

const valid = {
  summary: 'Deploy broke; lunch planned.',
  topics: [{ title: 'Deploy', summary: 'Nightly job failing', threadIds: ['t1'] }],
  decisions: [{ text: 'Roll back', messageIds: ['m2'] }],
  openQuestions: [{ text: 'Which job?', messageIds: ['m1'] }],
  addressedToYou: [{ text: 'bob asked you', messageIds: ['m3'] }],
};

describe('parseLlmDigest', () => {
  it('accepts a valid reply', () => {
    expect(parseLlmDigest(JSON.stringify(valid))).toEqual({ ok: true, value: valid });
  });

  it('accepts a reply in a code fence or surrounded by prose', () => {
    expect(parseLlmDigest('```json\n' + JSON.stringify(valid) + '\n```').ok).toBe(true);
    expect(parseLlmDigest('Here you go:\n' + JSON.stringify(valid) + '\nThanks')).toMatchObject({
      ok: true,
    });
  });

  it('trims, flattens and caps strings, caps lists, and drops empty entries', () => {
    const reply = {
      ...valid,
      summary: `  ${'s'.repeat(2000)}  `,
      topics: Array.from({ length: 15 }, (_, i) => ({
        title: i === 0 ? '   ' : `T\n${String(i)}`,
        summary: 'x',
        threadIds: ['t1', 't1', ' t2 '],
      })),
    };
    const result = parseLlmDigest(JSON.stringify(reply));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary.length).toBeLessThanOrEqual(1000);
    expect(result.value.topics).toHaveLength(9); // 10 kept, the blank title dropped
    expect(result.value.topics[0]).toEqual({ title: 'T 1', summary: 'x', threadIds: ['t1', 't2'] });
  });

  it.each([
    ['not json', 'not valid JSON'],
    ['[]', 'JSON object'],
    ['{"topics":[],"decisions":[],"openQuestions":[],"addressedToYou":[]}', 'summary'],
    [JSON.stringify({ ...valid, topics: 'x' }), 'topics'],
    [JSON.stringify({ ...valid, topics: [{ title: 'a', summary: 'b' }] }), 'threadIds'],
    [JSON.stringify({ ...valid, decisions: [{ text: 'a', messageIds: [1] }] }), 'strings'],
    [JSON.stringify({ ...valid, openQuestions: [null] }), 'object'],
    [JSON.stringify({ ...valid, addressedToYou: undefined }), 'addressedToYou'],
  ])('rejects %s', (raw, fragment) => {
    const result = parseLlmDigest(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(fragment);
  });

  it('does not echo the reply in its error', () => {
    const result = parseLlmDigest('secret prompt text {');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).not.toContain('secret');
  });

  it('never throws', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.json(),
          fc.jsonValue().map((v) => JSON.stringify(v)),
        ),
        (raw) => {
          expect(() => parseLlmDigest(raw)).not.toThrow();
        },
      ),
    );
  });
});

describe('resolveLlmDigest', () => {
  const prompt = {
    messageAliases: new Map([
      ['m1', 'id-1'],
      ['m2', 'id-2'],
    ]),
    threadAliases: new Map([['t1', 'thread-1']]),
  };
  const threadOf = new Map([
    ['id-1', 'thread-1'],
    ['id-2', 'thread-1'],
  ]);

  it('maps aliases to ids and derives item threads', () => {
    const resolved = resolveLlmDigest(
      { ...valid, decisions: [{ text: 'Roll back', messageIds: ['m2', 'm1', 'm2'] }] },
      prompt,
      threadOf,
    );
    expect(resolved.topics).toEqual([
      { title: 'Deploy', summary: 'Nightly job failing', threadIds: ['thread-1'] },
    ]);
    expect(resolved.decisions).toEqual([
      { text: 'Roll back', messageIds: ['id-2', 'id-1'], threadIds: ['thread-1'] },
    ]);
  });

  it('drops unknown aliases and entries left with none, including real-looking ids', () => {
    const resolved = resolveLlmDigest(
      {
        summary: 's',
        topics: [{ title: 'Ghost', summary: 'x', threadIds: ['t9', 'thread-1'] }],
        decisions: [{ text: 'mixed', messageIds: ['m9', 'm1'] }],
        openQuestions: [{ text: 'gone', messageIds: ['id-1'] }],
        addressedToYou: [],
      },
      prompt,
      threadOf,
    );
    expect(resolved.topics).toEqual([]);
    expect(resolved.decisions).toEqual([
      { text: 'mixed', messageIds: ['id-1'], threadIds: ['thread-1'] },
    ]);
    expect(resolved.openQuestions).toEqual([]);
  });
});

describe('restrictToWindow', () => {
  it('removes ids outside the window and empty entries', () => {
    const content = {
      summary: 's',
      topics: [
        { title: 'a', summary: 'b', threadIds: ['in', 'out'] },
        { title: 'c', summary: 'd', threadIds: ['out'] },
      ],
      decisions: [{ text: 'x', messageIds: ['m-out'], threadIds: ['in'] }],
      openQuestions: [{ text: 'y', messageIds: ['m-in', 'm-out'], threadIds: ['in', 'out'] }],
      addressedToYou: [],
    };
    expect(restrictToWindow(content, new Set(['m-in']), new Set(['in']))).toEqual({
      summary: 's',
      topics: [{ title: 'a', summary: 'b', threadIds: ['in'] }],
      decisions: [],
      openQuestions: [{ text: 'y', messageIds: ['m-in'], threadIds: ['in'] }],
      addressedToYou: [],
    });
  });
});
