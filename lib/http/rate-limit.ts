/**
 * A fixed-window rate limiter, keyed by caller.
 *
 * What stands in front of the routes anyone can call: progress codes
 * (lib/practice/progress-rate-limiter.ts), logins and sign-ups
 * (lib/auth/auth-rate-limit.ts), attempts (lib/session/attempt-rate-limit.ts)
 * and unmatched errors.
 *
 * In-memory and per-instance, not shared across Vercel function instances —
 * a real limit at this deployment's scale (~25 concurrent users), but not a
 * hard guarantee under multiple warm instances. Where the cost of going over
 * is real — login emails, rows written anonymously — the database counts as well.
 */
export interface RateLimiter {
  /** Records one attempt for `key`; returns false once the window's limit is spent. */
  attempt(key: string, now?: number): boolean;
  /** Whether `key` has spent the window's limit, without recording anything — for counting only failures. */
  isBlocked(key: string, now?: number): boolean;
  /** How many callers are remembered now. */
  readonly size: number;
}

export function createFixedWindowLimiter(maxAttempts: number, windowMs: number): RateLimiter {
  const windows = new Map<string, { count: number; windowStart: number }>();
  let sweptAt = 0;

  /** Once a window: forgets callers whose window has passed, or the map would grow with every one ever seen. */
  function sweep(now: number): void {
    if (now - sweptAt < windowMs) return;
    sweptAt = now;
    windows.forEach((entry, key) => {
      if (now - entry.windowStart >= windowMs) windows.delete(key);
    });
  }

  return {
    get size() {
      return windows.size;
    },
    attempt(key: string, now: number = Date.now()): boolean {
      sweep(now);
      const entry = windows.get(key);
      if (!entry || now - entry.windowStart >= windowMs) {
        windows.set(key, { count: 1, windowStart: now });
        return true;
      }
      if (entry.count >= maxAttempts) return false;
      entry.count += 1;
      return true;
    },
    isBlocked(key: string, now: number = Date.now()): boolean {
      const entry = windows.get(key);
      return entry !== undefined && now - entry.windowStart < windowMs && entry.count >= maxAttempts;
    }
  };
}
