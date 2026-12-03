import type { ServerEvent } from '@irc-reborn/shared';
import type { MessageStore } from './message-store.js';

export interface EventSource {
  subscribe(listener: (event: ServerEvent) => void): () => void;
}

/**
 * Store every `message` event from `source`. A storage failure is reported to
 * `onError` and does not affect other subscribers. Returns an unsubscribe function.
 */
export function persistMessages(
  source: EventSource,
  store: MessageStore,
  onError: (error: unknown) => void = (error) => {
    console.error('Failed to store message:', error);
  },
): () => void {
  return source.subscribe((event) => {
    if (event.type !== 'message') return;
    try {
      store.addMessage(event.message);
    } catch (error) {
      onError(error);
    }
  });
}
