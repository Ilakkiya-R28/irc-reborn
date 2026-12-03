import { err, ok, type Result } from '../result.js';
import { isValidChannel, isValidNick } from '../irc/validate.js';

type Parsed<T> = Result<T, string>;

const USER_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/;
export const DEFAULT_USER = 'default';
export const MAX_QUERY_LENGTH = 200;

/** A required channel name such as `#general`. Returned lower-cased. */
export function parseChannel(value: unknown, name = 'channel'): Parsed<string> {
  if (typeof value !== 'string' || !isValidChannel(value)) {
    return err(`${name} must be a valid channel name such as #general`);
  }
  return ok(value.toLowerCase());
}

/** An optional ISO 8601 timestamp, returned normalized. Missing means undefined. */
export function parseSince(value: unknown, name = 'since'): Parsed<string | undefined> {
  if (value === undefined) return ok(undefined);
  if (typeof value !== 'string' || !ISO_PATTERN.test(value)) {
    return err(`${name} must be an ISO 8601 timestamp such as 2026-01-31T12:00:00Z`);
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return err(`${name} is not a valid date`);
  return ok(new Date(ms).toISOString());
}

/** An optional positive integer no larger than `max`. */
export function parseLimit(value: unknown, max: number): Parsed<number | undefined> {
  if (value === undefined) return ok(undefined);
  if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) {
    return err('limit must be a positive integer');
  }
  const limit = Number(value);
  if (limit < 1 || limit > max) return err(`limit must be between 1 and ${String(max)}`);
  return ok(limit);
}

/** An optional user name, defaulting to a single local user. */
export function parseUser(value: unknown): Parsed<string> {
  if (value === undefined) return ok(DEFAULT_USER);
  if (typeof value !== 'string' || !USER_PATTERN.test(value)) {
    return err('user must be 1 to 64 letters, digits, dots, dashes or underscores');
  }
  return ok(value);
}

/** A required, non-blank search query. */
export function parseSearchQuery(value: unknown): Parsed<string> {
  if (typeof value !== 'string' || value.trim() === '') return err('q is required');
  if (value.length > MAX_QUERY_LENGTH) {
    return err(`q must be at most ${String(MAX_QUERY_LENGTH)} characters`);
  }
  return ok(value);
}

/** A thread id taken from the URL. */
export function parseThreadId(value: unknown): Parsed<string> {
  if (typeof value !== 'string' || value === '' || value.length > 200) {
    return err('thread id is invalid');
  }
  return ok(value);
}

/** An optional JSON object body. A missing body is treated as an empty object. */
export function parseBody(value: unknown): Parsed<Record<string, unknown>> {
  if (value === undefined || value === null) return ok({});
  if (typeof value !== 'object' || Array.isArray(value)) return err('body must be a JSON object');
  return ok(value as Record<string, unknown>);
}

/** A required reader nick. */
export function parseNick(value: unknown): Parsed<string> {
  if (typeof value !== 'string' || !isValidNick(value))
    return err('nick must be a valid IRC nickname');
  return ok(value);
}
