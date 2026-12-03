import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseIrcLine } from './parse.js';
import {
  MAX_LINE_BYTES,
  serializeIrcLine,
  serializeJoin,
  serializeNick,
  serializePart,
  serializePrivmsg,
  splitByBytes,
} from './serialize.js';

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

function lineOf(result: ReturnType<typeof serializeJoin>): string {
  if (!result.ok) throw new Error(`Expected ok, got ${result.error.code}`);
  return result.value;
}

describe('serializers', () => {
  it('builds JOIN, PART and NICK lines', () => {
    expect(lineOf(serializeJoin('#general'))).toBe('JOIN #general');
    expect(lineOf(serializeJoin('#secret', 'pw'))).toBe('JOIN #secret pw');
    expect(lineOf(serializePart('#general'))).toBe('PART #general');
    expect(lineOf(serializePart('#general', 'gone fishing'))).toBe('PART #general :gone fishing');
    expect(lineOf(serializeNick('alice'))).toBe('NICK alice');
  });

  it('builds a PRIVMSG with a trailing parameter', () => {
    const result = serializePrivmsg('#general', 'hello world');
    expect(result).toEqual({ ok: true, value: ['PRIVMSG #general :hello world'] });
  });

  it('rejects invalid channels and nicks', () => {
    expect(serializeJoin('general').ok).toBe(false);
    expect(serializeJoin('#a b').ok).toBe(false);
    expect(serializePart('#a,#b').ok).toBe(false);
    expect(serializeNick('1bad').ok).toBe(false);
    expect(serializeNick('has space').ok).toBe(false);
    expect(serializePrivmsg('', 'x').ok).toBe(false);
  });

  it.each(['a\r\nQUIT :pwned', 'a\nb', 'a\rb', 'a\0b'])(
    'rejects line breaks and NUL in message text: %j',
    (text) => {
      expect(serializePrivmsg('#general', text).ok).toBe(false);
      expect(serializePart('#general', text).ok).toBe(false);
    },
  );

  it('rejects empty text', () => {
    expect(serializePrivmsg('#general', '').ok).toBe(false);
  });

  it('rejects invalid generic input', () => {
    expect(serializeIrcLine({ command: 'BAD CMD' }).ok).toBe(false);
    expect(serializeIrcLine({ command: 'PRIVMSG', params: ['a b', 'x'] }).ok).toBe(false);
    expect(serializeIrcLine({ command: 'PRIVMSG', params: ['', 'x'] }).ok).toBe(false);
    expect(serializeIrcLine({ command: 'PRIVMSG', params: [':a', 'x'] }).ok).toBe(false);
    expect(serializeIrcLine({ command: 'PING', prefix: 'a b' }).ok).toBe(false);
    expect(serializeIrcLine({ command: 'PING', tags: new Map([['bad key', '1']]) }).ok).toBe(false);
    expect(
      serializeIrcLine({ command: 'CMD', params: Array.from({ length: 16 }, () => 'a') }).ok,
    ).toBe(false);
  });

  it('rejects a line longer than 510 bytes', () => {
    const result = serializeIrcLine({ command: 'PRIVMSG', params: ['#a', 'x'.repeat(600)] });
    expect(result).toMatchObject({ ok: false, error: { code: 'line_too_long' } });
  });

  it('splits long PRIVMSG text into lines that fit, keeping the text intact', () => {
    const text = 'word '.repeat(300);
    const result = serializePrivmsg('#general', text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.length).toBeGreaterThan(1);
    for (const line of result.value) expect(bytes(line)).toBeLessThanOrEqual(MAX_LINE_BYTES);
    const joined = result.value.map((l) => l.slice('PRIVMSG #general :'.length)).join('');
    expect(joined).toBe(text);
  });

  it('never splits inside a multi-byte character', () => {
    const text = '😀'.repeat(300);
    const chunks = splitByBytes(text, 7);
    expect(chunks.join('')).toBe(text);
    for (const chunk of chunks) {
      expect(bytes(chunk)).toBeLessThanOrEqual(7);
      expect(chunk).not.toContain('\uFFFD');
    }
  });

  it('escapes tag values', () => {
    const line = lineOf(serializeIrcLine({ tags: new Map([['a', 'x y;z\\']]), command: 'PING' }));
    expect(line).toBe('@a=x\\sy\\:z\\\\ PING');
  });
});

const commandArb = fc.oneof(fc.stringMatching(/^[A-Z]{1,10}$/), fc.stringMatching(/^[0-9]{3}$/));
const middleArb = fc.string({
  unit: fc.constantFrom(...Array.from('abcXYZ019-_#&[]{}\\|^`.,;=@!')),
  minLength: 1,
  maxLength: 20,
});
const lastArb = fc.string({
  unit: fc.constantFrom(...Array.from(' :abcXYZ09!?é☃😀;=@\\#')),
  maxLength: 60,
});

describe('serializer properties', () => {
  it('round-trips: parse(serialize(line)) equals the input', () => {
    fc.assert(
      fc.property(
        fc.record({
          tags: fc.dictionary(
            fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
            fc.string({ unit: fc.constantFrom(...Array.from('abc XYZ;\\é\r\n')), maxLength: 15 }),
            { maxKeys: 4 },
          ),
          prefix: fc.option(fc.stringMatching(/^[A-Za-z][A-Za-z0-9.!@_-]{0,30}$/), {
            nil: undefined,
          }),
          command: commandArb,
          middle: fc.array(middleArb, { maxLength: 8 }),
          last: fc.option(lastArb, { nil: undefined }),
        }),
        ({ tags, prefix, command, middle, last }) => {
          const params = last === undefined ? middle : [...middle, last];
          const serialized = serializeIrcLine({
            tags: new Map(Object.entries(tags)),
            prefix,
            command,
            params,
          });
          expect(serialized.ok).toBe(true);
          if (!serialized.ok) return;

          const result = parseIrcLine(serialized.value);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expect(result.value.command).toBe(command);
          expect(result.value.prefix?.raw).toBe(prefix);
          expect(result.value.params).toEqual(params);
          expect(Object.fromEntries(result.value.tags)).toEqual(tags);
        },
      ),
    );
  });

  it('PRIVMSG lines always fit the limit and round-trip through the parser', () => {
    fc.assert(
      fc.property(
        fc
          .string({ unit: 'grapheme', minLength: 1, maxLength: 1500 })
          .filter((t) => !/[\0\r\n]/.test(t)),
        (text) => {
          const result = serializePrivmsg('#general', text);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          const texts: string[] = [];
          for (const line of result.value) {
            expect(bytes(line)).toBeLessThanOrEqual(MAX_LINE_BYTES);
            const parsed = parseIrcLine(line);
            expect(parsed.ok).toBe(true);
            if (!parsed.ok) return;
            expect(parsed.value.command).toBe('PRIVMSG');
            expect(parsed.value.params[0]).toBe('#general');
            texts.push(parsed.value.params[1] ?? '');
          }
          expect(texts.join('')).toBe(text);
        },
      ),
    );
  });

  it('never throws for arbitrary input', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (a, b, c) => {
        expect(() => serializeIrcLine({ command: a, prefix: b, params: [c, b, a] })).not.toThrow();
        expect(() => serializePrivmsg(a, b)).not.toThrow();
        expect(() => serializeJoin(a, b)).not.toThrow();
        expect(() => serializePart(a, b)).not.toThrow();
        expect(() => serializeNick(a)).not.toThrow();
      }),
    );
  });
});
