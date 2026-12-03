import { useEffect, useState } from 'react';
import type { ConnectionState } from '@irc-reborn/shared';
import { connectionStateOf } from './api.js';

/** `offline`: the browser cannot reach the gateway. Otherwise the server's IRC state. */
export interface GatewayStatus {
  socket: 'connecting' | 'open' | 'offline';
  irc: ConnectionState | undefined;
}

const MAX_RETRY_MS = 15_000;

/** Keep a WebSocket to /ws open, reconnecting with backoff, and track connection state. */
export function useGateway(): GatewayStatus {
  const [status, setStatus] = useState<GatewayStatus>({ socket: 'connecting', irc: undefined });

  useEffect(() => {
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let attempt = 0;
    let stopped = false;

    const connect = (): void => {
      const url = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`;
      try {
        socket = new WebSocket(url);
      } catch {
        schedule();
        return;
      }
      socket.addEventListener('open', () => {
        attempt = 0;
        setStatus((s) => ({ ...s, socket: 'open' }));
      });
      socket.addEventListener('message', (event: MessageEvent<unknown>) => {
        if (typeof event.data !== 'string') return;
        const irc = connectionStateOf(event.data);
        if (irc !== undefined) setStatus({ socket: 'open', irc });
      });
      socket.addEventListener('close', () => {
        setStatus({ socket: 'offline', irc: undefined });
        schedule();
      });
    };

    const schedule = (): void => {
      if (stopped) return;
      const delay = Math.min(1000 * 2 ** attempt, MAX_RETRY_MS);
      attempt++;
      timer = window.setTimeout(connect, delay);
    };

    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      socket?.close();
    };
  }, []);

  return status;
}
