/**
 * Attempt submission. Attempts are append-only (docs/AI_CONTEXT.md) — every
 * Check the student runs in a session becomes a new row, never an update.
 *
 * The request body is untrusted: a student with devtools can claim anything,
 * including `passed: true` on a task they never solved. That is the accepted,
 * documented trade-off of a client-side checker (CLAUDE.md, "Cheating and
 * Trust") — the fix is a server-side re-check on final submission, not built
 * yet. What this route does enforce is that the row cannot lie about which
 * session, task and roster student (by roster id) it belongs to, nor claim a
 * task version that does not exist (lib/session/attempt-body.ts), which would
 * hide it from the teacher's re-check.
 *
 * For a file-delivery task the source hash is computed here, from the task as
 * the database knows it — never taken from the body — so a client cannot opt
 * its upload out of shared-file flagging (lib/dashboard/shared-files.ts).
 *
 * How many Checks a task allows is decided here too, not only in the room
 * (lib/homework/rules.ts, `canSubmit`): a graded lesson's first Check is final,
 * homework allows two fixes after a failed one, an improvement task one Check
 * once a point is lost. The room alone could be reloaded around. Over the
 * limit, the answer is 409 and nothing is recorded. Each attempt carries this
 * browser's device mark (lib/session/device-cookie.ts).
 *
 * The browser sends an attempt again until it gets an answer
 * (lib/session/outbox.ts), so the same id may arrive twice: the second time
 * answers 200 and stores nothing — also once the session has closed, or the
 * task has no Check left, since the first one was accepted.
 */
import { NextResponse } from 'next/server';
import { seedKeyOf } from '@/lib/classes/roster';
import { hashSource, isAttemptStored, recordAttempt } from '@/lib/db/attempts';
import { getDb } from '@/lib/db/client';
import { getAttemptContext, listOwnAttempts, lockStudentTask } from '@/lib/db/sessions';
import { getPublishedTaskById } from '@/lib/db/tasks';
import { canSubmit } from '@/lib/homework/rules';
import { readJson } from '@/lib/http/body';
import { clientKey } from '@/lib/http/client-key';
import { deriveSeed } from '@/lib/seed';
import { MAX_ATTEMPT_BYTES, parseAttemptBody, recordedVersion } from '@/lib/session/attempt-body';
import { addressAttemptLimiter, studentAttemptLimiter } from '@/lib/session/attempt-rate-limit';
import { deviceId } from '@/lib/session/device-cookie';
import { parseActivity } from '@/lib/task/activity';
import type { AttemptInput } from '@/lib/session/types';
import type { Task } from '@/lib/task/types';

function fileSourceHash(body: AttemptInput, task: Task | null): string | null {
  const code = body.submittedAnswer.code;
  if (typeof code !== 'string') return null;
  if (!task || (task.type !== 'code' && task.type !== 'fix')) return null;
  return task.payload.delivery === 'file' ? hashSource(code) : null;
}

export async function POST(request: Request) {
  if (!addressAttemptLimiter.attempt(clientKey(request))) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }
  const read = await readJson(request, MAX_ATTEMPT_BYTES);
  if (!read.ok) {
    return NextResponse.json({ error: read.error }, { status: read.status });
  }
  const claimed = parseAttemptBody(read.value);
  if (!claimed) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  if (!studentAttemptLimiter.attempt(`${claimed.sessionId}|${claimed.studentId}`)) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  const context = await getAttemptContext(claimed.sessionId, claimed.taskId, claimed.studentId);
  if (!context) {
    if (await isAttemptStored(claimed)) return NextResponse.json({ id: claimed.id });
    return NextResponse.json({ error: 'invalid_session' }, { status: 403 });
  }

  const [device, task] = await Promise.all([deviceId(), getPublishedTaskById(claimed.taskId)]);
  const body: AttemptInput = task
    ? { ...claimed, taskVersion: recordedVersion(claimed.taskVersion, task.version) }
    : claimed;
  const sourceHash = fileSourceHash(body, task);
  const { student } = context;
  // The variant this student was served (the task route derives the same), kept with the attempt.
  const seed = deriveSeed(body.sessionId, seedKeyOf(student), body.taskId);
  const outcome = await getDb().transaction(async (tx) => {
    await lockStudentTask(tx, body.sessionId, student.id, body.taskId);
    // Under the lock, so two copies sent at once cannot both be new.
    if (await isAttemptStored(body, tx)) return { id: body.id, status: 200 };
    const prior = await listOwnAttempts(body.sessionId, student.id, tx);
    if (!canSubmit(context.rules, body.taskId, prior)) return null;
    // Paste and edit counts are kept for homework only (decided with the project owner, docs/HOMEWORK.md).
    const activity = context.rules.kind === 'homework' ? parseActivity(body.activity) : null;
    const recorded = await recordAttempt(
      body,
      { id: student.id, name: student.name, seed },
      { sourceHash, deviceId: device, activity },
      tx
    );
    return { id: recorded.id, status: 201 };
  });
  if (outcome === null) {
    return NextResponse.json({ error: 'no_checks_left' }, { status: 409 });
  }
  return NextResponse.json({ id: outcome.id }, { status: outcome.status });
}
