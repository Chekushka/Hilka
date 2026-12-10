/**
 * Minting a personal access token for the MCP endpoint (app/api/mcp,
 * docs/AI_CONTEXT.md, "MCP Access"). Cookie-only, on purpose: a token can
 * never be used to mint another, so a leaked one is ended by revoking it.
 * The raw token is in this response and nowhere else.
 */
import { NextResponse } from 'next/server';
import { cleanTokenName } from '@/lib/auth/api-token';
import { getCurrentTeacher } from '@/lib/auth/current-teacher';
import { createApiToken } from '@/lib/db/api-tokens';

export async function POST(request: Request) {
  const teacher = await getCurrentTeacher();
  if (!teacher) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body: unknown = await request.json().catch(() => null);
  const name = cleanTokenName(typeof body === 'object' && body !== null ? (body as { name?: unknown }).name : undefined);
  if (!name) return NextResponse.json({ error: 'invalid_name' }, { status: 400 });

  const created = await createApiToken(teacher.id, name);
  if (!created) return NextResponse.json({ error: 'too_many_tokens' }, { status: 409 });
  return NextResponse.json(created, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}
