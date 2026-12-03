import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_COMMAND_BYTES, MAX_TEXT_LENGTH, parseClientCommand } from './commands.js';

describe('parseClientCommand', () => {
  it('accepts valid commands', () => {
    expect(parseClientCommand('{"type":"join_channel","channel":"#general"}')).toEqual({
      ok: true,
      value: { type: 'join_channel', channel: '#general' },
    });
    expect(
      parseClientCommand('{"type":"send_message","channel":"#g","text":"hi","extra":1}'),
    ).toEqual({
      ok: true,
      value: { type: 'send_message', channel: '#g', text: 'hi' },
    });
  });

  it.each([
    ['not json'],
    ['null'],
    ['[]'],
    ['"str"'],
    ['{}'],
    ['{"type":"nope","channel":"#g"}'],
    ['{"type":"join_channel"}'],
    ['{"type":"join_channel","channel":5}'],
    ['{"type":"join_channel","channel":"general"}'],
    ['{"type":"join_channel","channel":"#a b"}'],
    ['{"type":"join_channel","channel":"#a,#b"}'],
    ['{"type":"send_message","channel":"#g"}'],
    ['{"type":"send_message","channel":"#g","text":""}'],
    ['{"type":"send_message","channel":"#g","text":5}'],
    ['{"type":"send_message","channel":"#g","text":"a\\r\\nQUIT"}'],
    ['{"type":"send_message","channel":"#g","text":"a\\u0000b"}'],
    [`{"type":"send_message","channel":"#g","text":"${'x'.repeat(MAX_TEXT_LENGTH + 1)}"}`],
    [`{"type":"send_message","channel":"#g","text":"${'x'.repeat(MAX_COMMAND_BYTES)}"}`],
  ])('rejects %s', (raw) => {
    const result = parseClientCommand(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('invalid_command');
  });

  it('never throws for arbitrary input', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json(), fc.string({ unit: 'binary' })), (raw) => {
        expect(() => parseClientCommand(raw)).not.toThrow();
      }),
    );
  });
});
