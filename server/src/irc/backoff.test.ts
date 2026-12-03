import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { backoffDelay } from './backoff.js';

const options = { baseMs: 1000, maxMs: 30_000 };

describe('backoffDelay', () => {
  it('doubles the ceiling each attempt up to the maximum', () => {
    expect(backoffDelay(0, options, 0.999)).toBeLessThanOrEqual(1000);
    expect(backoffDelay(1, options, 0.999)).toBeLessThanOrEqual(2000);
    expect(backoffDelay(2, options, 0.999)).toBeLessThanOrEqual(4000);
    expect(backoffDelay(50, options, 0.999)).toBeLessThanOrEqual(30_000);
  });

  it('applies jitter between half and the full ceiling', () => {
    expect(backoffDelay(3, options, 0)).toBe(4000);
    expect(backoffDelay(3, options, 0.5)).toBe(6000);
  });

  it('stays within [cap/2, cap] for any attempt and random value', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -5, max: 1000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (attempt, random) => {
          const cap = Math.min(
            options.maxMs,
            options.baseMs * 2 ** Math.min(Math.max(attempt, 0), 30),
          );
          const delay = backoffDelay(attempt, options, random);
          expect(delay).toBeGreaterThanOrEqual(Math.floor(cap / 2));
          expect(delay).toBeLessThanOrEqual(cap);
        },
      ),
    );
  });

  it('never decreases its ceiling as attempts grow (with fixed jitter)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 40 }),
        fc.double({ min: 0, max: 0.99, noNaN: true }),
        (attempt, random) => {
          expect(backoffDelay(attempt + 1, options, random)).toBeGreaterThanOrEqual(
            backoffDelay(attempt, options, random),
          );
        },
      ),
    );
  });
});
