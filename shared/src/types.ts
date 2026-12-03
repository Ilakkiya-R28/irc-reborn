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

/** What produced a digest: the LLM, or the offline extractive fallback. */
export type DigestSource = 'llm' | 'fallback';

/** Why a fallback digest was returned instead of an LLM one. */
export type DigestFallbackReason = 'no_api_key' | 'llm_error' | 'invalid_output' | 'empty_window';

/** A key topic of the window, linked to the threads it covers. */
export interface DigestTopic {
  title: string;
  /** One-line summary. */
  summary: string;
  threadIds: string[];
}

/** A decision, open question or item addressed to the reader, linked to its messages. */
export interface DigestItem {
  text: string;
  messageIds: string[];
  /** Threads of the referenced messages. */
  threadIds: string[];
}

/** A "Catch me up" summary of channel activity over a time window. */
export interface Digest {
  id: string;
  channel: string;
  /** Reader the digest was written for; addressedToYou refers to this nick. */
  nick: string;
  /** ISO 8601 timestamps. The window is (from, to]. */
  from: string;
  to: string;
  /** ISO 8601 timestamp of when the digest was produced. */
  generatedAt: string;
  source: DigestSource;
  /** Set when source is 'fallback'. */
  fallbackReason?: DigestFallbackReason;
  summary: string;
  topics: DigestTopic[];
  decisions: DigestItem[];
  openQuestions: DigestItem[];
  addressedToYou: DigestItem[];
  /** Every thread referenced anywhere in the digest. */
  threadIds: string[];
  /** Messages in the window that the digest was built from. */
  messageCount: number;
  /** True if the window was too large and some messages were left out. */
  truncated: boolean;
}

/** Non-message events on a channel. */
export type ChannelEvent =
  | { type: 'join'; channel: string; nick: string; timestamp: string }
  | { type: 'part'; channel: string; nick: string; timestamp: string; reason?: string }
  | { type: 'quit'; channel: string; nick: string; timestamp: string; reason?: string }
  | { type: 'nick'; channel: string; nick: string; newNick: string; timestamp: string }
  | { type: 'topic'; channel: string; nick: string; topic: string; timestamp: string };

/** State of the server's connection to the IRC network. */
export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

/** Events streamed from the server to browser clients over WebSocket. */
export type ServerEvent =
  | { type: 'message'; message: Message }
  | { type: 'channel_event'; event: ChannelEvent }
  | { type: 'connection'; state: ConnectionState }
  | { type: 'error'; code: string; message: string };

/** Commands sent from browser clients to the server over WebSocket. */
export type ClientCommand =
  | { type: 'send_message'; channel: string; text: string }
  | { type: 'join_channel'; channel: string };

/** One channel in the channel list, with read state for one user. */
export interface ChannelSummary {
  name: string;
  messageCount: number;
  /** ISO 8601 timestamp of the newest message. */
  lastMessageAt: string;
  /** ISO 8601 timestamp the user last marked this channel as read. Absent if never. */
  lastSeenAt?: string;
  /** Messages newer than lastSeenAt (all messages if never read). */
  unreadCount: number;
}

/** A thread together with its messages in timestamp order. */
export interface ThreadDetail {
  thread: Thread;
  messages: Message[];
}
