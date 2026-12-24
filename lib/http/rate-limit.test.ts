import { describe, expect, it } from 'vitest';
import { createFixedWindowLimiter } from './rate-limit';

describe('createFixedWindowLimiter', () => {
  it('allows attempts under the limit', () => {
    const limiter = createFixedWindowLimiter(3, 1000);
    expect(limiter.attempt('a', 0)).toBe(true);
    expect(limiter.attempt('a', 10)).toBe(true);
    expect(limiter.attempt('a', 20)).toBe(true);
  });

  it('blocks once the limit is spent within the window', () => {
    const limiter = createFixedWindowLimiter(2, 1000);
    expect(limiter.attempt('a', 0)).toBe(true);
    expect(limiter.attempt('a', 10)).toBe(true);
    expect(limiter.attempt('a', 20)).toBe(false);
  });

  it('resets once the window elapses', () => {
    const limiter = createFixedWindowLimiter(1, 1000);
    expect(limiter.attempt('a', 0)).toBe(true);
    expect(limiter.attempt('a', 500)).toBe(false);
    expect(limiter.attempt('a', 1000)).toBe(true);
  });

  it('tracks each key independently — one guesser cannot exhaust another caller', () => {
    const limiter = createFixedWindowLimiter(1, 1000);
    expect(limiter.attempt('a', 0)).toBe(true);
    expect(limiter.attempt('b', 0)).toBe(true);
    expect(limiter.attempt('a', 0)).toBe(false);
    expect(limiter.attempt('b', 0)).toBe(false);
  });
});

describe('memory', () => {
  it('forgets callers whose window has passed', () => {
    const limiter = createFixedWindowLimiter(1, 1000);
    for (let i = 0; i < 50; i++) limiter.attempt(`early-${i}`, 100);
    limiter.attempt('late', 1050);
    expect(limiter.size).toBe(51);
    limiter.attempt('next', 1100);
    // Swept at most once a window, and never a caller still inside theirs.
    limiter.attempt('last', 2050);
    expect(limiter.size).toBe(2);
    expect(limiter.attempt('next', 2051)).toBe(false);
  });
});

describe('isBlocked', () => {
  it('reports a spent window without recording an attempt, and clears when the window passes', () => {
    const limiter = createFixedWindowLimiter(2, 1000);
    expect(limiter.isBlocked('a', 0)).toBe(false);
    limiter.attempt('a', 0);
    expect(limiter.isBlocked('a', 10)).toBe(false);
    limiter.attempt('a', 20);
    expect(limiter.isBlocked('a', 30)).toBe(true);
    expect(limiter.isBlocked('a', 1000)).toBe(false);
  });
});
