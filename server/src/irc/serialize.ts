import { err, ok, type Result } from '../result.js';
import { hasLineBreakChars, isValidChannel, isValidNick } from './validate.js';

/** Maximum line length in bytes, excluding the trailing CRLF (512 minus 2). */
export const MAX_LINE_BYTES = 510;
/** Maximum bytes for the tags section, including `@` and the following space. */
export const MAX_TAG_BYTES = 8191;
/**
 * Bytes left free when splitting PRIVMSG text. A server relays our line with a
 * `:nick!user@host ` prefix, which counts toward the 512 byte limit receivers see.
 */
export const RELAY_PREFIX_RESERVE_BYTES = 110;

const MAX_PARAMS = 15;
const COMMAND_PATTERN = /^(?:[A-Za-z]+|\d{3})$/;
const TAG_KEY_PATTERN = /^\+?(?:[A-Za-z0-9.-]+\/)?[A-Za-z0-9-]+$/;

export type SerializeErrorCode =
  | 'invalid_command'
  | 'invalid_prefix'
  | 'invalid_tag'
  | 'invalid_param'
  | 'too_many_params'
  | 'line_too_long';

export interface SerializeError {
  code: SerializeErrorCode;
  message: string;
}

export interface IrcLineInput {
  tags?: ReadonlyMap<string, string> | undefined;
  /** Prefix without the leading colon. */
  prefix?: string | undefined;
  command: string;
  params?: readonly string[] | undefined;
}

const fail = (code: SerializeErrorCode, message: string): { ok: false; error: SerializeError } =>
  err({ code, message });

const byteLength = (value: string): number => Buffer.byteLength(value, 'utf8');

function escapeTagValue(value: string): string {
  let out = '';
  for (const ch of value) {
    if (ch === ';') out += '\\:';
    else if (ch === ' ') out += '\\s';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\n') out += '\\n';
    else out += ch;
  }
  return out;
}

/** A parameter can be sent without a leading colon only if it is a "middle" parameter. */
const isMiddleParam = (value: string): boolean =>
  value.length > 0 && !value.startsWith(':') && !value.includes(' ');

/** Serialize any outgoing line, without CRLF. The body is limited to 510 bytes. */
export function serializeIrcLine(input: IrcLineInput): Result<string, SerializeError> {
  if (!COMMAND_PATTERN.test(input.command)) return fail('invalid_command', 'Invalid command');
  const params = input.params ?? [];
  if (params.length > MAX_PARAMS) return fail('too_many_params', 'Too many parameters');

  let tagSection = '';
  if (input.tags !== undefined && input.tags.size > 0) {
    const parts: string[] = [];
    for (const [key, value] of input.tags) {
      if (!TAG_KEY_PATTERN.test(key)) return fail('invalid_tag', `Invalid tag key: ${key}`);
      if (value.includes('\0')) return fail('invalid_tag', 'Tag value contains NUL');
      parts.push(value === '' ? key : `${key}=${escapeTagValue(value)}`);
    }
    tagSection = `@${parts.join(';')} `;
    if (byteLength(tagSection) > MAX_TAG_BYTES) return fail('line_too_long', 'Tags are too long');
  }

  let body = '';
  if (input.prefix !== undefined) {
    if (input.prefix.length === 0 || /[\s\0]/.test(input.prefix)) {
      return fail('invalid_prefix', 'Invalid prefix');
    }
    body += `:${input.prefix} `;
  }
  body += input.command.toUpperCase();

  for (const [index, param] of params.entries()) {
    if (hasLineBreakChars(param)) return fail('invalid_param', 'Parameter contains NUL, CR or LF');
    const isLast = index === params.length - 1;
    if (isLast) {
      body += isMiddleParam(param) ? ` ${param}` : ` :${param}`;
    } else if (isMiddleParam(param)) {
      body += ` ${param}`;
    } else {
      return fail(
        'invalid_param',
        'Only the last parameter may be empty, contain spaces or start with a colon',
      );
    }
  }

  if (byteLength(body) > MAX_LINE_BYTES) return fail('line_too_long', 'Line exceeds 512 bytes');
  return ok(tagSection + body);
}

/**
 * Split text into chunks of at most `maxBytes` UTF-8 bytes each, never cutting
 * through a code point. Joining the chunks gives back the original text.
 */
export function splitByBytes(text: string, maxBytes: number): string[] {
  if (maxBytes < 4) return [];
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  for (const ch of text) {
    const size = byteLength(ch);
    if (currentBytes + size > maxBytes) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
    current += ch;
    currentBytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export interface PrivmsgOptions {
  /** Bytes to keep free for the relay prefix. Defaults to RELAY_PREFIX_RESERVE_BYTES. */
  reserveBytes?: number;
}

/**
 * Build PRIVMSG lines for `target`. Text longer than one line is split into
 * several lines. Rejects line breaks in the text so a caller cannot inject commands.
 */
export function serializePrivmsg(
  target: string,
  text: string,
  options: PrivmsgOptions = {},
): Result<string[], SerializeError> {
  if (!isValidChannel(target) && !isValidNick(target)) {
    return fail('invalid_param', 'Invalid target');
  }
  if (text.length === 0) return fail('invalid_param', 'Message text is empty');
  if (hasLineBreakChars(text)) return fail('invalid_param', 'Message text contains NUL, CR or LF');

  const overhead = byteLength(`PRIVMSG ${target} :`);
  const budget = MAX_LINE_BYTES - overhead - (options.reserveBytes ?? RELAY_PREFIX_RESERVE_BYTES);
  const chunks = splitByBytes(text, budget);
  if (chunks.length === 0) return fail('line_too_long', 'Target leaves no room for text');

  const lines: string[] = [];
  for (const chunk of chunks) {
    const line = serializeIrcLine({ command: 'PRIVMSG', params: [target, chunk] });
    if (!line.ok) return line;
    lines.push(line.value);
  }
  return ok(lines);
}

export function serializeJoin(channel: string, key?: string): Result<string, SerializeError> {
  if (!isValidChannel(channel)) return fail('invalid_param', 'Invalid channel');
  const params = key === undefined ? [channel] : [channel, key];
  return serializeIrcLine({ command: 'JOIN', params });
}

export function serializePart(channel: string, reason?: string): Result<string, SerializeError> {
  if (!isValidChannel(channel)) return fail('invalid_param', 'Invalid channel');
  const params = reason === undefined ? [channel] : [channel, reason];
  return serializeIrcLine({ command: 'PART', params });
}

export function serializeNick(nick: string): Result<string, SerializeError> {
  if (!isValidNick(nick)) return fail('invalid_param', 'Invalid nick');
  return serializeIrcLine({ command: 'NICK', params: [nick] });
}
