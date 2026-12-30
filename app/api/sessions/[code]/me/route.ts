/**
 * What the room restores on entry (docs/HOMEWORK.md, section 3): the student's
 * own attempts in this session, so done marks, locked tasks and fixes left
 * survive a reload, another tab, another device and another day. Answers only
 * pass/fail and when — never what anyone submitted. Also the student's own
 * route tasks (lib/session/routes.ts), if the teacher gave them a route, and
 * what is left of their time in a session with a limit.
 *
 * `?student=` is the roster id the name screen picked. There is no secret behind a roster
 * name (option D: entry stays free), so anyone with the code could read this
 * for any student — exactly what they would see by picking that name in the room. What makes misuse visible is the
 * device mark, which this route also sets on first visit.
 */
import { NextResponse } from 'next/server';
import { findStudent } from '@/lib/classes/roster';
import { getOpenSessionByCode, getStudentShare, listOwnAttempts } from '@/lib/db/sessions';
import { usedElsewhere } from '@/lib/homework/devices';
import { deviceId } from '@/lib/session/device-cookie';
import { timeLeftS } from '@/lib/session/time-limit';
import type { OwnSessionState } from '@/lib/session/types';

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const ref = new URL(request.url).searchParams.get('student');
  const session = await getOpenSessionByCode(code);
  if (!session) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const student = findStudent(session.roster, ref);
  if (!student) {
    return NextResponse.json({ error: 'unknown_student' }, { status: 400 });
  }

  const device = await deviceId();
  const [rows, share] = await Promise.all([
    listOwnAttempts(session.id, student.id),
    getStudentShare(session.id, student.id)
  ]);
  const state: OwnSessionState = {
    attempts: rows.map(({ id, taskId, passed, score, hintsUsed, createdAt }) => ({
      id,
      taskId,
      passed,
      score,
      hintsUsed,
      createdAt
    })),
    usedElsewhere: usedElsewhere(rows, device),
    routeTasks: share.tasks,
    routeTasksFirst: share.first,
    timeLeftS: timeLeftS(session.timeLimitS, share.startedAt, Date.now())
  };
  return NextResponse.json(state, { headers: { 'Cache-Control': 'no-store' } });
}
