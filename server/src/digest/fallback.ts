import type { DigestItem, Message, Thread } from '@irc-reborn/shared';
import type { DigestContent } from './schema.js';
import { byTime, cut, flatten, mentionsNick } from './text.js';
import { rankThreads } from './window.js';

const MAX_TOPICS = 5;
const MAX_ITEMS = 10;
const MAX_TEXT = 200;
/** The decision words from the spec, matched as whole words, ignoring case. */
const DECISION_PATTERN = /\b(?:decided|agreed|we will)\b/i;

const toItem = (message: Message, threadOf: ReadonlyMap<string, string>): DigestItem => {
  const threadId = threadOf.get(message.id) ?? message.threadId;
  return {
    text: `${message.nick}: ${cut(flatten(message.text), MAX_TEXT)}`,
    messageIds: [message.id],
    threadIds: threadId === undefined ? [] : [threadId],
  };
};

/** The newest `max` entries of a time-sorted list, still in time order. */
const newest = <T>(list: readonly T[], max: number): T[] =>
  list.slice(Math.max(list.length - max, 0));

/**
 * Offline extractive digest, used without an API key or when the LLM fails.
 * Pure and deterministic. Only ids from `messages` and `threads` are referenced.
 */
export function buildFallbackDigest(
  messages: readonly Message[],
  threads: readonly Thread[],
  nick: string,
): DigestContent {
  const sorted = [...messages].sort(byTime);
  const messageIds = new Set(sorted.map((m) => m.id));
  const threadOf = new Map<string, string>();
  for (const thread of threads) for (const id of thread.messageIds) threadOf.set(id, thread.id);

  const topics = rankThreads(threads.filter((t) => t.messageIds.some((id) => messageIds.has(id))))
    .slice(0, MAX_TOPICS)
    .map((thread) => {
      const own = sorted.filter((m) => threadOf.get(m.id) === thread.id);
      const people = [...new Set(own.map((m) => m.nick))];
      const shown =
        people.slice(0, 3).join(', ') +
        (people.length > 3 ? ` and ${String(people.length - 3)} more` : '');
      return {
        title: cut(flatten(thread.title ?? own[0]?.text ?? 'Conversation'), 120),
        summary: `${String(own.length)} message${own.length === 1 ? '' : 's'} from ${shown}.`,
        threadIds: [thread.id],
      };
    });

  const lowerNick = nick.toLowerCase();
  const addressed = sorted.filter(
    (m) => m.nick.toLowerCase() !== lowerNick && mentionsNick(m.text, nick),
  );
  const questions = sorted.filter((m) => m.text.includes('?'));
  const decisions = sorted.filter((m) => DECISION_PATTERN.test(m.text));

  const people = new Set(sorted.map((m) => m.nick)).size;
  const busiest = topics[0];
  const summary =
    sorted.length === 0
      ? 'No new messages.'
      : `${String(sorted.length)} message${sorted.length === 1 ? '' : 's'} in ${String(threads.length)} thread${threads.length === 1 ? '' : 's'} from ${String(people)} ${people === 1 ? 'person' : 'people'}.` +
        (busiest === undefined ? '' : ` Most active: "${busiest.title}".`);

  return {
    summary,
    topics,
    decisions: newest(decisions, MAX_ITEMS).map((m) => toItem(m, threadOf)),
    openQuestions: newest(questions, MAX_ITEMS).map((m) => toItem(m, threadOf)),
    addressedToYou: newest(addressed, MAX_ITEMS).map((m) => toItem(m, threadOf)),
  };
}
