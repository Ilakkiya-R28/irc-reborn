import type { ChannelSummary, ConnectionState } from '@irc-reborn/shared';

export type ApiResult<T> = { ok: true; value: T } | { ok: false; error: string };

const REQUEST_TIMEOUT_MS = 8000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isChannelSummary(value: unknown): value is ChannelSummary {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.messageCount === 'number' &&
    typeof value.unreadCount === 'number' &&
    typeof value.lastMessageAt === 'string' &&
    (value.lastSeenAt === undefined || typeof value.lastSeenAt === 'string')
  );
}

async function getJson(path: string, signal?: AbortSignal): Promise<ApiResult<unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const onAbort = (): void => {
    controller.abort();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetch(path, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      // Vite answers with 5xx when the backend is down; the backend answers JSON errors.
      return {
        ok: false,
        error:
          response.status >= 500
            ? `The server is unreachable (HTTP ${String(response.status)}). Is the backend running?`
            : `Request failed (HTTP ${String(response.status)}).`,
      };
    }
    try {
      return { ok: true, value: await response.json() };
    } catch {
      return { ok: false, error: 'The server sent a response that is not JSON.' };
    }
  } catch {
    if (signal?.aborted) return { ok: false, error: 'Cancelled.' };
    return {
      ok: false,
      error: controller.signal.aborted
        ? 'The server did not answer in time.'
        : 'Could not reach the server.',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** GET /api/channels, validated before use. */
export async function fetchChannels(signal?: AbortSignal): Promise<ApiResult<ChannelSummary[]>> {
  const result = await getJson('/api/channels', signal);
  if (!result.ok) return result;
  if (!Array.isArray(result.value) || !result.value.every(isChannelSummary)) {
    return { ok: false, error: 'The server sent an unexpected channel list.' };
  }
  return { ok: true, value: result.value };
}

const CONNECTION_STATES: readonly ConnectionState[] = [
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
];

/** The IRC connection state from a gateway event, if the event is one. */
export function connectionStateOf(raw: string): ConnectionState | undefined {
  try {
    const data: unknown = JSON.parse(raw);
    if (isRecord(data) && data.type === 'connection') {
      return CONNECTION_STATES.find((state) => state === data.state);
    }
  } catch {
    // Not JSON; ignore.
  }
  return undefined;
}
