import { err, ok, type Result } from './result.js';
import { isValidChannel, isValidNick } from './irc/validate.js';
import { DEFAULT_MODELS } from './llm/providers.js';
import type { LlmProvider } from './llm/types.js';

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

export interface LlmConfig {
  provider: LlmProvider;
  /** Undefined when LLM_API_KEY is not set; the digest then uses the offline fallback. */
  apiKey: string | undefined;
  model: string;
  timeoutMs: number;
}

/** Read LLM settings: LLM_PROVIDER, LLM_API_KEY, LLM_MODEL and LLM_TIMEOUT_MS. */
export function loadLlmConfig(env: Env): Result<LlmConfig, string[]> {
  const errors: string[] = [];
  const providerName = nonEmpty(env.LLM_PROVIDER, 'anthropic').toLowerCase();
  let provider: LlmProvider = 'anthropic';
  if (providerName === 'anthropic' || providerName === 'openai') provider = providerName;
  else errors.push('LLM_PROVIDER must be "anthropic" or "openai"');

  const key = env.LLM_API_KEY?.trim();
  const apiKey = key === undefined || key === '' ? undefined : key;
  const model = nonEmpty(env.LLM_MODEL, DEFAULT_MODELS[provider]);

  let timeoutMs = 20_000;
  const rawTimeout = env.LLM_TIMEOUT_MS?.trim();
  if (rawTimeout !== undefined && rawTimeout !== '') {
    const value = Number(rawTimeout);
    if (!Number.isInteger(value) || value < 1000 || value > 120_000) {
      errors.push('LLM_TIMEOUT_MS must be an integer between 1000 and 120000');
    } else {
      timeoutMs = value;
    }
  }
  return errors.length > 0 ? err(errors) : ok({ provider, apiKey, model, timeoutMs });
}

export interface ShareConfig {
  slackWebhookUrl: string | undefined;
  discordWebhookUrl: string | undefined;
  timeoutMs: number;
}

const SLACK_HOSTS = new Set(['hooks.slack.com', 'hooks.slack-gov.com']);
const DISCORD_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'canary.discord.com',
  'ptb.discord.com',
]);

/**
 * Check a webhook URL against the platform's host and path. Error messages never
 * include the URL, because it contains a secret.
 */
function parseWebhookUrl(
  name: string,
  value: string | undefined,
  hosts: ReadonlySet<string>,
  pathPrefix: string,
  example: string,
  errors: string[],
): string | undefined {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === '') return undefined;
  try {
    const url = new URL(trimmed);
    if (
      url.protocol === 'https:' &&
      hosts.has(url.hostname) &&
      url.pathname.startsWith(pathPrefix) &&
      url.username === '' &&
      url.password === ''
    ) {
      return url.href;
    }
  } catch {
    // Reported below.
  }
  errors.push(`${name} must look like ${example}`);
  return undefined;
}

/** Read SLACK_WEBHOOK_URL and DISCORD_WEBHOOK_URL. Both are optional. */
export function loadShareConfig(env: Env): Result<ShareConfig, string[]> {
  const errors: string[] = [];
  const slackWebhookUrl = parseWebhookUrl(
    'SLACK_WEBHOOK_URL',
    env.SLACK_WEBHOOK_URL,
    SLACK_HOSTS,
    '/services/',
    'https://hooks.slack.com/services/T000/B000/XXXX',
    errors,
  );
  const discordWebhookUrl = parseWebhookUrl(
    'DISCORD_WEBHOOK_URL',
    env.DISCORD_WEBHOOK_URL,
    DISCORD_HOSTS,
    '/api/webhooks/',
    'https://discord.com/api/webhooks/<id>/<token>',
    errors,
  );
  return errors.length > 0
    ? err(errors)
    : ok({ slackWebhookUrl, discordWebhookUrl, timeoutMs: 10_000 });
}
