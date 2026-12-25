/**
 * The student's own attempts as the room counts them: what the server has
 * stored, then what is still on its way there (lib/session/outbox.ts) — an
 * unsent Check has been used all the same, and a reload must not hand it back.
 * One the server is yet to judge (lib/task/judge.ts) has no verdict until it
 * answers: it counts as neither a pass nor a miss, only as a Check used.
 * Pure.
 */
import type { OutboxEntry } from './outbox';
import type { OwnAttempt } from './types';

/** `passed: null` — waiting for the server's verdict. */
export type RoomAttempt = Omit<OwnAttempt, 'passed'> & { passed: boolean | null };

/**
 * Never before the attempts already counted: the rules order attempts by time
 * (lib/homework/rules.ts), the server's come with its own clock, and a school
 * computer's clock can be hours behind.
 */
function appendAfter(attempts: readonly RoomAttempt[], attempt: RoomAttempt): RoomAttempt[] {
  const latest = attempts.reduce((max, { createdAt }) => (createdAt > max ? createdAt : max), '');
  return [...attempts, attempt.createdAt < latest ? { ...attempt, createdAt: latest } : attempt];
}

export function withUnsent(stored: readonly RoomAttempt[], unsent: readonly OutboxEntry[]): RoomAttempt[] {
  return unsent.reduce<RoomAttempt[]>(
    (attempts, { attempt, createdAt }) =>
      attempts.some((existing) => existing.id === attempt.id)
        ? attempts
        : appendAfter(attempts, {
            id: attempt.id,
            taskId: attempt.taskId,
            passed: attempt.passed ?? null,
            score: attempt.score ?? null,
            hintsUsed: attempt.hintsUsed,
            createdAt
          }),
    [...stored]
  );
}

/** The server has answered for one waiting attempt: `passed` as it was recorded, or null when it was not. */
export function withVerdict(attempts: readonly RoomAttempt[], id: string, passed: boolean | null): RoomAttempt[] {
  return attempts.flatMap((attempt) => {
    if (attempt.id !== id || attempt.passed !== null) return [attempt];
    return passed === null ? [] : [{ ...attempt, passed }];
  });
}

/** What the rules read (lib/homework/rules.ts): the attempts with a verdict. */
export function judgedAttempts(attempts: readonly RoomAttempt[]): OwnAttempt[] {
  return attempts.flatMap((attempt) => (attempt.passed === null ? [] : [{ ...attempt, passed: attempt.passed }]));
}

/** The tasks with an answer still waiting for a verdict. */
export function waitingTaskIds(attempts: readonly RoomAttempt[]): ReadonlySet<string> {
  return new Set(attempts.filter((attempt) => attempt.passed === null).map((attempt) => attempt.taskId));
}
