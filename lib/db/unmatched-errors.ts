/**
 * Persists a `PyError` no rule in `lib/errors/` matched — the growth signal
 * for that rule base (docs/AI_CONTEXT.md, "Error Humanization"). Write-only:
 * nothing in the product reads this table back yet, the same way
 * `lib/errors/unmatched.ts` only ever appends in-memory.
 */
import { gt } from 'drizzle-orm';
import type { UnmatchedErrorInput } from '@/lib/errors/unmatched-report';
import { getDb } from './client';
import { unmatchedErrors } from './schema';

/**
 * Far more than a school's worth of new kinds of error in a day; past it the
 * endpoint is being flooded, and the database is worth more than the reports.
 */
const MAX_ROWS_PER_DAY = 1_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function recordUnmatchedError(input: UnmatchedErrorInput): Promise<void> {
  const db = getDb();
  const today = await db.$count(unmatchedErrors, gt(unmatchedErrors.createdAt, new Date(Date.now() - DAY_MS)));
  if (today >= MAX_ROWS_PER_DAY) return;
  await db.insert(unmatchedErrors).values({
    type: input.type,
    message: input.message,
    occurredAt: new Date(input.at)
  });
}
