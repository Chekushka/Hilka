/**
 * Limiters for the public auth entry points: the superuser's password form (a
 * guessable secret, so few tries), the teacher sign-up form (writes a row per
 * new address, so a cap on flooding) and the login-link form (sends an email;
 * lib/auth/login-tokens.ts also counts per teacher, in the database).
 * Same in-memory, per-instance limiter as progress codes, with the same
 * caveat (docs/AI_CONTEXT.md, Gotchas).
 */
import { createFixedWindowLimiter } from '@/lib/http/rate-limit';

/** Counts failed superuser logins only (app/api/admin/login/route.ts). */
export const superuserLoginLimiter = createFixedWindowLimiter(5, 15 * 60 * 1000);
/** A staff room behind one school address, asking for links at the same time. */
export const loginLinkLimiter = createFixedWindowLimiter(30, 15 * 60 * 1000);
export const signupLimiter = createFixedWindowLimiter(10, 60 * 60 * 1000);
