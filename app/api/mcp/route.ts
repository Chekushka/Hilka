/**
 * The MCP endpoint: an assistant (Claude Code) acting for one teacher, with a
 * personal access token instead of the browser's cookie (docs/AI_CONTEXT.md,
 * "MCP Access"). Stateless Streamable HTTP — each POST is answered with plain
 * JSON and nothing is kept between requests (lib/mcp/protocol.ts); the tools
 * are app/api/mcp/tools.ts.
 *
 * The bearer token is the only credential read here: never the teacher cookie,
 * so a page in the teacher's browser cannot make this endpoint act for them
 * (no ambient credential, no CSRF), and a token cannot be used to mint another
 * (that is cookie-only, app/api/tokens).
 */
import { NextResponse } from 'next/server';
import { readBearerToken } from '@/lib/auth/api-token';
import { getTeacherByApiToken } from '@/lib/db/api-tokens';
import { handleMcpBody } from '@/lib/mcp/protocol';
import { MCP_SERVER, MCP_TOOLS } from './tools';

export const dynamic = 'force-dynamic';

function unauthorized() {
  return NextResponse.json(
    { error: 'unauthorized', hint: 'Send Authorization: Bearer <token>; teachers create tokens at /tokens.' },
    { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="hilka"' } }
  );
}

export async function POST(request: Request) {
  const token = readBearerToken(request.headers.get('authorization'));
  if (!token) return unauthorized();
  const teacher = await getTeacherByApiToken(token);
  if (!teacher) return unauthorized();

  const body: unknown = await request.json().catch(() => undefined);
  const reply = await handleMcpBody(body, MCP_SERVER, MCP_TOOLS, { teacher, origin: new URL(request.url).origin });
  return reply.status === 202
    ? new Response(null, { status: 202 })
    : NextResponse.json(reply.body, { headers: { 'Cache-Control': 'no-store' } });
}

/** No server-initiated stream: the spec's answer for a server that offers none. */
export function GET() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}

/** No sessions to end, since none are kept. */
export function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
