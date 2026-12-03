import type { Message, Thread } from '@irc-reborn/shared';
import { threadIdFor, titleOf } from '../threads/group.js';
import { byTime, timeOf } from './text.js';

/** A message that is known to belong to a thread. */
export type WindowMessage = Message & { threadId: string };

export interface DigestWindow {
  /** Messages in the window, in time order, each with a thread id. */
  messages: WindowMessage[];
  /** Threads that have messages in the window, holding only those message ids. */
  threads: Thread[];
}

/**
 * Restrict threads to the messages of one window. `storedThreads` provides titles
 * and start times; a thread missing from it gets a title from its first window message.
 * Pure.
 */
export function buildWindow(
  messages: readonly Message[],
  storedThreads: readonly Thread[],
): DigestWindow {
  const seen = new Set<string>();
  const placed: WindowMessage[] = [];
  for (const message of [...messages].sort(byTime)) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    placed.push({ ...message, threadId: message.threadId ?? threadIdFor(message) });
  }

  const stored = new Map(storedThreads.map((thread) => [thread.id, thread]));
  const byThread = new Map<string, WindowMessage[]>();
  for (const message of placed) {
    const list = byThread.get(message.threadId);
    if (list) list.push(message);
    else byThread.set(message.threadId, [message]);
  }

  const threads: Thread[] = [];
  for (const [id, list] of byThread) {
    const first = list[0];
    const last = list.at(-1);
    if (first === undefined || last === undefined) continue;
    const known = stored.get(id);
    threads.push({
      id,
      channel: first.channel,
      title: known?.title ?? titleOf(first.text),
      messageIds: list.map((m) => m.id),
      startedAt:
        known && timeOf(known.startedAt) <= timeOf(first.timestamp)
          ? known.startedAt
          : first.timestamp,
      lastActivityAt: last.timestamp,
    });
  }
  return { messages: placed, threads };
}

/**
 * Rank threads by activity in the window: most messages first, then most recent
 * activity, then id. Pure and deterministic.
 */
export function rankThreads(threads: readonly Thread[]): Thread[] {
  return [...threads].sort(
    (a, b) =>
      b.messageIds.length - a.messageIds.length ||
      timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
