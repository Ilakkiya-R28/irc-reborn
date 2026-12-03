/**
 * Minimal IRC server for local development. No external services or Docker needed.
 * Run with `npm run irc:dev` (listens on 127.0.0.1, port from IRC_PORT, default 6667).
 * Not suitable for production: no authentication, no TLS, no flood control.
 */
import net from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DevIrcServerOptions {
  /** Port to listen on. Use 0 for a random free port. */
  port?: number;
  /** Interface to bind. Defaults to loopback only. */
  host?: string;
  /** Server name used in message prefixes. */
  serverName?: string;
  /** Log connections and errors to the console. */
  verbose?: boolean;
}

export interface DevIrcServer {
  readonly port: number;
  close(): Promise<void>;
}

interface Client {
  socket: net.Socket;
  buffer: string;
  host: string;
  nick: string | undefined;
  user: string | undefined;
  realname: string;
  registered: boolean;
  /** True between `CAP LS`/`CAP REQ` and `CAP END`. */
  capNegotiating: boolean;
  channels: Set<string>;
  closed: boolean;
}

interface Channel {
  name: string;
  topic: string | undefined;
  members: Set<Client>;
}

interface ParsedLine {
  command: string;
  params: string[];
  /**
   * Client-supplied `time` tag (ISO 8601 UTC), relayed on PRIVMSG/NOTICE. Dev only: it lets
   * test scripts simulate old messages. Real servers set `time` themselves.
   */
  time?: string;
}

const MAX_LINE_LENGTH = 8192;
const NICK_PATTERN = /^[A-Za-z[\]\\`_^{|}][A-Za-z0-9[\]\\`_^{|}-]{0,29}$/;
const CHANNEL_PATTERN = /^[#&][^\s,]{1,49}$/;

/** A `time` tag value is relayed only if it is a plain ISO 8601 UTC timestamp. */
const TIME_TAG_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function timeTagOf(tags: string): string | undefined {
  for (const tag of tags.split(';')) {
    if (!tag.startsWith('time=')) continue;
    const value = tag.slice('time='.length);
    if (TIME_TAG_PATTERN.test(value) && !Number.isNaN(Date.parse(value))) return value;
  }
  return undefined;
}

export function parseLine(line: string): ParsedLine | undefined {
  let rest = line;
  let time: string | undefined;
  if (rest.startsWith('@')) {
    const space = rest.indexOf(' ');
    if (space === -1) return undefined;
    time = timeTagOf(rest.slice(1, space));
    rest = rest.slice(space + 1).trimStart();
  }
  if (rest.startsWith(':')) {
    const space = rest.indexOf(' ');
    if (space === -1) return undefined;
    rest = rest.slice(space + 1).trimStart();
  }
  const params: string[] = [];
  let trailing: string | undefined;
  const trailingAt = rest.startsWith(':') ? 0 : rest.indexOf(' :');
  if (trailingAt !== -1) {
    const start = trailingAt === 0 ? 1 : trailingAt + 2;
    trailing = rest.slice(start);
    rest = trailingAt === 0 ? '' : rest.slice(0, trailingAt);
  }
  const words = rest.split(' ').filter((w) => w.length > 0);
  const command = words.shift();
  if (command === undefined) return undefined;
  params.push(...words);
  if (trailing !== undefined) params.push(trailing);
  return { command: command.toUpperCase(), params, ...(time === undefined ? {} : { time }) };
}

const fold = (name: string): string => name.toLowerCase();

export async function createDevIrcServer(options: DevIrcServerOptions = {}): Promise<DevIrcServer> {
  const host = options.host ?? '127.0.0.1';
  const serverName = options.serverName ?? 'irc.dev.local';
  const log = (...args: unknown[]): void => {
    if (options.verbose) console.log('[dev-irc]', ...args);
  };

  const clients = new Set<Client>();
  const nicks = new Map<string, Client>();
  const channels = new Map<string, Channel>();
  const createdAt = new Date().toISOString();

  const send = (client: Client, line: string): void => {
    if (client.closed || client.socket.destroyed) return;
    client.socket.write(`${line}\r\n`);
  };
  const nickOf = (client: Client): string => client.nick ?? '*';
  const mask = (client: Client): string =>
    `${nickOf(client)}!${client.user ?? 'unknown'}@${client.host}`;
  const numeric = (client: Client, code: string, text: string): void => {
    send(client, `:${serverName} ${code} ${nickOf(client)} ${text}`);
  };

  const completeRegistration = (client: Client): void => {
    client.registered = true;
    const nick = nickOf(client);
    numeric(client, '001', `:Welcome to the dev IRC network, ${mask(client)}`);
    numeric(client, '002', `:Your host is ${serverName}, running dev-irc-server`);
    numeric(client, '003', `:This server was created ${createdAt}`);
    numeric(client, '004', `${serverName} dev-irc-server o o`);
    numeric(
      client,
      '005',
      'CHANTYPES=#& PREFIX=(o)@ NETWORK=DevIRC CASEMAPPING=rfc1459 NICKLEN=30 :are supported by this server',
    );
    numeric(client, '422', ':MOTD File is missing');
    log('registered', nick);
  };

  const maybeRegister = (client: Client): void => {
    if (client.registered || client.capNegotiating) return;
    if (client.nick !== undefined && client.user !== undefined) completeRegistration(client);
  };

  /** Send a line to every member of the channel, optionally skipping one client. */
  const broadcast = (channel: Channel, line: string, except?: Client): void => {
    for (const member of channel.members) {
      if (member !== except) send(member, line);
    }
  };

  /** Unique set of clients sharing at least one channel with `client` (excluding itself). */
  const peersOf = (client: Client): Set<Client> => {
    const peers = new Set<Client>();
    for (const name of client.channels) {
      const channel = channels.get(name);
      if (!channel) continue;
      for (const member of channel.members) {
        if (member !== client) peers.add(member);
      }
    }
    return peers;
  };

  const leaveChannel = (client: Client, channel: Channel): void => {
    channel.members.delete(client);
    client.channels.delete(fold(channel.name));
    if (channel.members.size === 0) channels.delete(fold(channel.name));
  };

  const disconnect = (client: Client, reason: string): void => {
    if (client.closed) return;
    if (client.registered) {
      const line = `:${mask(client)} QUIT :${reason}`;
      for (const peer of peersOf(client)) send(peer, line);
    }
    for (const name of [...client.channels]) {
      const channel = channels.get(name);
      if (channel) leaveChannel(client, channel);
    }
    if (client.nick !== undefined && nicks.get(fold(client.nick)) === client) {
      nicks.delete(fold(client.nick));
    }
    clients.delete(client);
    client.closed = true;
    client.socket.destroy();
    log('disconnected', client.nick ?? '(unregistered)', reason);
  };

  const handleCap = (client: Client, params: string[]): void => {
    const sub = (params[0] ?? '').toUpperCase();
    const target = nickOf(client);
    switch (sub) {
      case 'LS':
        if (!client.registered) client.capNegotiating = true;
        send(client, `:${serverName} CAP ${target} LS :`);
        break;
      case 'LIST':
        send(client, `:${serverName} CAP ${target} LIST :`);
        break;
      case 'REQ':
        if (!client.registered) client.capNegotiating = true;
        // No capabilities are supported, so every request is refused.
        send(client, `:${serverName} CAP ${target} NAK :${params[1] ?? ''}`);
        break;
      case 'END':
        client.capNegotiating = false;
        maybeRegister(client);
        break;
      default:
        numeric(client, '410', `${sub} :Invalid CAP command`);
    }
  };

  const handleNick = (client: Client, params: string[]): void => {
    const wanted = params[0];
    if (wanted === undefined || wanted === '') {
      numeric(client, '431', ':No nickname given');
      return;
    }
    if (!NICK_PATTERN.test(wanted)) {
      numeric(client, '432', `${wanted} :Erroneous nickname`);
      return;
    }
    const holder = nicks.get(fold(wanted));
    if (holder !== undefined && holder !== client) {
      numeric(client, '433', `${wanted} :Nickname is already in use`);
      return;
    }
    const previous = client.nick;
    if (previous !== undefined) nicks.delete(fold(previous));
    nicks.set(fold(wanted), client);
    if (client.registered) {
      const line = `:${mask(client)} NICK :${wanted}`;
      client.nick = wanted;
      send(client, line);
      for (const peer of peersOf(client)) send(peer, line);
    } else {
      client.nick = wanted;
      maybeRegister(client);
    }
  };

  const handleUser = (client: Client, params: string[]): void => {
    if (client.registered) {
      numeric(client, '462', ':You may not reregister');
      return;
    }
    const [user, , , realname] = params;
    if (user === undefined || realname === undefined) {
      numeric(client, '461', 'USER :Not enough parameters');
      return;
    }
    client.user = user;
    client.realname = realname;
    maybeRegister(client);
  };

  const sendNames = (client: Client, channel: Channel): void => {
    const names = [...channel.members].map(nickOf).join(' ');
    numeric(client, '353', `= ${channel.name} :${names}`);
    numeric(client, '366', `${channel.name} :End of /NAMES list.`);
  };

  const handleJoin = (client: Client, params: string[]): void => {
    const list = params[0];
    if (list === undefined) {
      numeric(client, '461', 'JOIN :Not enough parameters');
      return;
    }
    for (const name of list.split(',')) {
      if (!CHANNEL_PATTERN.test(name) || name.includes('\u0007')) {
        numeric(client, '403', `${name} :No such channel`);
        continue;
      }
      let channel = channels.get(fold(name));
      if (channel?.members.has(client)) continue;
      if (!channel) {
        channel = { name, topic: undefined, members: new Set() };
        channels.set(fold(name), channel);
      }
      channel.members.add(client);
      client.channels.add(fold(name));
      broadcast(channel, `:${mask(client)} JOIN ${channel.name}`);
      if (channel.topic !== undefined) numeric(client, '332', `${channel.name} :${channel.topic}`);
      sendNames(client, channel);
    }
  };

  const handlePart = (client: Client, params: string[]): void => {
    const list = params[0];
    if (list === undefined) {
      numeric(client, '461', 'PART :Not enough parameters');
      return;
    }
    const reason = params[1];
    for (const name of list.split(',')) {
      const channel = channels.get(fold(name));
      if (!channel) {
        numeric(client, '403', `${name} :No such channel`);
      } else if (!channel.members.has(client)) {
        numeric(client, '442', `${channel.name} :You're not on that channel`);
      } else {
        const suffix = reason === undefined ? '' : ` :${reason}`;
        broadcast(channel, `:${mask(client)} PART ${channel.name}${suffix}`);
        leaveChannel(client, channel);
      }
    }
  };

  const handleMessage = (
    client: Client,
    command: string,
    params: string[],
    time: string | undefined,
  ): void => {
    const [targets, text] = params;
    if (targets === undefined || targets === '') {
      numeric(client, '411', `:No recipient given (${command})`);
      return;
    }
    if (text === undefined || text === '') {
      numeric(client, '412', ':No text to send');
      return;
    }
    for (const target of targets.split(',')) {
      const tags = time === undefined ? '' : `@time=${time} `;
      const line = `${tags}:${mask(client)} ${command} ${target} :${text}`;
      if (target.startsWith('#') || target.startsWith('&')) {
        const channel = channels.get(fold(target));
        if (!channel) numeric(client, '403', `${target} :No such channel`);
        else if (!channel.members.has(client)) {
          numeric(client, '404', `${channel.name} :Cannot send to channel`);
        } else broadcast(channel, line, client);
      } else {
        const recipient = nicks.get(fold(target));
        if (recipient?.registered) send(recipient, line);
        else numeric(client, '401', `${target} :No such nick/channel`);
      }
    }
  };

  const handleTopic = (client: Client, params: string[]): void => {
    const name = params[0];
    if (name === undefined) {
      numeric(client, '461', 'TOPIC :Not enough parameters');
      return;
    }
    const channel = channels.get(fold(name));
    if (!channel) {
      numeric(client, '403', `${name} :No such channel`);
      return;
    }
    if (!channel.members.has(client)) {
      numeric(client, '442', `${channel.name} :You're not on that channel`);
      return;
    }
    const newTopic = params[1];
    if (newTopic === undefined) {
      if (channel.topic === undefined) numeric(client, '331', `${channel.name} :No topic is set`);
      else numeric(client, '332', `${channel.name} :${channel.topic}`);
      return;
    }
    channel.topic = newTopic;
    broadcast(channel, `:${mask(client)} TOPIC ${channel.name} :${newTopic}`);
  };

  const handleLine = (client: Client, raw: string): void => {
    const parsed = parseLine(raw);
    if (!parsed) return;
    const { command, params, time } = parsed;
    log('<-', nickOf(client), raw);

    switch (command) {
      case 'CAP':
        handleCap(client, params);
        return;
      case 'PING':
        send(client, `:${serverName} PONG ${serverName} :${params[0] ?? serverName}`);
        return;
      case 'PONG':
        return;
      case 'NICK':
        handleNick(client, params);
        return;
      case 'USER':
        handleUser(client, params);
        return;
      case 'QUIT':
        send(client, `ERROR :Closing link (${params[0] ?? 'Client quit'})`);
        disconnect(client, params[0] ?? 'Client quit');
        return;
    }
    if (!client.registered) {
      numeric(client, '451', ':You have not registered');
      return;
    }
    switch (command) {
      case 'JOIN':
        handleJoin(client, params);
        return;
      case 'PART':
        handlePart(client, params);
        return;
      case 'PRIVMSG':
      case 'NOTICE':
        handleMessage(client, command, params, time);
        return;
      case 'TOPIC':
        handleTopic(client, params);
        return;
      default:
        numeric(client, '421', `${command} :Unknown command`);
    }
  };

  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    const client: Client = {
      socket,
      buffer: '',
      host: socket.remoteAddress ?? 'localhost',
      nick: undefined,
      user: undefined,
      realname: '',
      registered: false,
      capNegotiating: false,
      channels: new Set(),
      closed: false,
    };
    clients.add(client);
    log('connection from', client.host);

    socket.on('data', (chunk: string) => {
      client.buffer += chunk;
      // Only act on complete lines; keep any trailing partial line buffered.
      let newline = client.buffer.indexOf('\n');
      while (newline !== -1) {
        const line = client.buffer.slice(0, newline).replace(/\r$/, '');
        client.buffer = client.buffer.slice(newline + 1);
        if (line.length > 0) handleLine(client, line);
        if (client.closed) return;
        newline = client.buffer.indexOf('\n');
      }
      if (client.buffer.length > MAX_LINE_LENGTH) {
        send(client, 'ERROR :Closing link (Line too long)');
        disconnect(client, 'Line too long');
      }
    });
    socket.on('error', (err) => {
      disconnect(client, `Error: ${err.message}`);
    });
    socket.on('close', () => {
      disconnect(client, 'Connection closed');
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(options.port ?? 6667, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Unexpected server address');
  }

  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolveClose) => {
        for (const client of clients) client.socket.destroy();
        server.close(() => {
          resolveClose();
        });
      }),
  };
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === '') return 6667;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid IRC_PORT: ${value}`);
  }
  return port;
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const port = parsePort(process.env.IRC_PORT);
  createDevIrcServer({ port, verbose: true })
    .then((server) => {
      console.log(`Dev IRC server listening on 127.0.0.1:${String(server.port)}`);
      const shutdown = (): void => {
        void server.close().then(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err: unknown) => {
      console.error('Failed to start dev IRC server:', err);
      process.exit(1);
    });
}
