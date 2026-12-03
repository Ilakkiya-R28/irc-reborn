export interface BackoffOptions {
  /** Delay ceiling for the first attempt, in milliseconds. */
  baseMs: number;
  /** Upper bound for any delay, in milliseconds. */
  maxMs: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { baseMs: 1000, maxMs: 60_000 };

/**
 * Exponential backoff with "equal jitter": half of the capped delay is fixed and
 * half is random. The result is in [cap / 2, cap], so it never reaches zero.
 *
 * @param attempt zero-based reconnect attempt number
 * @param random a value in [0, 1), for example Math.random()
 */
export function backoffDelay(attempt: number, options: BackoffOptions, random: number): number {
  const exponent = Math.min(Math.max(Math.trunc(attempt), 0), 30);
  const cap = Math.min(options.maxMs, options.baseMs * 2 ** exponent);
  const r = Math.min(Math.max(random, 0), 0.999999);
  return Math.floor(cap / 2 + r * (cap / 2));
}
