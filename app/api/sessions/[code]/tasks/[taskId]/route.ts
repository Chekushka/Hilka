/**
 * One task inside a session, by id. The join screen only has task
 * summaries (id, slug, title) — this hands the client the task once a
 * student opens one. CLAUDE.md rule 4: a route handler, never a client
 * component, does the query.
 *
 * Without its answer where the server is the judge (`quiz`, `predict`,
 * `parsons` — lib/task/judge.ts), so nothing in the browser says what is
 * right; what the task is judged on is worked out here and sent beside it.
 *
 * In a session with a time limit the first task a student opens starts their
 * clock (lib/session/time-limit.ts), and once it has run out no task is given.
 *
 * A `code`, `fix` or `fill` task with `params` (docs/TASK_SCHEMA.md, "Parameterization") is
 * resolved to one concrete variant here, server-side, before the response
 * ever reaches a browser — `seed = hash(sessionId + seedKey + taskId)`
 * (docs/AI_CONTEXT.md, "Cheating and Trust"), so the same student always
 * gets the same variant and a teacher's report reproduces it exactly.
 * `?student=` is the roster id the join screen picked; unparameterized tasks
 * (no `params`) are unaffected either way.
 */
import { NextResponse } from 'next/server';
import { findStudent, seedKeyOf } from '@/lib/classes/roster';
import { getOpenSessionByCode, getStudentShare, startStudentTime } from '@/lib/db/sessions';
import { getPublishedTaskById } from '@/lib/db/tasks';
import { isParameterized, resolveTaskParams } from '@/lib/task/params';
import { assignTasks, deriveSeed, hasPool } from '@/lib/seed';
import { timeLeftS } from '@/lib/session/time-limit';
import type { SessionTaskPayload } from '@/lib/session/types';
import { taskCriteria } from '@/lib/task/criteria';
import { withoutAnswer } from '@/lib/task/judge';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string; taskId: string }> }
) {
  const { code, taskId } = await params;
  const ref = new URL(request.url).searchParams.get('student');

  // The task must belong to this open session — not just exist and be
  // published — so a student cannot reach tasks outside what was assigned.
  const session = await getOpenSessionByCode(code);
  if (!session) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const student = findStudent(session.roster, ref);
  const assigned = [...session.tasks, ...session.improvementTasks];
  // A route task is only for the students on that route (lib/session/routes.ts).
  const share = student ? await getStudentShare(session.id, student.id) : null;
  const routed = share?.tasks ?? [];
  if (!assigned.some((task) => task.id === taskId) && !routed.some((task) => task.id === taskId)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  // With a pool, a main task is only for the students it was drawn for (lib/seed/assignment.ts).
  if (hasPool(session.assignment, session.tasks.map((task) => task.id)) && session.tasks.some((task) => task.id === taskId)) {
    const own = student
      ? assignTasks(
          session.tasks.map((task) => task.id),
          session.id,
          seedKeyOf(student),
          session.assignment
        )
      : [];
    if (!own.includes(taskId)) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
  }

  const task = await getPublishedTaskById(taskId);
  if (!task) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  // The request is untrusted (docs/AI_CONTEXT.md, "Cheating and Trust") — the same
  // roster check /api/attempts already makes, so a name outside the class
  // cannot fish for a different variant or open a timed task unseen by the clock.
  if (!student && (isParameterized(task) || session.timeLimitS !== null)) {
    return NextResponse.json({ error: 'unknown_student' }, { status: 400 });
  }

  let left: number | null = null;
  if (student && session.timeLimitS !== null) {
    left = timeLeftS(
      session.timeLimitS,
      share?.startedAt ?? (await startStudentTime(session.id, student.id)),
      Date.now()
    );
    if (left === 0) {
      return NextResponse.json({ error: 'time_up' }, { status: 403 });
    }
  }

  const variant =
    student && isParameterized(task) ? resolveTaskParams(task, deriveSeed(session.id, seedKeyOf(student), task.id)) : task;
  const sent = withoutAnswer(variant);
  const payload: SessionTaskPayload = {
    task: session.hintsEnabled ? sent : { ...sent, hints: [] },
    criteria: taskCriteria(variant),
    timeLeftS: left
  };
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
}
