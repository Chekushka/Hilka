/**
 * A lesson's time limit, kept by the server. Each student's clock starts when
 * the server first hands them a task (`sessions.student_starts`), so a new
 * tab, another browser or cleared storage does not start it again; the room
 * only shows what is left. Pure.
 */

/** A Check made in the last second still arrives in time: the room counts from when the server's answer reached it. */
export const GRACE_S = 30;
/**
 * How long after the end an answer handed in on time, but kept back by a lost
 * connection (lib/session/outbox.ts), is still taken. Only the browser knows
 * when the Check was made, so such an answer is marked for the teacher.
 */
export const LATE_ARRIVAL_MAX_S = 15 * 60;

/** Whole seconds left, never below zero. Null: no limit, or this student has not started. */
export function timeLeftS(limitS: number | null, startedAt: Date | null, nowMs: number): number | null {
  if (limitS === null || startedAt === null) return null;
  return Math.max(0, Math.ceil(limitS - (nowMs - startedAt.getTime()) / 1000));
}

export type Arrival =
  | { status: 'in_time' }
  /** Handed in on time by the browser's word, arrived this many seconds after the end. */
  | { status: 'arrived_late'; afterS: number }
  | { status: 'too_late' };

/** `waitedMs`: how long the browser says the answer waited to be sent. */
export function arrivalOf(limitS: number | null, startedAt: Date | null, nowMs: number, waitedMs: number): Arrival {
  if (limitS === null || startedAt === null) return { status: 'in_time' };
  const afterS = (nowMs - startedAt.getTime()) / 1000 - limitS;
  if (afterS <= GRACE_S) return { status: 'in_time' };
  if (afterS > LATE_ARRIVAL_MAX_S || waitedMs / 1000 < afterS - GRACE_S) return { status: 'too_late' };
  return { status: 'arrived_late', afterS: Math.round(afterS) };
}
