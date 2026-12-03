import { describe, expect, it } from 'vitest';
import { mapParsedLine, type MapContext, type MappedLine } from './map.js';
import { parseIrcLine } from './parse.js';

const context: MapContext = {
  now: '2026-01-01T00:00:00.000Z',
  messageId: 'generated-id',
  sharedChannels: ['#a', '#b'],
};

function map(line: string, ctx: MapContext = context): MappedLine | undefined {
  const parsed = parseIrcLine(line);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return mapParsedLine(parsed.value, ctx);
}

describe('mapParsedLine', () => {
  it('maps a channel PRIVMSG to a Message', () => {
    expect(map(':bob!b@h PRIVMSG #general :hi all')).toEqual({
      kind: 'message',
      message: {
        id: 'generated-id',
        channel: '#general',
        nick: 'bob',
        text: 'hi all',
        timestamp: context.now,
      },
    });
  });

  it('uses msgid and time tags when present and valid', () => {
    const mapped = map('@msgid=m1;time=2026-02-03T04:05:06Z :bob!b@h PRIVMSG #g :x');
    expect(mapped).toMatchObject({
      kind: 'message',
      message: { id: 'm1', timestamp: '2026-02-03T04:05:06.000Z' },
    });
    const badTime = map('@time=garbage :bob!b@h PRIVMSG #g :x');
    expect(badTime).toMatchObject({ message: { timestamp: context.now } });
  });

  it('ignores private messages, server lines and incomplete lines', () => {
    expect(map(':bob!b@h PRIVMSG alice :psst')).toBeUndefined();
    expect(map(':irc.example.net PRIVMSG #g :from server')).toBeUndefined();
    expect(map(':bob!b@h PRIVMSG #g')).toBeUndefined();
    expect(map(':bob!b@h PING')).toBeUndefined();
    expect(map('PRIVMSG #g :no prefix')).toBeUndefined();
  });

  it('maps JOIN, including a comma list', () => {
    expect(map(':bob!b@h JOIN #a,#b')).toEqual({
      kind: 'events',
      events: [
        { type: 'join', channel: '#a', nick: 'bob', timestamp: context.now },
        { type: 'join', channel: '#b', nick: 'bob', timestamp: context.now },
      ],
    });
  });

  it('maps PART with and without a reason', () => {
    expect(map(':bob!b@h PART #a :later')).toEqual({
      kind: 'events',
      events: [
        { type: 'part', channel: '#a', nick: 'bob', timestamp: context.now, reason: 'later' },
      ],
    });
    const noReason = map(':bob!b@h PART #a');
    expect(noReason).toEqual({
      kind: 'events',
      events: [{ type: 'part', channel: '#a', nick: 'bob', timestamp: context.now }],
    });
  });

  it('maps QUIT and NICK to one event per shared channel', () => {
    expect(map(':bob!b@h QUIT :Ping timeout')).toEqual({
      kind: 'events',
      events: [
        {
          type: 'quit',
          channel: '#a',
          nick: 'bob',
          timestamp: context.now,
          reason: 'Ping timeout',
        },
        {
          type: 'quit',
          channel: '#b',
          nick: 'bob',
          timestamp: context.now,
          reason: 'Ping timeout',
        },
      ],
    });
    expect(map(':bob!b@h NICK :robert')).toEqual({
      kind: 'events',
      events: [
        { type: 'nick', channel: '#a', nick: 'bob', newNick: 'robert', timestamp: context.now },
        { type: 'nick', channel: '#b', nick: 'bob', newNick: 'robert', timestamp: context.now },
      ],
    });
    expect(map(':bob!b@h QUIT', { ...context, sharedChannels: [] })).toEqual({
      kind: 'events',
      events: [],
    });
  });

  it('maps TOPIC', () => {
    expect(map(':bob!b@h TOPIC #a :new topic')).toEqual({
      kind: 'events',
      events: [
        { type: 'topic', channel: '#a', nick: 'bob', topic: 'new topic', timestamp: context.now },
      ],
    });
    expect(map(':bob!b@h TOPIC #a')).toBeUndefined();
  });
});
