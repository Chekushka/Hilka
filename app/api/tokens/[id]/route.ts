/**
 * Revoking one of the teacher's own access tokens — it stops working on the
 * next MCP request. Cookie-only, like minting (app/api/tokens/route.ts).
 * Another teacher's token reads as not found.
 */
import { NextResponse } from 'next/server';
import { getCurrentTeacher } from '@/lib/auth/current-teacher';
import { revokeApiToken } from '@/lib/db/api-tokens';
import { isUuid } from '@/lib/lessons/authoring';

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const teacher = await getCurrentTeacher();
  if (!teacher) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { id } = await params;
  const revoked = isUuid(id) && (await revokeApiToken(id, teacher.id));
  return revoked ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'not_found' }, { status: 404 });
}
