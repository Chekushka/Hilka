/**
 * Limits for `POST /api/attempts`, which needs only a session code to call.
 * Generous on purpose: a student handing in a run of short quizzes stays far
 * under, and a class behind one school address does too. An attempt over the
 * limit is not lost — the browser keeps it and sends it later (lib/session/outbox.ts).
 */
import { createFixedWindowLimiter } from '@/lib/http/rate-limit';

const WINDOW_MS = 5 * 60 * 1000;

/** One student in one session: a Check every three seconds, for five minutes. */
export const studentAttemptLimiter = createFixedWindowLimiter(100, WINDOW_MS);
/** One address: thirty students at half that pace. */
export const addressAttemptLimiter = createFixedWindowLimiter(1500, WINDOW_MS);
