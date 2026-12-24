/**
 * A teacher asks for access (docs/AI_CONTEXT.md, "Teacher Auth"): a new
 * address becomes a `pending` row the superuser approves at /admin. The
 * answer is the same for a new, pending, active or disabled address, so the
 * form cannot be used to find out who has an account. Rate-limited, since
 * each new address writes a row. A new request is announced to
 * SUPERUSER_EMAIL, after the response, so its timing gives nothing away.
 */
import { NextResponse } from 'next/server';
import { readJson } from '@/lib/http/body';
import { clientKey } from '@/lib/http/client-key';
import { buildAccessRequestEmail } from '@/lib/auth/access-email';
import { signupLimiter } from '@/lib/auth/auth-rate-limit';
import { deliverInBackground } from '@/lib/auth/deliver-email';
import { isPlausibleEmail, normalizeEmail } from '@/lib/auth/email';
import { superuserEmail } from '@/lib/auth/superuser';
import { requestTeacherAccess } from '@/lib/db/teachers';

const MAX_BODY_BYTES = 4 * 1024;

export async function POST(request: Request) {
  if (!signupLimiter.attempt(clientKey(request))) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }
  const read = await readJson(request, MAX_BODY_BYTES);
  const body = read.ok ? read.value : null;
  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).email : undefined;
  if (typeof raw !== 'string') {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  const email = normalizeEmail(raw);
  if (!isPlausibleEmail(email)) {
    return NextResponse.json({ error: 'invalid_email' }, { status: 400 });
  }
  const { created } = await requestTeacherAccess(email);
  const notify = superuserEmail(process.env);
  if (created && notify) {
    deliverInBackground(notify, buildAccessRequestEmail(email, new URL('/admin', request.url).toString()), 'access request');
  }
  return NextResponse.json({ ok: true });
}
