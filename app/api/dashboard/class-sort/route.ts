/**
 * Remembers the order a teacher chose for their classes on the dashboard
 * (lib/dashboard/class-order.ts) in a cookie and goes back to the dashboard,
 * to the class they were looking at if any. A plain form post, like logging
 * out, so it works before any script has loaded. Touches no data.
 */
import { NextResponse } from 'next/server';
import { getCurrentTeacher } from '@/lib/auth/current-teacher';
import { CLASS_SORT_COOKIE_MAX_AGE_S, CLASS_SORT_COOKIE_NAME, parseClassSort } from '@/lib/dashboard/class-order';

export async function POST(request: Request) {
  const teacher = await getCurrentTeacher();
  if (!teacher) {
    return NextResponse.redirect(new URL('/login', request.url), { status: 303 });
  }

  const form = await request.formData().catch(() => null);
  const sort = parseClassSort(form?.get('sort')?.toString());
  const classId = form?.get('class')?.toString() ?? '';

  const target = new URL('/dashboard', request.url);
  if (classId) target.searchParams.set('class', classId);
  const response = NextResponse.redirect(target, { status: 303 });
  response.cookies.set(CLASS_SORT_COOKIE_NAME, sort, {
    path: '/',
    maxAge: CLASS_SORT_COOKIE_MAX_AGE_S,
    sameSite: 'lax',
    httpOnly: true
  });
  return response;
}
