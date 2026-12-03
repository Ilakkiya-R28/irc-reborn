/** A single chat message observed on an IRC channel. */
export interface Message {
  id: string;
  channel: string;
  nick: string;
  text: string;
  /** ISO 8601 timestamp. */
  timestamp: string;
  threadId?: string;
}

/** A group of related messages within a channel. */
export interface Thread {
  id: string;
  channel: string;
  title?: string;
  messageIds: string[];
  /** ISO 8601 timestamps. */
  startedAt: string;
  lastActivityAt: string;
}

/** A summary of channel activity over a time window. */
export interface Digest {
  id: string;
  channel: string;
  /** ISO 8601 timestamps. */
  from: string;
  to: string;
  summary: string;
  threadIds: string[];
}

/** Non-message events on a channel. */
export type ChannelEvent =
  | { type: 'join'; channel: string; nick: string; timestamp: string }
  | { type: 'part'; channel: string; nick: string; timestamp: string; reason?: string }
  | { type: 'quit'; channel: string; nick: string; timestamp: string; reason?: string }
  | { type: 'nick'; channel: string; nick: string; newNick: string; timestamp: string }
  | { type: 'topic'; channel: string; nick: string; topic: string; timestamp: string };
