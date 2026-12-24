/**
 * How long a session's code works. A lesson and a class check close
 * themselves a day after they were opened: nobody closes one by hand, and a
 * code left working shows the class's names to whoever finds it. Homework
 * runs for days and is closed by the teacher (docs/HOMEWORK.md).
 *
 * Nothing runs at that moment — there is no scheduler. "Open" is worked out
 * whenever it is asked, here and in lib/db/session-open.ts, which must agree.
 */
import type { SessionKind } from './types';

export const LESSON_LIFETIME_MS = 24 * 60 * 60 * 1000;

export interface SessionLifetime {
  kind: SessionKind;
  createdAt: Date;
  /** When the teacher last opened it again; null if never. */
  opensAt: Date | null;
  /** When it was closed; null if nobody closed it. */
  closesAt: Date | null;
}

/** When it closes by itself; null for homework. */
export function autoClosesAt({ kind, createdAt, opensAt }: Omit<SessionLifetime, 'closesAt'>): Date | null {
  return kind === 'homework' ? null : new Date((opensAt ?? createdAt).getTime() + LESSON_LIFETIME_MS);
}

export function isSessionOpen(session: SessionLifetime, now: number): boolean {
  if (session.closesAt !== null) return false;
  const ends = autoClosesAt(session);
  return ends === null || now < ends.getTime();
}
