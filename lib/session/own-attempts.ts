/**
 * The student's own attempts as the room counts them: what the server has
 * stored, then what is still on its way there (lib/session/outbox.ts) — an
 * unsent Check has been used all the same, and a reload must not hand it back.
 * Pure.
 */
import type { OutboxEntry } from './outbox';
import type { OwnAttempt } from './types';

/**
 * Never before the attempts already counted: the rules order attempts by time
 * (lib/homework/rules.ts), the server's come with its own clock, and a school
 * computer's clock can be hours behind.
 */
function appendAfter(attempts: readonly OwnAttempt[], attempt: OwnAttempt): OwnAttempt[] {
  const latest = attempts.reduce((max, { createdAt }) => (createdAt > max ? createdAt : max), '');
  return [...attempts, attempt.createdAt < latest ? { ...attempt, createdAt: latest } : attempt];
}

export function withUnsent(stored: readonly OwnAttempt[], unsent: readonly OutboxEntry[]): OwnAttempt[] {
  return unsent.reduce<OwnAttempt[]>(
    (attempts, { attempt, createdAt }) =>
      attempts.some((existing) => existing.id === attempt.id)
        ? attempts
        : appendAfter(attempts, {
            id: attempt.id,
            taskId: attempt.taskId,
            passed: attempt.passed,
            score: attempt.score ?? null,
            hintsUsed: attempt.hintsUsed,
            createdAt
          }),
    [...stored]
  );
}
