/**
 * Magic-link tokens: single-use, short-lived, and stored hashed — a database
 * leak must not hand out a working login link. The raw token goes back to
 * the caller once, which emails it (app/api/auth/request-link/route.ts).
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { teacherLoginTokens } from '@/lib/db/schema';

const TOKEN_TTL_MS = 15 * 60 * 1000;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * A new token, or null once the teacher has been issued `limit` of them within
 * the last `TOKEN_TTL_MS` — every one is an email, and anyone who knows the
 * address can ask for one. Counted in the database, so it holds across server
 * instances, and under a lock, so a burst of requests cannot slip past it.
 */
export async function issueLoginToken(teacherId: string, limit = Infinity): Promise<string | null> {
  const token = randomBytes(32).toString('base64url');
  return getDb().transaction(async (tx) => {
    if (Number.isFinite(limit)) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`login|${teacherId}`}))`);
      const recent = await tx.$count(
        teacherLoginTokens,
        and(eq(teacherLoginTokens.teacherId, teacherId), gt(teacherLoginTokens.expiresAt, new Date()))
      );
      if (recent >= limit) return null;
    }
    await tx.insert(teacherLoginTokens).values({
      teacherId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS)
    });
    return token;
  });
}

/** Consumes the token if it is valid, unused and unexpired; null otherwise. */
export async function consumeLoginToken(token: string): Promise<string | null> {
  // One statement: two clicks on the same link at once cannot both find it unused.
  const [row] = await getDb()
    .update(teacherLoginTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(teacherLoginTokens.tokenHash, hashToken(token)),
        isNull(teacherLoginTokens.usedAt),
        gt(teacherLoginTokens.expiresAt, new Date())
      )
    )
    .returning({ teacherId: teacherLoginTokens.teacherId });
  return row?.teacherId ?? null;
}
