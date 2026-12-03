import { err, ok, type Result } from '../result.js';

/** Maximum accepted size of one line: 8191 bytes of tags plus 512 bytes of message. */
export const MAX_PARSE_BYTES = 8191 + 512;
const MAX_PARAMS = 15;
const TAG_KEY_PATTERN = /^\+?(?:[A-Za-z0-9.-]+\/)?[A-Za-z0-9-]+$/;
const COMMAND_PATTERN = /^(?:[A-Za-z]+|\d{3})$/;

export interface IrcPrefix {
  /** The prefix exactly as received, without the leading colon. */
  raw: string;
  /** Set when the prefix is a nick or `nick!user@host`. Undefined for server names. */
  nick: string | undefined;
  user: string | undefined;
  host: string | undefined;
}

export interface ParsedIrcLine {
  tags: ReadonlyMap<string, string>;
  prefix: IrcPrefix | undefined;
  /** Upper-cased command or three-digit numeric. */
  command: string;
  params: readonly string[];
}

export type ParseErrorCode =
  | 'invalid_input'
  | 'empty'
  | 'too_long'
  | 'invalid_character'
  | 'invalid_tags'
  | 'invalid_prefix'
  | 'missing_command'
  | 'invalid_command'
  | 'too_many_params';

export interface ParseError {
  code: ParseErrorCode;
  message: string;
}

export type ParseResult = Result<ParsedIrcLine, ParseError>;

const fail = (code: ParseErrorCode, message: string): ParseResult => err({ code, message });

function unescapeTagValue(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value.charAt(i);
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    if (i >= value.length) break; // A lone trailing backslash is dropped.
    const next = value.charAt(i);
    if (next === ':') out += ';';
    else if (next === 's') out += ' ';
    else if (next === 'r') out += '\r';
    else if (next === 'n') out += '\n';
    else out += next; // Covers `\\` and unknown escapes.
  }
  return out;
}

function parseTags(raw: string): ReadonlyMap<string, string> | undefined {
  const tags = new Map<string, string>();
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    const key = eq === -1 ? part : part.slice(0, eq);
    if (!TAG_KEY_PATTERN.test(key)) return undefined;
    tags.set(key, eq === -1 ? '' : unescapeTagValue(part.slice(eq + 1)));
  }
  return tags;
}

function parsePrefix(raw: string): IrcPrefix {
  const bang = raw.indexOf('!');
  const at = raw.indexOf('@');
  if (bang === -1 && at === -1) {
    // A bare name containing a dot is a server name, otherwise a nick.
    const isServer = raw.includes('.');
    return {
      raw,
      nick: isServer ? undefined : raw,
      user: undefined,
      host: isServer ? raw : undefined,
    };
  }
  const nickEnd = bang !== -1 ? bang : at;
  const user =
    bang !== -1 ? raw.slice(bang + 1, at === -1 || at < bang ? undefined : at) : undefined;
  const host = at !== -1 && at > nickEnd ? raw.slice(at + 1) : undefined;
  return { raw, nick: raw.slice(0, nickEnd), user, host };
}

/**
 * Parse one raw IRC line (with or without a trailing CRLF).
 * Pure and total: it never throws, and malformed input yields an error result.
 */
export function parseIrcLine(line: string): ParseResult {
  if (typeof line !== 'string') return fail('invalid_input', 'Line must be a string');

  let rest = line;
  while (rest.endsWith('\n') || rest.endsWith('\r')) rest = rest.slice(0, -1);
  if (rest.length === 0) return fail('empty', 'Empty line');
  if (rest.length > MAX_PARSE_BYTES || Buffer.byteLength(rest, 'utf8') > MAX_PARSE_BYTES) {
    return fail('too_long', 'Line is too long');
  }
  if (rest.includes('\0') || rest.includes('\r') || rest.includes('\n')) {
    return fail('invalid_character', 'Line contains NUL, CR or LF');
  }

  let tags: ReadonlyMap<string, string> = new Map();
  if (rest.startsWith('@')) {
    const space = rest.indexOf(' ');
    if (space === -1) return fail('invalid_tags', 'Tags without a command');
    const parsedTags = parseTags(rest.slice(1, space));
    if (!parsedTags) return fail('invalid_tags', 'Malformed tags');
    tags = parsedTags;
    rest = rest.slice(space + 1).trimStart();
  }

  let prefix: IrcPrefix | undefined;
  if (rest.startsWith(':')) {
    const space = rest.indexOf(' ');
    if (space === -1) return fail('missing_command', 'Prefix without a command');
    if (space === 1) return fail('invalid_prefix', 'Empty prefix');
    prefix = parsePrefix(rest.slice(1, space));
    rest = rest.slice(space + 1).trimStart();
  }

  let trailing: string | undefined;
  const trailingAt = rest.indexOf(' :');
  if (trailingAt !== -1) {
    trailing = rest.slice(trailingAt + 2);
    rest = rest.slice(0, trailingAt);
  }

  const words = rest.split(' ').filter((word) => word.length > 0);
  const rawCommand = words.shift();
  if (rawCommand === undefined) return fail('missing_command', 'Missing command');
  if (!COMMAND_PATTERN.test(rawCommand)) return fail('invalid_command', 'Invalid command');

  const params = trailing === undefined ? words : [...words, trailing];
  if (params.length > MAX_PARAMS) return fail('too_many_params', 'Too many parameters');

  return ok({ tags, prefix, command: rawCommand.toUpperCase(), params });
}
