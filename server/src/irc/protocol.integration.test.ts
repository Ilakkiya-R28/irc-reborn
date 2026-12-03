import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ServerEvent } from '@irc-reborn/shared';
import { createDevIrcServer, type DevIrcServer } from '../../scripts/dev-irc-server.js';
import { createGateway, type Gateway } from '../gateway/gateway.js';
import { IrcConnection } from './connection.js';

/** Poll until `check` returns a value other than undefined. */
async function until<T>(check: () => T | undefined, what: string, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A bare socket that behaves like another human on the network. */
class Peer {
  readonly lines: string[] = [];
  private buffer = '';
  private constructor(private readonly socket: net.Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      const parts = this.buffer.split('\r\n');
      this.buffer = parts.pop() ?? '';
      this.lines.push(...parts);
    });
    socket.on('error', () => undefined);
  }
  static async connect(port: number, nick: string): Promise<Peer> {
    const socket = net.connect({ port, host: '127.0.0.1' });
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    const peer = new Peer(socket);
    peer.send(`NICK ${nick}\r\nUSER ${nick} 0 * :${nick}\r\n`);
    await until(() => peer.lines.find((l) => l.includes(' 004 ')), 'peer registration');
    return peer;
  }
  send(raw: string): void {
    this.socket.write(raw);
  }
  saw(fragment: string): string | undefined {
    return this.lines.find((l) => l.includes(fragment));
  }
  close(): void {
    this.socket.destroy();
  }
}

let devServer: DevIrcServer;
let connection: IrcConnection;
let events: ServerEvent[];
const cleanups: (() => void | Promise<void>)[] = [];

function startConnection(port: number): IrcConnection {
  const conn = new IrcConnection({
    config: { host: '127.0.0.1', port, nick: 'reborn', channels: ['#general'] },
    backoff: { baseMs: 20, maxMs: 100 },
  });
  conn.subscribe((event) => events.push(event));
  cleanups.push(() => {
    conn.stop();
  });
  conn.start();
  return conn;
}

const findEvent = <T extends ServerEvent['type']>(
  list: ServerEvent[],
  type: T,
  predicate: (event: Extract<ServerEvent, { type: T }>) => boolean = () => true,
): Extract<ServerEvent, { type: T }> | undefined =>
  list.find(
    (e): e is Extract<ServerEvent, { type: T }> =>
      e.type === type && predicate(e as Extract<ServerEvent, { type: T }>),
  );

beforeEach(async () => {
  events = [];
  devServer = await createDevIrcServer({ port: 0 });
  cleanups.push(() => devServer.close());
  connection = startConnection(devServer.port);
  await until(() => (connection.getState() === 'connected' ? true : undefined), 'connected state');
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('IrcConnection against the dev IRC server', () => {
  it('joins configured channels and emits messages and channel events', async () => {
    const peer = await Peer.connect(devServer.port, 'alice');
    cleanups.push(() => {
      peer.close();
    });
    await until(
      () =>
        findEvent(
          events,
          'channel_event',
          (e) => e.event.type === 'join' && e.event.nick === 'reborn',
        ),
      'own join',
    );

    peer.send('JOIN #general\r\n');
    await until(
      () =>
        findEvent(
          events,
          'channel_event',
          (e) => e.event.type === 'join' && e.event.nick === 'alice',
        ),
      'peer join event',
    );
    peer.send('PRIVMSG #general :hello bot\r\n');
    const message = await until(() => findEvent(events, 'message'), 'message event');
    expect(message.message).toMatchObject({
      channel: '#general',
      nick: 'alice',
      text: 'hello bot',
    });

    peer.send('TOPIC #general :ghosts\r\n');
    await until(
      () =>
        findEvent(
          events,
          'channel_event',
          (e) => e.event.type === 'topic' && e.event.topic === 'ghosts',
        ),
      'topic event',
    );
    peer.send('NICK alicia\r\n');
    await until(
      () =>
        findEvent(
          events,
          'channel_event',
          (e) => e.event.type === 'nick' && e.event.newNick === 'alicia',
        ),
      'nick event',
    );
    peer.send('QUIT :bye\r\n');
    await until(
      () =>
        findEvent(
          events,
          'channel_event',
          (e) => e.event.type === 'quit' && e.event.nick === 'alicia',
        ),
      'quit event',
    );
  });

  it('sends messages to the channel and reports them as events', async () => {
    const peer = await Peer.connect(devServer.port, 'alice');
    cleanups.push(() => {
      peer.close();
    });
    peer.send('JOIN #general\r\n');
    await until(() => peer.saw(' 366 '), 'peer joined');

    expect(connection.sendMessage('#general', 'hi alice').ok).toBe(true);
    await until(() => peer.saw('PRIVMSG #general :hi alice'), 'peer receiving message');
    const own = findEvent(events, 'message', (e) => e.message.nick === 'reborn');
    expect(own?.message.text).toBe('hi alice');
  });

  it('validates send and join requests', () => {
    expect(connection.sendMessage('general', 'x')).toMatchObject({
      ok: false,
      error: { code: 'invalid_channel' },
    });
    expect(connection.sendMessage('#general', 'a\r\nQUIT')).toMatchObject({
      ok: false,
      error: { code: 'invalid_text' },
    });
    expect(connection.sendMessage('#nowhere', 'x')).toMatchObject({
      ok: false,
      error: { code: 'not_in_channel' },
    });
    expect(connection.joinChannel('bad channel')).toMatchObject({
      ok: false,
      error: { code: 'invalid_channel' },
    });
  });

  it('reconnects with backoff after the server goes away and rejoins channels', async () => {
    const port = devServer.port;
    await devServer.close();
    await until(
      () => (connection.getState() === 'reconnecting' ? true : undefined),
      'reconnecting state',
    );

    devServer = await createDevIrcServer({ port });
    cleanups.push(() => devServer.close());
    await until(
      () => (connection.getState() === 'connected' ? true : undefined),
      'reconnected',
      5000,
    );

    const peer = await Peer.connect(port, 'alice');
    cleanups.push(() => {
      peer.close();
    });
    peer.send('JOIN #general\r\n');
    await until(() => peer.saw(' 366 '), 'peer joined');
    expect(peer.saw(' 353 ')).toContain('reborn'); // The bot rejoined #general.
    const states = events.filter((e) => e.type === 'connection').map((e) => e.state);
    expect(states).toEqual(expect.arrayContaining(['connecting', 'connected', 'reconnecting']));
  });
});

describe('WebSocket gateway', () => {
  let gateway: Gateway;
  let url: string;

  beforeEach(async () => {
    gateway = createGateway({ backend: connection, allowedOrigins: ['http://localhost:5173'] });
    cleanups.push(() => gateway.close());
    const port = await gateway.listen(0, '127.0.0.1');
    url = `ws://127.0.0.1:${String(port)}/ws`;
  });

  async function openClient(
    headers: Record<string, string> = {},
  ): Promise<{ ws: WebSocket; received: ServerEvent[] }> {
    const ws = new WebSocket(url, { headers });
    const received: ServerEvent[] = [];
    ws.on('message', (data) => {
      received.push(JSON.parse((data as Buffer).toString('utf8')) as ServerEvent);
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    cleanups.push(() => {
      ws.terminate();
    });
    return { ws, received };
  }

  it('streams IRC events to browsers and accepts send/join commands', async () => {
    const { ws, received } = await openClient({ Origin: 'http://localhost:5173' });
    await until(
      () => findEvent(received, 'connection', (e) => e.state === 'connected'),
      'initial state',
    );

    const peer = await Peer.connect(devServer.port, 'alice');
    cleanups.push(() => {
      peer.close();
    });
    peer.send('JOIN #general\r\nJOIN #extra\r\n');
    await until(() => peer.saw('#extra'), 'peer joined');

    peer.send('PRIVMSG #general :from irc\r\n');
    const incoming = await until(() => findEvent(received, 'message'), 'message over ws');
    expect(incoming.message).toMatchObject({
      nick: 'alice',
      text: 'from irc',
      channel: '#general',
    });

    ws.send(JSON.stringify({ type: 'send_message', channel: '#general', text: 'from browser' }));
    await until(() => peer.saw('PRIVMSG #general :from browser'), 'browser message on IRC');

    ws.send(JSON.stringify({ type: 'join_channel', channel: '#extra' }));
    await until(
      () =>
        findEvent(
          received,
          'channel_event',
          (e) =>
            e.event.type === 'join' && e.event.nick === 'reborn' && e.event.channel === '#extra',
        ),
      'join over ws',
    );
  });

  it('rejects invalid commands with an error event and keeps the socket open', async () => {
    const { ws, received } = await openClient();
    for (const bad of [
      'nonsense',
      '{"type":"send_message","channel":"#general","text":"a\\r\\nQUIT"}',
      '{"type":"join_channel","channel":"nope"}',
    ]) {
      ws.send(bad);
    }
    ws.send(JSON.stringify({ type: 'send_message', channel: '#nowhere', text: 'x' }));
    await until(
      () => (received.filter((e) => e.type === 'error').length >= 4 ? true : undefined),
      'four errors',
    );
    const codes = received.filter((e) => e.type === 'error').map((e) => e.code);
    expect(codes).toEqual([
      'invalid_command',
      'invalid_command',
      'invalid_command',
      'not_in_channel',
    ]);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it('rejects disallowed origins and unknown paths', async () => {
    const bad = new WebSocket(url, { headers: { Origin: 'http://evil.example' } });
    const status = await new Promise<number>((resolve) => {
      bad.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
      });
      bad.once('error', () => undefined);
    });
    expect(status).toBe(403);

    const other = new WebSocket(url.replace('/ws', '/other'));
    const otherStatus = await new Promise<number>((resolve) => {
      other.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
      });
      other.once('error', () => undefined);
    });
    expect(otherStatus).toBe(404);
  });

  it('serves /health', async () => {
    const response = await gateway.app.inject({ method: 'GET', url: '/health' });
    expect(response.json()).toEqual({ status: 'ok', irc: 'connected' });
  });
});
