/**
 * A teacher's actions on their own session: close it (its code stops working)
 * or open a closed lesson again (lib/session/lifetime.ts),
 * move a homework's deadline (docs/HOMEWORK.md, section 1), change its routes
 * after it was created (lib/session/routes.ts), switch the class race on or off
 * (lib/game/race.ts), allow or refuse pasting code (lib/task/paste-guard.ts), give one student
 * their whole time again (lib/session/time-limit.ts), or delete it with everything
 * recorded in it. Owner-scoped like every dashboard route — another
 * teacher's session reads as not found.
 */
import { NextResponse } from 'next/server';
import { getCurrentTeacher } from '@/lib/auth/current-teacher';
import {
  closeSession,
  deleteSession,
  reopenSession,
  restartStudentTime,
  saveSessionRoutes,
  setSessionAllowPaste,
  setSessionDueAt,
  setSessionGame
} from '@/lib/db/sessions';
import { isUuid } from '@/lib/uuid';

type Body =
  | { action: 'close' }
  | { action: 'reopen' }
  | { action: 'due'; dueAt: string }
  | { action: 'game'; on: boolean }
  | { action: 'paste'; allowed: boolean }
  | { action: 'restart-time'; studentId: string }
  | { action: 'routes'; supportTaskIds: string[]; extensionTaskIds: string[]; studentRoutes: unknown };

const isIdList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string');

function parse(body: unknown): Body | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as Record<string, unknown>;
  if (b.action === 'close' || b.action === 'reopen') return { action: b.action };
  if (b.action === 'game' && typeof b.on === 'boolean') return { action: 'game', on: b.on };
  if (b.action === 'paste' && typeof b.allowed === 'boolean') return { action: 'paste', allowed: b.allowed };
  if (b.action === 'restart-time' && typeof b.studentId === 'string') return { action: 'restart-time', studentId: b.studentId };
  if (b.action === 'due' && typeof b.dueAt === 'string' && !Number.isNaN(Date.parse(b.dueAt))) {
    return { action: 'due', dueAt: b.dueAt };
  }
  if (b.action === 'routes' && isIdList(b.supportTaskIds) && isIdList(b.extensionTaskIds)) {
    return { action: 'routes', supportTaskIds: b.supportTaskIds, extensionTaskIds: b.extensionTaskIds, studentRoutes: b.studentRoutes };
  }
  return null;
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const teacher = await getCurrentTeacher();
  if (!teacher) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = parse(await request.json().catch(() => null));
  if (!body) return NextResponse.json({ error: 'invalid_body' }, { status: 400 });

  const { id } = await params;
  const done =
    body.action === 'close'
      ? await closeSession(id, teacher.id)
      : body.action === 'reopen'
        ? await reopenSession(id, teacher.id)
        : body.action === 'due'
          ? await setSessionDueAt(id, teacher.id, new Date(body.dueAt))
          : body.action === 'game'
            ? await setSessionGame(id, teacher.id, body.on)
            : body.action === 'paste'
              ? await setSessionAllowPaste(id, teacher.id, body.allowed)
              : body.action === 'restart-time'
                ? await restartStudentTime(id, teacher.id, body.studentId)
                : await saveSessionRoutes(id, teacher.id, body);
  return done ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'not_found' }, { status: 404 });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const teacher = await getCurrentTeacher();
  if (!teacher) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { id } = await params;
  const removed = isUuid(id) ? await deleteSession(id, teacher.id) : null;
  return removed === null
    ? NextResponse.json({ error: 'not_found' }, { status: 404 })
    : NextResponse.json({ ok: true, removed });
}
