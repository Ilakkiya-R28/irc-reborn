import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseIrcLine, type ParsedIrcLine } from './parse.js';

function parsed(line: string): ParsedIrcLine {
  const result = parseIrcLine(line);
  if (!result.ok) throw new Error(`Expected ok, got ${result.error.code}`);
  return result.value;
}

describe('parseIrcLine', () => {
  it('parses a full line with tags, prefix, command and params', () => {
    const line = parsed(
      '@time=2026-01-02T03:04:05.000Z;+draft/reply=abc :nick!user@host.example PRIVMSG #chan :hello there\r\n',
    );
    expect(line.tags.get('time')).toBe('2026-01-02T03:04:05.000Z');
    expect(line.tags.get('+draft/reply')).toBe('abc');
    expect(line.prefix).toEqual({
      raw: 'nick!user@host.example',
      nick: 'nick',
      user: 'user',
      host: 'host.example',
    });
    expect(line.command).toBe('PRIVMSG');
    expect(line.params).toEqual(['#chan', 'hello there']);
  });

  it('parses a bare command', () => {
    const line = parsed('PING');
    expect(line.command).toBe('PING');
    expect(line.params).toEqual([]);
    expect(line.prefix).toBeUndefined();
    expect(line.tags.size).toBe(0);
  });

  it('upper-cases the command and accepts numerics', () => {
    expect(parsed('privmsg #a :x').command).toBe('PRIVMSG');
    expect(parsed(':irc.example.net 001 me :Welcome').command).toBe('001');
  });

  it('treats a dotted bare prefix as a server and a plain one as a nick', () => {
    expect(parsed(':irc.example.net NOTICE * :hi').prefix).toMatchObject({
      nick: undefined,
      host: 'irc.example.net',
    });
    expect(parsed(':bob QUIT :bye').prefix).toMatchObject({ nick: 'bob' });
  });

  it('keeps empty and colon-leading trailing parameters', () => {
    expect(parsed('PRIVMSG #a :').params).toEqual(['#a', '']);
    expect(parsed('PRIVMSG #a ::)').params).toEqual(['#a', ':)']);
  });

  it('collapses repeated spaces between middle parameters', () => {
    expect(parsed('MODE   #a    +o   bob').params).toEqual(['#a', '+o', 'bob']);
  });

  it('unescapes tag values and handles valueless tags', () => {
    const line = parsed('@a=x\\:y\\sz\\\\w\\n;b;c= PING');
    expect(line.tags.get('a')).toBe('x;y z\\w\n');
    expect(line.tags.get('b')).toBe('');
    expect(line.tags.get('c')).toBe('');
  });

  it('rejects a __proto__ tag key and stores tags in a Map', () => {
    expect(parseIrcLine('@__proto__=x PING').ok).toBe(false);
    expect(parsed('@proto=x PING').tags).toBeInstanceOf(Map);
  });

  it.each([
    ['', 'empty'],
    ['\r\n', 'empty'],
    ['@a=b', 'invalid_tags'],
    ['@a=b ', 'missing_command'],
    ['@bad_key=1 PING', 'invalid_tags'],
    ['@bad key=1 PING', 'invalid_command'],
    [':prefixonly', 'missing_command'],
    [': PING', 'invalid_prefix'],
    [':p ', 'missing_command'],
    ['12 #a', 'invalid_command'],
    ['PR1VMSG #a :x', 'invalid_command'],
    ['PRIVMSG #a :x\0y', 'invalid_character'],
    ['PRIVMSG #a :x\ry', 'invalid_character'],
    ['PRIVMSG #a :x\ny', 'invalid_character'],
    [`PRIVMSG #a :${'x'.repeat(9000)}`, 'too_long'],
    [`CMD ${Array.from({ length: 16 }, (_, i) => `p${String(i)}`).join(' ')}`, 'too_many_params'],
  ])('returns an error instead of throwing for %j', (input, code) => {
    const result = parseIrcLine(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(code);
  });

  it('returns an error for a non-string value', () => {
    const result = parseIrcLine(42 as unknown as string);
    expect(result.ok).toBe(false);
  });
});

// Generators for valid IRC lines.
const upper = fc.stringMatching(/^[A-Z]{1,10}$/);
const numeric = fc.stringMatching(/^[0-9]{3}$/);
const commandArb = fc.oneof(upper, numeric);
const middleChars = Array.from('abcXYZ019-_#&[]{}\\|^`.,;=@!');
const middleArb = fc.string({ unit: fc.constantFrom(...middleChars), minLength: 1, maxLength: 20 });
const trailingArb = fc.string({
  unit: fc.constantFrom(...Array.from(' :abcXYZ09!?é☃😀;=@\\#')),
  maxLength: 60,
});
const prefixArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9.!@_-]{0,30}$/);
const tagArb = fc.dictionary(
  fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
  fc.string({ unit: fc.constantFrom(...Array.from('abc XYZ;\\é')), maxLength: 15 }),
  { maxKeys: 4 },
);

describe('parseIrcLine properties', () => {
  it('parses any generated valid line without throwing and recovers its parts', () => {
    fc.assert(
      fc.property(
        fc.record({
          tags: fc.option(tagArb, { nil: undefined }),
          prefix: fc.option(prefixArb, { nil: undefined }),
          command: commandArb,
          middle: fc.array(middleArb, { maxLength: 8 }),
          trailing: fc.option(trailingArb, { nil: undefined }),
        }),
        ({ tags, prefix, command, middle, trailing }) => {
          // Assemble the line by hand so the test does not depend on the serializer.
          const escape = (v: string): string =>
            v.replaceAll('\\', '\\\\').replaceAll(';', '\\:').replaceAll(' ', '\\s');
          const tagText =
            tags === undefined || Object.keys(tags).length === 0
              ? ''
              : `@${Object.entries(tags)
                  .map(([k, v]) => (v === '' ? k : `${k}=${escape(v)}`))
                  .join(';')} `;
          const parts = [
            prefix === undefined ? '' : `:${prefix} `,
            command,
            ...middle.map((m) => ` ${m}`),
            trailing === undefined ? '' : ` :${trailing}`,
          ];
          const result = parseIrcLine(`${tagText}${parts.join('')}`);

          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expect(result.value.command).toBe(command);
          expect(result.value.prefix?.raw).toBe(prefix);
          expect(result.value.params).toEqual(
            trailing === undefined ? middle : [...middle, trailing],
          );
          for (const [k, v] of Object.entries(tags ?? {})) {
            expect(result.value.tags.get(k)).toBe(v);
          }
        },
      ),
    );
  });

  it('never throws on arbitrary garbage input', () => {
    const garbage = fc.oneof(
      fc.string(),
      fc.string({ unit: 'binary' }),
      fc.string({ unit: 'grapheme', maxLength: 200 }),
      fc.uint8Array({ maxLength: 300 }).map((bytes) => Buffer.from(bytes).toString('latin1')),
      fc.string({ maxLength: 12000 }),
      fc
        .array(fc.constantFrom('@', ':', ' ', ';', '=', '\\', '\r', '\n', '\0', 'A', '1', '#', '!'))
        .map((a) => a.join('')),
      fc.anything().map((value) => value as string),
    );
    fc.assert(
      fc.property(garbage, (input) => {
        const result = parseIrcLine(input);
        expect(typeof result.ok).toBe('boolean');
      }),
      { numRuns: 500 },
    );
  });
});
