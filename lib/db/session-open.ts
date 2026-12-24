/**
 * `lib/session/lifetime.ts` as SQL, and what follows from it for codes. A
 * lesson past its day keeps `closes_at` null until someone needs its code:
 * the unique index still counts it as open, so whoever takes a code first
 * releases it here.
 */
import { randomInt } from 'node:crypto';
import { and, eq, gt, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { SESSION_CODE_ALPHABET, SESSION_CODE_LENGTH } from '@/lib/session/code';
import { LESSON_LIFETIME_MS } from '@/lib/session/lifetime';
import { getDb, type Executor } from './client';
import { sessions } from './schema';

const openedAt = sql`coalesce(${sessions.opensAt}, ${sessions.createdAt})`;
const oldestOpen = () => new Date(Date.now() - LESSON_LIFETIME_MS);

/** Only sessions whose code works now. */
export function whereOpen(): SQL | undefined {
  return and(isNull(sessions.closesAt), or(eq(sessions.kind, 'homework'), gt(openedAt, oldestOpen())));
}

/** Closes the session holding this code, if its day is over — as of when that was. */
export async function releaseCode(code: string, db: Executor = getDb()): Promise<void> {
  await db
    .update(sessions)
    .set({ closesAt: sql`${openedAt} + ${LESSON_LIFETIME_MS}::int * interval '1 millisecond'` })
    .where(
      and(eq(sessions.code, code), isNull(sessions.closesAt), ne(sessions.kind, 'homework'), lte(openedAt, oldestOpen()))
    );
}

export function generateSessionCode(): string {
  let code = '';
  for (let i = 0; i < SESSION_CODE_LENGTH; i++) {
    code += SESSION_CODE_ALPHABET[randomInt(SESSION_CODE_ALPHABET.length)];
  }
  return code;
}

export const MAX_MINT_ATTEMPTS = 5;
