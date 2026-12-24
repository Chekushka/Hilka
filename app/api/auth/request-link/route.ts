/**
 * Requests a magic link and emails it through Resend when `RESEND_API_KEY`
 * and `EMAIL_FROM` are set (lib/auth/login-email.ts). On Vercel everything —
 * looking the address up included — runs after the response (`after`), so
 * response time does not reveal whether it belongs to a teacher.
 *
 * Anyone can ask for a link to anyone's address, so both are limited: how often
 * one caller asks, and how many emails one teacher is sent. A teacher over the
 * limit gets the usual answer; the links already in their inbox still work.
 *
 * Outside a real Vercel deployment the link is also handed back as
 * `devLoginUrl` and logged, so CI and the Playwright suite can log in without
 * an inbox. Gated on `VERCEL` rather than `NODE_ENV`: both build and
 * `next start` in production mode too. On Vercel the link is never logged —
 * it is a bearer credential.
 *
 * The response is identical whether or not the email belongs to a teacher,
 * and whether or not sending succeeds, so this endpoint cannot be used to
 * find out which emails are registered.
 */
import { after, NextResponse } from 'next/server';
import { loginEmailConfig, sendLoginEmail } from '@/lib/auth/login-email';
import { loginLinkLimiter } from '@/lib/auth/auth-rate-limit';
import { isPlausibleEmail, normalizeEmail } from '@/lib/auth/email';
import { issueLoginToken } from '@/lib/auth/login-tokens';
import { getTeacherByEmail } from '@/lib/db/teachers';
import { readJson } from '@/lib/http/body';
import { clientKey } from '@/lib/http/client-key';

const MAX_BODY_BYTES = 4 * 1024;
/** Login emails to one teacher per 15 minutes, a link's lifetime. */
const MAX_LOGIN_EMAILS = 5;

function isValidBody(body: unknown): body is { email: string } {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as Record<string, unknown>).email === 'string'
  );
}

async function issueAndSend(email: string, requestUrl: string): Promise<string | null> {
  const address = normalizeEmail(email);
  const teacher = isPlausibleEmail(address) ? await getTeacherByEmail(address) : null;
  // A pending or disabled teacher is answered exactly like an unknown address.
  if (!teacher || teacher.status !== 'active') return null;

  const config = loginEmailConfig(process.env);
  // The limit protects an inbox and the sending quota, so it holds where emails are sent.
  const token = await issueLoginToken(teacher.id, config ? MAX_LOGIN_EMAILS : undefined);
  if (!token) {
    console.warn('[auth] login link not issued: too many requested for one teacher');
    return null;
  }
  const link = new URL(`/api/auth/verify?token=${token}`, requestUrl).toString();
  if (config) {
    const result = await sendLoginEmail(teacher.email, link, config);
    if (!result.ok) {
      console.error(`[auth] login email to ${teacher.email} failed (${result.status ?? 'network'}): ${result.detail}`);
    }
  } else if (process.env.VERCEL) {
    console.error('[auth] RESEND_API_KEY or EMAIL_FROM is not set — no login email was sent');
  }
  return link;
}

export async function POST(request: Request) {
  // CI logs in dozens of times from one address, and sends nothing.
  if (loginEmailConfig(process.env) && !loginLinkLimiter.attempt(clientKey(request))) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }
  const read = await readJson(request, MAX_BODY_BYTES);
  if (!read.ok || !isValidBody(read.value)) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  const { email } = read.value;
  const requestUrl = request.url;

  if (process.env.VERCEL) {
    after(async () => {
      try {
        await issueAndSend(email, requestUrl);
      } catch (error) {
        console.error('[auth] login link request failed', error);
      }
    });
    return NextResponse.json({ ok: true });
  }
  const link = await issueAndSend(email, requestUrl);
  if (!link) return NextResponse.json({ ok: true });
  console.log(`[auth] magic link: ${link}`);
  return NextResponse.json({ ok: true, devLoginUrl: link });
}
