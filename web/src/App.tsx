import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import type { ChannelSummary } from '@irc-reborn/shared';
import { fetchChannels } from './api.js';
import { useGateway, type GatewayStatus } from './useGateway.js';

type Load =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; channels: ChannelSummary[] };

function statusText(status: GatewayStatus): string {
  if (status.socket === 'connecting') return 'connecting to server\u2026';
  if (status.socket === 'offline') return 'server offline, retrying\u2026';
  return status.irc === undefined ? 'server online' : `server online, IRC ${status.irc}`;
}

/** Minimal shell: connection status and the channel list, with clear error states. */
export function App(): JSX.Element {
  const gateway = useGateway();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ state: 'loading' });
    void fetchChannels(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setLoad(
        result.ok
          ? { state: 'ready', channels: result.value }
          : { state: 'error', message: result.error },
      );
    });
    return () => {
      controller.abort();
    };
  }, [attempt]);

  // Load again when the gateway comes back after being offline (not on the first connect).
  const wasOffline = useRef(false);
  useEffect(() => {
    if (gateway.socket === 'offline') wasOffline.current = true;
    if (gateway.socket === 'open' && wasOffline.current) {
      wasOffline.current = false;
      setAttempt((n) => n + 1);
    }
  }, [gateway.socket]);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  return (
    <main className="screen">
      <header className="title">
        <h1>IRC Reborn</h1>
        <p className={`status status-${gateway.socket}`} aria-live="polite">
          <span className="dot" aria-hidden="true" /> {statusText(gateway)}
        </p>
      </header>

      <section className="panel" aria-busy={load.state === 'loading'}>
        <h2>Channels</h2>
        {load.state === 'loading' && <p className="muted">Loading channels{'\u2026'}</p>}
        {load.state === 'error' && (
          <div role="alert" className="error">
            <p>{load.message}</p>
            <p className="muted">
              Start it with <code>npm run irc:up</code> and <code>npm run dev -w server</code>.
            </p>
            <button type="button" onClick={retry}>
              Try again
            </button>
          </div>
        )}
        {load.state === 'ready' && load.channels.length === 0 && (
          <p className="muted">
            No messages stored yet. Messages appear here once someone talks in a joined channel.
          </p>
        )}
        {load.state === 'ready' && load.channels.length > 0 && (
          <ul className="channels">
            {load.channels.map((channel) => (
              <li key={channel.name}>
                <span className="name">{channel.name}</span>
                <span className="count">
                  {channel.unreadCount > 0
                    ? `\uD83D\uDC7B ${String(channel.unreadCount)} unread`
                    : 'all read'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
