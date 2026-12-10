/**
 * Session creation — the session builder (docs/TASKS.md, "Session builder").
 * Teacher-only, and scoped to classes the caller actually owns; unlike task
 * content (shared curriculum, any teacher may author it), a class and its
 * sessions belong to one teacher.
 *
 * The shape check is lib/session/create-request.ts and everything the
 * database must confirm is lib/db/session-authoring.ts's
 * `createSessionsForTeacher` — the same two the MCP `create_session` tool
 * calls (app/api/mcp), so the two ways in cannot drift apart.
 */
import { NextResponse } from 'next/server';
import { getCurrentTeacher } from '@/lib/auth/current-teacher';
import { createSessionsForTeacher } from '@/lib/db/session-authoring';
import { parseCreateSessionRequest } from '@/lib/session/create-request';

export async function POST(request: Request) {
  const teacher = await getCurrentTeacher();
  if (!teacher) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const parsed = parseCreateSessionRequest(await request.json().catch(() => null));
  if (!parsed) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const outcome = await createSessionsForTeacher(teacher.id, parsed);
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: 400 });
  }
  // `id` and `code` are the first class's, as before; `sessions` has every one, in the order asked.
  const [first] = outcome.sessions;
  return NextResponse.json({ id: first.id, code: first.code, sessions: outcome.sessions }, { status: 201 });
}
