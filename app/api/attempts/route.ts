/**
 * Attempt submission. Attempts are append-only (docs/AI_CONTEXT.md) — every
 * Check the student runs in a session becomes a new row, never an update.
 *
 * The request body is untrusted. For the answers that need no Python — `quiz`,
 * `predict`, `parsons` — this route is the judge (lib/task/judge.ts): the
 * browser was never given the right answer, sends only what the student chose,
 * and gets the verdict back. A program still runs in the browser, so there a
 * student with devtools can claim a pass they did not earn; the teacher's
 * re-check finds it (docs/AI_CONTEXT.md, "Cheating and Trust"). What the
 * route enforces for every type is that the row cannot lie about which
 * session, task and roster student (by roster id) it belongs to, nor claim a
 * task version that does not exist (lib/session/attempt-body.ts), which would
 * hide it from the teacher's re-check.
 *
 * An answer to a version of the task that is no longer published cannot be
 * judged, so it is 409 `task_changed`: nothing is recorded, no try is used,
 * and the room loads the new version.
 *
 * For a file-delivery task the source hash is computed here, from the task as
 * the database knows it — never taken from the body — so a client cannot opt
 * its upload out of shared-file flagging (lib/dashboard/shared-files.ts).
 *
 * How many Checks a task allows is decided here too, not only in the room
 * (lib/homework/rules.ts, `canSubmit`): a graded lesson's first Check is final,
 * homework allows two fixes after a failed one, an improvement task one Check
 * once a point is lost. The room alone could be reloaded around. Over the
 * limit, the answer is 409 and nothing is recorded. So it is with a lesson's
 * time limit (lib/session/time-limit.ts): 409 `time_up`. Each attempt carries
 * this browser's device mark (lib/session/device-cookie.ts).
 *
 * The browser sends an attempt again until it gets an answer
 * (lib/session/outbox.ts), so the same id may arrive twice: the second time
 * answers 200 with the first one's verdict and stores nothing — also once the
 * session has closed, the time is up, or the task has no Check left, since the
 * first one was accepted.
 */
import { NextResponse } from 'next/server';
import { seedKeyOf } from '@/lib/classes/roster';
import { findStoredAttempt, hashSource, recordAttempt } from '@/lib/db/attempts';
import { getDb } from '@/lib/db/client';
import { getAttemptContext, listOwnAttempts, lockStudentTask, startStudentTime } from '@/lib/db/sessions';
import { getPublishedTaskById } from '@/lib/db/tasks';
import { canSubmit } from '@/lib/homework/rules';
import { readJson } from '@/lib/http/body';
import { clientKey } from '@/lib/http/client-key';
import { deriveSeed } from '@/lib/seed';
import { MAX_ATTEMPT_BYTES, parseAttemptBody, recordedVersion } from '@/lib/session/attempt-body';
import { addressAttemptLimiter, studentAttemptLimiter } from '@/lib/session/attempt-rate-limit';
import { deviceId } from '@/lib/session/device-cookie';
import { arrivalOf } from '@/lib/session/time-limit';
import { parseActivity } from '@/lib/task/activity';
import { isAnswerTask, judgeAnswer, type Verdict } from '@/lib/task/judge';
import type { AttemptInput } from '@/lib/session/types';
import type { Task } from '@/lib/task/types';

function fileSourceHash(body: AttemptInput, task: Task | null): string | null {
  const code = body.submittedAnswer.code;
  if (typeof code !== 'string') return null;
  if (!task || (task.type !== 'code' && task.type !== 'fix')) return null;
  return task.payload.delivery === 'file' ? hashSource(code) : null;
}

type Judged =
  | { status: 'judged'; attempt: AttemptInput & { passed: boolean }; verdict: Verdict }
  | { status: 'invalid' }
  /** Judging needs the version the student saw, and only the published one is kept. */
  | { status: 'changed' };

/** The attempt as it will be stored: with the server's verdict where the server can judge, the browser's otherwise. */
function judge(claimed: AttemptInput, task: Task | null): Judged {
  if (task && isAnswerTask(task)) {
    if (claimed.taskVersion !== task.version) return { status: 'changed' };
    // Only a page loaded before the server became the judge claims a verdict here, and it numbered
    // the lines of a parsons program in the author's order: its answer reads as another one.
    if (task.type === 'parsons' && claimed.passed !== undefined) return { status: 'invalid' };
    const judged = judgeAnswer(task, claimed.submittedAnswer);
    if (!judged) return { status: 'invalid' };
    const { verdict, answer } = judged;
    return {
      status: 'judged',
      attempt: { ...claimed, submittedAnswer: { ...answer }, passed: verdict.passed, score: undefined },
      verdict
    };
  }
  // No verdict of its own means the page expected the server to judge a task that is no longer there.
  if (claimed.passed === undefined) return { status: task ? 'invalid' : 'changed' };
  return {
    status: 'judged',
    attempt: {
      ...claimed,
      passed: claimed.passed,
      ...(task ? { taskVersion: recordedVersion(claimed.taskVersion, task.version) } : {})
    },
    verdict: { passed: claimed.passed, messages: [] }
  };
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
    const stored = await findStoredAttempt(claimed);
    if (stored) return NextResponse.json({ id: stored.id, verdict: { passed: stored.passed, messages: [] } });
    return NextResponse.json({ error: 'invalid_session' }, { status: 403 });
  }

  const [device, task] = await Promise.all([deviceId(), getPublishedTaskById(claimed.taskId)]);
  const judged = judge(claimed, task);
  const { student, rules, timeLimitS } = context;
  // Normally begun by opening the task; an answer from a page still open after the teacher restarted it begins it here.
  const startedAt =
    timeLimitS === null ? null : (context.startedAt ?? (await startStudentTime(claimed.sessionId, student.id)));
  const arrival = arrivalOf(timeLimitS, startedAt, Date.now(), claimed.waitedMs ?? 0);

  return getDb().transaction(async (tx) => {
    await lockStudentTask(tx, claimed.sessionId, student.id, claimed.taskId);
    // Under the lock, so two copies sent at once cannot both be new. Before any refusal: the first one was accepted.
    const stored = await findStoredAttempt(claimed, tx);
    if (stored) {
      const messages = !stored.passed && judged.status === 'judged' ? judged.verdict.messages : [];
      return NextResponse.json({ id: stored.id, verdict: { passed: stored.passed, messages } });
    }
    if (judged.status === 'invalid') return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    if (judged.status === 'changed') return NextResponse.json({ error: 'task_changed' }, { status: 409 });
    if (arrival.status === 'too_late') return NextResponse.json({ error: 'time_up' }, { status: 409 });
    const prior = await listOwnAttempts(claimed.sessionId, student.id, tx);
    if (!canSubmit(rules, claimed.taskId, prior)) {
      return NextResponse.json({ error: 'no_checks_left' }, { status: 409 });
    }
    const { attempt, verdict } = judged;
    const recorded = await recordAttempt(
      attempt,
      {
        id: student.id,
        name: student.name,
        // The variant this student was served (the task route derives the same), kept with the attempt.
        seed: deriveSeed(attempt.sessionId, seedKeyOf(student), attempt.taskId)
      },
      {
        sourceHash: fileSourceHash(attempt, task),
        deviceId: device,
        // Paste and edit counts are kept for homework only (decided with the project owner, docs/HOMEWORK.md).
        activity: rules.kind === 'homework' ? parseActivity(attempt.activity) : null,
        arrivedAfterS: arrival.status === 'arrived_late' ? arrival.afterS : null
      },
      tx
    );
    return NextResponse.json({ id: recorded.id, verdict }, { status: 201 });
  });
}
