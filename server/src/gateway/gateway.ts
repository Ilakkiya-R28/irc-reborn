import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { ServerEvent } from '@irc-reborn/shared';
import type { IrcBackend } from '../irc/connection.js';
import { MAX_COMMAND_BYTES, parseClientCommand } from './commands.js';

/** Clients with more than this much unsent data are dropped. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

export interface GatewayOptions {
  backend: IrcBackend;
  /** Origins allowed to open a WebSocket. Requests without an Origin header (non-browser) are allowed. */
  allowedOrigins: readonly string[];
}

export interface Gateway {
  app: FastifyInstance;
  /** Start listening. Resolves with the bound port. Pass 0 for a random port. */
  listen(port: number, host: string): Promise<number>;
  close(): Promise<void>;
}

function rawToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

function sendEvent(socket: WebSocket, event: ServerEvent): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
}

/** Fastify serves `/health`; a `ws` server on `/ws` streams IRC events and accepts commands. */
export function createGateway(options: GatewayOptions): Gateway {
  const { backend } = options;
  const app = Fastify({ logger: false });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_COMMAND_BYTES });

  app.get('/health', () => ({ status: 'ok', irc: backend.getState() }));

  app.server.on('upgrade', (request, socket, head) => {
    const path = (request.url ?? '').split('?')[0];
    const origin = request.headers.origin;
    if (path !== '/ws') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    if (origin !== undefined && !options.allowedOrigins.includes(origin)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => {
      wss.emit('connection', client, request);
    });
  });

  wss.on('connection', (client: WebSocket) => {
    client.on('error', () => {
      client.terminate();
    });
    sendEvent(client, { type: 'connection', state: backend.getState() });

    client.on('message', (data, isBinary) => {
      if (isBinary) {
        sendEvent(client, {
          type: 'error',
          code: 'invalid_command',
          message: 'Binary frames are not supported',
        });
        return;
      }
      const command = parseClientCommand(rawToString(data));
      if (!command.ok) {
        sendEvent(client, { type: 'error', ...command.error });
        return;
      }
      const result =
        command.value.type === 'send_message'
          ? backend.sendMessage(command.value.channel, command.value.text)
          : backend.joinChannel(command.value.channel);
      if (!result.ok) sendEvent(client, { type: 'error', ...result.error });
    });
  });

  const unsubscribe = backend.subscribe((event) => {
    const payload = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (client.bufferedAmount > MAX_BUFFERED_BYTES) client.terminate();
      else client.send(payload);
    }
  });

  return {
    app,
    async listen(port, host) {
      await app.listen({ port, host });
      return (app.server.address() as AddressInfo).port;
    },
    async close() {
      unsubscribe();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => {
        wss.close(() => {
          resolve();
        });
      });
      await app.close();
    },
  };
}
