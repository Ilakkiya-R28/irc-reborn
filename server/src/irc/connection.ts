import { randomUUID } from 'node:crypto';
import { Client } from 'irc-framework';
import type { ChannelEvent, ConnectionState, ServerEvent } from '@irc-reborn/shared';
import type { IrcConfig } from '../config.js';
import { err, ok, type Result } from '../result.js';
import { backoffDelay, DEFAULT_BACKOFF, type BackoffOptions } from './backoff.js';
import { mapParsedLine } from './map.js';
import { parseIrcLine } from './parse.js';
import { serializeJoin, serializePrivmsg } from './serialize.js';
import { hasLineBreakChars, isValidChannel } from './validate.js';

export type ServiceErrorCode =
  'not_connected' | 'invalid_channel' | 'invalid_text' | 'not_in_channel' | 'line_too_long';

export interface ServiceError {
  code: ServiceErrorCode;
  message: string;
}

export type ServerEventListener = (event: ServerEvent) => void;

/** What the gateway needs from the IRC connection. */
export interface IrcBackend {
  subscribe(listener: ServerEventListener): () => void;
  getState(): ConnectionState;
  sendMessage(channel: string, text: string): Result<void, ServiceError>;
  joinChannel(channel: string): Result<void, ServiceError>;
}

export interface IrcConnectionOptions {
  config: IrcConfig;
  backoff?: BackoffOptions;
  /** Returns a number in [0, 1). Defaults to Math.random. */
  random?: () => number;
  now?: () => Date;
  newId?: () => string;
}

interface TrackedChannel {
  name: string;
  /** Lower-cased nicks. */
  nicks: Set<string>;
}

const fail = (code: ServiceErrorCode, message: string): { ok: false; error: ServiceError } =>
  err({ code, message });

/**
 * Keeps one IRC connection alive. irc-framework handles registration and PING;
 * this class parses the raw lines it receives with the pure parser and mapper,
 * reconnects with exponential backoff and jitter, and emits typed events.
 */
export class IrcConnection implements IrcBackend {
  private readonly config: IrcConfig;
  private readonly backoff: BackoffOptions;
  private readonly random: () => number;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly listeners = new Set<ServerEventListener>();
  private readonly wantedChannels: Set<string>;
  private readonly channels = new Map<string, TrackedChannel>();

  private client: Client | undefined;
  private state: ConnectionState = 'disconnected';
  private ownNick: string;
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;

  constructor(options: IrcConnectionOptions) {
    this.config = options.config;
    this.backoff = options.backoff ?? DEFAULT_BACKOFF;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? ((): Date => new Date());
    this.newId = options.newId ?? randomUUID;
    this.wantedChannels = new Set(options.config.channels);
    this.ownNick = options.config.nick;
  }

  subscribe(listener: ServerEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): ConnectionState {
    return this.state;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.setState('connecting');
    this.connectOnce();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const client = this.client;
    this.client = undefined;
    this.channels.clear();
    try {
      client?.quit('Shutting down');
    } catch {
      // The socket may already be gone.
    }
    this.setState('disconnected');
  }

  sendMessage(channel: string, text: string): Result<void, ServiceError> {
    if (!isValidChannel(channel)) return fail('invalid_channel', 'Invalid channel name');
    if (text.length === 0 || hasLineBreakChars(text)) {
      return fail('invalid_text', 'Text must be non-empty and single-line');
    }
    const client = this.client;
    if (client === undefined || this.state !== 'connected') {
      return fail('not_connected', 'Not connected to IRC');
    }
    const tracked = this.channels.get(channel.toLowerCase());
    if (!tracked?.nicks.has(this.ownNick.toLowerCase())) {
      return fail('not_in_channel', `Not in ${channel}`);
    }
    const lines = serializePrivmsg(tracked.name, text);
    if (!lines.ok) {
      return fail(
        lines.error.code === 'line_too_long' ? 'line_too_long' : 'invalid_text',
        lines.error.message,
      );
    }
    for (const line of lines.value) client.raw(line);
    // IRC servers do not echo our own messages back, so report it ourselves.
    this.emit({
      type: 'message',
      message: {
        id: this.newId(),
        channel: tracked.name,
        nick: this.ownNick,
        text,
        timestamp: this.now().toISOString(),
      },
    });
    return ok(undefined);
  }

  joinChannel(channel: string): Result<void, ServiceError> {
    if (!isValidChannel(channel)) return fail('invalid_channel', 'Invalid channel name');
    const client = this.client;
    if (client === undefined || this.state !== 'connected') {
      return fail('not_connected', 'Not connected to IRC');
    }
    const line = serializeJoin(channel);
    if (!line.ok) return fail('invalid_channel', line.error.message);
    client.raw(line.value);
    this.wantedChannels.add(channel);
    return ok(undefined);
  }

  private connectOnce(): void {
    const client = new Client();
    this.client = client;
    const isCurrent = (): boolean => this.client === client;

    client.on('raw', (event) => {
      if (isCurrent() && event.from_server) this.handleLine(event.line);
    });
    client.on('registered', (event) => {
      if (!isCurrent()) return;
      this.ownNick = event.nick;
      this.attempt = 0;
      this.setState('connected');
      for (const channel of this.wantedChannels) {
        const line = serializeJoin(channel);
        if (line.ok) client.raw(line.value);
      }
    });
    client.on('userlist', (event) => {
      if (!isCurrent()) return;
      this.channels.set(event.channel.toLowerCase(), {
        name: event.channel,
        nicks: new Set(event.users.map((user) => user.nick.toLowerCase())),
      });
    });
    client.on('socket error', (error) => {
      if (isCurrent()) this.emit({ type: 'error', code: 'socket_error', message: error.message });
    });
    client.on('close', () => {
      if (!isCurrent()) return;
      this.client = undefined;
      this.channels.clear();
      if (!this.stopped) this.scheduleReconnect();
    });

    client.connect({
      host: this.config.host,
      port: this.config.port,
      nick: this.config.nick,
      auto_reconnect: false,
    });
  }

  private scheduleReconnect(): void {
    const delay = backoffDelay(this.attempt, this.backoff, this.random());
    this.attempt++;
    this.setState('reconnecting');
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.stopped) this.connectOnce();
    }, delay);
  }

  private handleLine(line: string): void {
    const parsed = parseIrcLine(line);
    if (!parsed.ok) return;
    const parsedLine = parsed.value;
    const nick = parsedLine.prefix?.nick;

    if (
      parsedLine.command === 'NICK' &&
      nick?.toLowerCase() === this.ownNick.toLowerCase() &&
      parsedLine.params[0] !== undefined
    ) {
      this.ownNick = parsedLine.params[0];
    }

    const isNickWide = parsedLine.command === 'QUIT' || parsedLine.command === 'NICK';
    const mapped = mapParsedLine(parsedLine, {
      now: this.now().toISOString(),
      messageId: this.newId(),
      sharedChannels: isNickWide && nick !== undefined ? this.channelsOf(nick) : [],
    });
    if (mapped === undefined) return;

    if (mapped.kind === 'message') {
      this.emit({ type: 'message', message: mapped.message });
      return;
    }
    for (const event of mapped.events) {
      this.applyMembership(event);
      this.emit({ type: 'channel_event', event });
    }
  }

  private channelsOf(nick: string): string[] {
    const lower = nick.toLowerCase();
    return [...this.channels.values()].filter((c) => c.nicks.has(lower)).map((c) => c.name);
  }

  private applyMembership(event: ChannelEvent): void {
    const key = event.channel.toLowerCase();
    const nick = event.nick.toLowerCase();
    const isOwn = nick === this.ownNick.toLowerCase();
    switch (event.type) {
      case 'join': {
        const tracked = this.channels.get(key);
        if (tracked && !isOwn) tracked.nicks.add(nick);
        else this.channels.set(key, { name: event.channel, nicks: new Set([nick]) });
        break;
      }
      case 'part':
        if (isOwn) this.channels.delete(key);
        else this.channels.get(key)?.nicks.delete(nick);
        break;
      case 'quit':
        this.channels.get(key)?.nicks.delete(nick);
        break;
      case 'nick': {
        const tracked = this.channels.get(key);
        if (tracked?.nicks.delete(nick)) tracked.nicks.add(event.newNick.toLowerCase());
        break;
      }
      case 'topic':
        break;
    }
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit({ type: 'connection', state });
  }

  private emit(event: ServerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A faulty subscriber must not break the connection.
      }
    }
  }
}
