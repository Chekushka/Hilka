/**
 * The untrusted body of `POST /api/attempts` as an attempt that can be stored,
 * or null when it is not one. Pure.
 *
 * Refused only when it could not be a real attempt. A count or a duration that
 * is merely odd is brought into range instead: a computer's clock set back in
 * mid-task gives a negative duration, and that must not cost the student the answer.
 */
import { storableText } from '@/lib/http/text';
import { isUuid } from '@/lib/uuid';
import type { AttemptInput } from './types';

/** The largest body accepted. Programs are a few kilobytes; an uploaded file has its own, smaller limit. */
export const MAX_ATTEMPT_BYTES = 256 * 1024;

const MAX_INT32 = 2_147_483_647;
const MAX_HINTS = 1_000;
/** Every answer shape is flat or nearly so (lib/checker/types.ts, `Submission`). */
const MAX_DEPTH = 6;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const inRange = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value)));

/** A copy of the answer with every string storable; undefined when it is nested deeper than any answer is. */
function storableAnswer(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return undefined;
  if (typeof value === 'string') return storableText(value);
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => storableAnswer(item, depth + 1));
    return items.includes(undefined) ? undefined : items;
  }
  const entries = Object.entries(value).map(([key, item]) => [storableText(key), storableAnswer(item, depth + 1)] as const);
  return entries.some(([, item]) => item === undefined) ? undefined : Object.fromEntries(entries);
}

export function parseAttemptBody(body: unknown): AttemptInput | null {
  if (typeof body !== 'object' || body === null) return null;
  const { id, sessionId, studentId, taskId, taskVersion, submittedAnswer, passed, score, hintsUsed, durationMs, activity, waitedMs } =
    body as Record<string, unknown>;
  if (id !== undefined && !(typeof id === 'string' && isUuid(id))) return null;
  if (typeof sessionId !== 'string' || !isUuid(sessionId)) return null;
  if (typeof taskId !== 'string' || !isUuid(taskId)) return null;
  if (typeof studentId !== 'string' || studentId !== storableText(studentId)) return null;
  if (!isNumber(taskVersion) || !Number.isInteger(taskVersion) || taskVersion < 1 || taskVersion > MAX_INT32) return null;
  if (passed !== undefined && typeof passed !== 'boolean') return null;
  if (score !== undefined && !(isNumber(score) && score >= 0 && score <= 1)) return null;
  if (!isNumber(hintsUsed) || !isNumber(durationMs)) return null;
  if (typeof submittedAnswer !== 'object' || submittedAnswer === null || Array.isArray(submittedAnswer)) return null;
  const answer = storableAnswer(submittedAnswer);
  if (answer === undefined) return null;
  return {
    id,
    sessionId,
    studentId,
    taskId,
    taskVersion,
    submittedAnswer: answer as Record<string, unknown>,
    passed,
    score,
    hintsUsed: inRange(hintsUsed, MAX_HINTS),
    durationMs: inRange(durationMs, MAX_INT32),
    activity,
    waitedMs: isNumber(waitedMs) ? inRange(waitedMs, MAX_INT32) : 0
  };
}

/**
 * The version an attempt is recorded against. The browser says which one it
 * showed — an older one is honest when the task was republished during the
 * lesson — but it cannot have shown one that does not exist yet: that claim
 * would keep the attempt out of the teacher's re-check for good.
 */
export function recordedVersion(claimed: number, published: number): number {
  return Math.min(claimed, published);
}
