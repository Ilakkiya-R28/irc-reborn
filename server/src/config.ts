import { err, ok, type Result } from './result.js';
import { isValidChannel, isValidNick } from './irc/validate.js';

export interface IrcConfig {
  host: string;
  port: number;
  nick: string;
  channels: string[];
}

export interface GatewayConfig {
  host: string;
  port: number;
  allowedOrigins: string[];
}

type Env = Readonly<Record<string, string | undefined>>;

function parsePort(
  name: string,
  value: string | undefined,
  fallback: number,
  errors: string[],
): number {
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`${name} must be an integer between 1 and 65535`);
    return fallback;
  }
  return port;
}

const nonEmpty = (value: string | undefined, fallback: string): string => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? fallback : trimmed;
};

const splitList = (value: string): string[] =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

/**
 * Read IRC settings from an environment object. Defaults target the local dev server.
 * The default host is 127.0.0.1 because `localhost` can resolve to IPv6, which the dev server does not use.
 */
export function loadIrcConfig(env: Env): Result<IrcConfig, string[]> {
  const errors: string[] = [];
  const host = nonEmpty(env.IRC_HOST, '127.0.0.1');
  const port = parsePort('IRC_PORT', env.IRC_PORT, 6667, errors);
  const nick = nonEmpty(env.IRC_NICK, 'reborn');
  if (!isValidNick(nick)) errors.push('IRC_NICK is not a valid IRC nickname');

  const channels = [...new Set(splitList(env.IRC_CHANNELS ?? '#general'))];
  for (const channel of channels) {
    if (!isValidChannel(channel)) errors.push(`IRC_CHANNELS has an invalid channel: ${channel}`);
  }
  return errors.length > 0 ? err(errors) : ok({ host, port, nick, channels });
}

/** Read settings for the WebSocket gateway. Binds to loopback by default. */
export function loadGatewayConfig(env: Env): Result<GatewayConfig, string[]> {
  const errors: string[] = [];
  const host = nonEmpty(env.SERVER_HOST, '127.0.0.1');
  const port = parsePort('SERVER_PORT', env.SERVER_PORT, 3000, errors);
  const allowedOrigins = splitList(
    env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173',
  );
  return errors.length > 0 ? err(errors) : ok({ host, port, allowedOrigins });
}

export interface StoreConfig {
  dbPath: string;
}

/** Read the SQLite path from DB_PATH. Use :memory: for a throwaway database. */
export function loadStoreConfig(env: Env): Result<StoreConfig, string[]> {
  return ok({ dbPath: nonEmpty(env.DB_PATH, './data/irc-reborn.db') });
}
