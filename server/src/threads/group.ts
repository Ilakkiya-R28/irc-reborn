import type { Message, Thread } from '@irc-reborn/shared';

/** A gap longer than this between messages in a channel starts a new thread. */
export const THREAD_GAP_MS = 10 * 60 * 1000;
/**
 * How far back an explicit reference (quote, addressed nick, @mention) can reach.
 * A reply to someone's earlier message can rejoin their thread after the gap closed it.
 */
export const REFERENCE_HORIZON_MS = 60 * 60 * 1000;
const MIN_QUOTE_LENGTH = 8;
const TITLE_LENGTH = 80;

const NICK_CHARS = String.raw`[A-Za-z[\]\\\x60_^{|}][A-Za-z0-9[\]\\\x60_^{|}-]{0,29}`;
const ADDRESS_PATTERN = new RegExp(`^(${NICK_CHARS})[:,]\\s`);
const MENTION_PATTERN = new RegExp(`(?<![A-Za-z0-9_])@(${NICK_CHARS})`, 'g');
const QUOTE_LINE_PATTERN = /^>\s*(.+)$/gm;
const QUOTED_TEXT_PATTERN = /"([^"\r\n]+)"|\u201C([^\u201D\r\n]+)\u201D/g;

/** A stored message together with the thread it was assigned to. */
export type PlacedMessage = Message & { threadId: string };

export interface References {
  /** Lower-cased nick the message opens with (`alice: ...`), if any. */
  addressed: string | undefined;
  /** Lower-cased `@mentions`, in order, without duplicates. */
  mentions: string[];
  /** Normalized quoted fragments of at least 8 characters. */
  quotes: string[];
}

const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

function toMs(timestamp: string): number {
  const ms = Date.parse(timestamp);
  return Number.isNaN(ms) ? 0 : ms;
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Total order over messages, so grouping does not depend on input order. */
function compareMessages(a: Message, b: Message): number {
  return (
    toMs(a.timestamp) - toMs(b.timestamp) ||
    compareStrings(a.id, b.id) ||
    compareStrings(a.channel, b.channel) ||
    compareStrings(a.nick, b.nick) ||
    compareStrings(a.text, b.text) ||
    compareStrings(a.timestamp, b.timestamp)
  );
}

/** Find the nick addressed, the nicks mentioned and the text quoted in a message. */
export function extractReferences(text: string): References {
  const addressed = ADDRESS_PATTERN.exec(text)?.[1]?.toLowerCase();

  const mentions: string[] = [];
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const nick = match[1]?.toLowerCase();
    if (nick !== undefined && !mentions.includes(nick)) mentions.push(nick);
  }

  const quotes: string[] = [];
  const candidates = [
    ...Array.from(text.matchAll(QUOTE_LINE_PATTERN), (m) => m[1]),
    ...Array.from(text.matchAll(QUOTED_TEXT_PATTERN), (m) => m[1] ?? m[2]),
  ];
  for (const candidate of candidates) {
    const quote = candidate === undefined ? '' : normalize(candidate);
    if (quote.length >= MIN_QUOTE_LENGTH && !quotes.includes(quote)) quotes.push(quote);
  }
  return { addressed, mentions, quotes };
}

/**
 * Decide which existing thread `message` belongs to.
 *
 * `history` holds earlier messages (any channel) sorted by time, oldest first, each with
 * its thread id. Returns undefined when the message starts a new thread.
 * Pure: it never reads the clock or the database.
 */
export function chooseThread(
  message: Message,
  history: readonly PlacedMessage[],
): string | undefined {
  const ms = toMs(message.timestamp);
  const channel = message.channel.toLowerCase();

  // Messages in the same channel within the reference horizon, newest first.
  const window: PlacedMessage[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const candidate = history[i];
    if (candidate === undefined) continue;
    if (ms - toMs(candidate.timestamp) > REFERENCE_HORIZON_MS) break;
    if (candidate.channel.toLowerCase() === channel) window.push(candidate);
  }
  const newest = window[0];
  if (newest === undefined) return undefined;

  const references = extractReferences(message.text);
  for (const quote of references.quotes) {
    const hit = window.find((candidate) => normalize(candidate.text).includes(quote));
    if (hit) return hit.threadId;
  }

  const sender = message.nick.toLowerCase();
  const nicks = references.addressed === undefined ? [] : [references.addressed];
  for (const nick of [...nicks, ...references.mentions]) {
    if (nick === sender) continue;
    const hit = window.find((candidate) => candidate.nick.toLowerCase() === nick);
    if (hit) return hit.threadId;
  }
  // No reference: continue the previous message's thread unless the gap closed it.
  return ms - toMs(newest.timestamp) > THREAD_GAP_MS ? undefined : newest.threadId;
}

/** Thread id for a thread that starts with `firstMessage`. */
export const threadIdFor = (firstMessage: Message): string => `t_${firstMessage.id}`;

/** Short title for a thread: its first message, on one line, at most 80 characters. */
export function titleOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length === 0) return '(no text)';
  const chars = Array.from(flat);
  return chars.length <= TITLE_LENGTH ? flat : `${chars.slice(0, TITLE_LENGTH - 1).join('')}\u2026`;
}

interface ThreadBuilder {
  id: string;
  channel: string;
  title: string;
  startedAt: string;
  lastActivityAt: string;
  messageIds: string[];
}

/**
 * Group messages into conversation threads, per channel.
 *
 * Pure and deterministic: the result does not depend on the order of `messages`.
 * Messages with the same id are treated as one message. Every message ends up in
 * exactly one thread, and ids inside a thread are in timestamp order.
 */
export function groupIntoThreads(messages: readonly Message[]): Thread[] {
  const sorted = [...messages].sort(compareMessages);
  const seen = new Set<string>();
  const placed: PlacedMessage[] = [];
  const builders = new Map<string, ThreadBuilder>();

  for (const message of sorted) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);

    const threadId = chooseThread(message, placed) ?? threadIdFor(message);
    placed.push({ ...message, threadId });

    const builder = builders.get(threadId);
    if (builder === undefined) {
      builders.set(threadId, {
        id: threadId,
        channel: message.channel,
        title: titleOf(message.text),
        startedAt: message.timestamp,
        lastActivityAt: message.timestamp,
        messageIds: [message.id],
      });
    } else {
      builder.lastActivityAt = message.timestamp;
      builder.messageIds.push(message.id);
    }
  }
  return [...builders.values()];
}
