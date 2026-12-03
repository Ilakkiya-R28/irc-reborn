import type { ChannelEvent, Message } from '@irc-reborn/shared';
import type { ParsedIrcLine } from './parse.js';
import { isChannelTarget } from './validate.js';

export interface MapContext {
  /** Current time as an ISO 8601 string. Used when the line has no valid `time` tag. */
  now: string;
  /** Id to use for a message when the line has no `msgid` tag. */
  messageId: string;
  /**
   * Channels shared with the sender. A raw QUIT or NICK line names no channel,
   * so the caller supplies the ones the nick was in.
   */
  sharedChannels: readonly string[];
}

export type MappedLine =
  { kind: 'message'; message: Message } | { kind: 'events'; events: ChannelEvent[] };

function timestampOf(line: ParsedIrcLine, now: string): string {
  const time = line.tags.get('time');
  if (time !== undefined) {
    const parsed = new Date(time);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return now;
}

const withReason = (reason: string | undefined): { reason?: string } =>
  reason === undefined || reason === '' ? {} : { reason };

/**
 * Map a parsed PRIVMSG, JOIN, PART, QUIT, NICK or TOPIC line to shared types.
 * Returns undefined for anything else, including private messages to a nick.
 * Pure: time and ids come from `context`.
 */
export function mapParsedLine(line: ParsedIrcLine, context: MapContext): MappedLine | undefined {
  const nick = line.prefix?.nick;
  if (nick === undefined) return undefined;
  const timestamp = timestampOf(line, context.now);
  const [first, second] = line.params;

  switch (line.command) {
    case 'PRIVMSG': {
      if (first === undefined || second === undefined || !isChannelTarget(first)) return undefined;
      const id = line.tags.get('msgid') ?? context.messageId;
      return { kind: 'message', message: { id, channel: first, nick, text: second, timestamp } };
    }
    case 'JOIN': {
      if (first === undefined) return undefined;
      const events = first
        .split(',')
        .filter((channel) => isChannelTarget(channel))
        .map((channel): ChannelEvent => ({ type: 'join', channel, nick, timestamp }));
      return { kind: 'events', events };
    }
    case 'PART': {
      if (first === undefined) return undefined;
      const events = first
        .split(',')
        .filter((channel) => isChannelTarget(channel))
        .map((channel): ChannelEvent => ({
          type: 'part',
          channel,
          nick,
          timestamp,
          ...withReason(second),
        }));
      return { kind: 'events', events };
    }
    case 'QUIT': {
      const events = context.sharedChannels.map((channel): ChannelEvent => ({
        type: 'quit',
        channel,
        nick,
        timestamp,
        ...withReason(first),
      }));
      return { kind: 'events', events };
    }
    case 'NICK': {
      if (first === undefined) return undefined;
      const events = context.sharedChannels.map((channel): ChannelEvent => ({
        type: 'nick',
        channel,
        nick,
        newNick: first,
        timestamp,
      }));
      return { kind: 'events', events };
    }
    case 'TOPIC': {
      if (first === undefined || second === undefined || !isChannelTarget(first)) return undefined;
      return {
        kind: 'events',
        events: [{ type: 'topic', channel: first, nick, topic: second, timestamp }],
      };
    }
    default:
      return undefined;
  }
}
