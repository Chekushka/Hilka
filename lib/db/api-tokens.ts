/**
 * Personal access tokens (lib/auth/api-token.ts): the teacher's list, minting,
 * revoking, and resolving a presented token to its teacher. Owner-scoped like
 * every teacher query: another teacher's token reads as not found.
 */
import { and, count, desc, eq, isNull, lt, or } from 'drizzle-orm';
import { hashApiToken, MAX_ACTIVE_TOKENS, mintApiToken, type ApiTokenSummary } from '@/lib/auth/api-token';
import { getDb } from './client';
import { teacherApiTokens } from './schema';
import { getTeacherById, type Teacher } from './teachers';

/** Writing `last_used_at` on every call would turn each read into a write; once a minute says enough. */
const LAST_USED_RESOLUTION_MS = 60 * 1000;

export async function listApiTokens(teacherId: string): Promise<ApiTokenSummary[]> {
  const rows = await getDb()
    .select({
      id: teacherApiTokens.id,
      name: teacherApiTokens.name,
      prefix: teacherApiTokens.prefix,
      createdAt: teacherApiTokens.createdAt,
      lastUsedAt: teacherApiTokens.lastUsedAt,
      revokedAt: teacherApiTokens.revokedAt
    })
    .from(teacherApiTokens)
    .where(eq(teacherApiTokens.teacherId, teacherId))
    .orderBy(desc(teacherApiTokens.createdAt));
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null
  }));
}

/** The raw token, returned once and never stored; null when the teacher already has the maximum of active tokens. */
export async function createApiToken(
  teacherId: string,
  name: string
): Promise<{ id: string; token: string; prefix: string } | null> {
  const db = getDb();
  const [{ active }] = await db
    .select({ active: count() })
    .from(teacherApiTokens)
    .where(and(eq(teacherApiTokens.teacherId, teacherId), isNull(teacherApiTokens.revokedAt)));
  if (active >= MAX_ACTIVE_TOKENS) return null;
  const { token, hash, prefix } = mintApiToken();
  const [row] = await db
    .insert(teacherApiTokens)
    .values({ teacherId, name, tokenHash: hash, prefix })
    .returning({ id: teacherApiTokens.id });
  return { id: row.id, token, prefix };
}

/** False when there is no such active token of this teacher's. */
export async function revokeApiToken(tokenId: string, teacherId: string): Promise<boolean> {
  const rows = await getDb()
    .update(teacherApiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(teacherApiTokens.id, tokenId), eq(teacherApiTokens.teacherId, teacherId), isNull(teacherApiTokens.revokedAt))
    )
    .returning({ id: teacherApiTokens.id });
  return rows.length > 0;
}

/**
 * The teacher a presented token acts for: an unrevoked token whose teacher is
 * still `active` — disabling a teacher stops their tokens on the next call,
 * exactly as it stops their cookie (lib/auth/current-teacher.ts).
 */
export async function getTeacherByApiToken(token: string): Promise<Teacher | null> {
  const db = getDb();
  const [row] = await db
    .select({ id: teacherApiTokens.id, teacherId: teacherApiTokens.teacherId })
    .from(teacherApiTokens)
    .where(and(eq(teacherApiTokens.tokenHash, hashApiToken(token)), isNull(teacherApiTokens.revokedAt)))
    .limit(1);
  if (!row) return null;
  const teacher = await getTeacherById(row.teacherId);
  if (teacher?.status !== 'active') return null;
  const now = new Date();
  await db
    .update(teacherApiTokens)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(teacherApiTokens.id, row.id),
        or(
          isNull(teacherApiTokens.lastUsedAt),
          lt(teacherApiTokens.lastUsedAt, new Date(now.getTime() - LAST_USED_RESOLUTION_MS))
        )
      )
    );
  return teacher;
}
