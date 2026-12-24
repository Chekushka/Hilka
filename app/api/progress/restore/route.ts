/**
 * Looks up a progress code (docs/AI_CONTEXT.md, "Progress Codes") and hands
 * back its state. Merging with the caller's own local progress happens
 * client-side (`lib/practice/progress.ts`'s `mergeProgress`) — this route
 * only ever reads and touches `lastSeenAt`, never writes a merged result
 * back, so a restore on one machine cannot clobber what another machine
 * saves moments later.
 */
import { NextResponse } from 'next/server';
import { readJson } from '@/lib/http/body';
import { clientKey } from '@/lib/http/client-key';
import { getProgressCodeStateAndTouch } from '@/lib/db/progress-codes';
import { isValidProgressCode, normalizeProgressCode } from '@/lib/practice/code';
import { progressRestoreLimiter } from '@/lib/practice/progress-rate-limiter';

const MAX_BODY_BYTES = 4 * 1024;

export async function POST(request: Request) {
  if (!progressRestoreLimiter.attempt(clientKey(request))) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  const read = await readJson(request, MAX_BODY_BYTES);
  const body = read.ok ? read.value : null;
  const rawCode =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>).code : undefined;
  if (typeof rawCode !== 'string') {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const code = normalizeProgressCode(rawCode);
  if (!isValidProgressCode(code)) {
    return NextResponse.json({ error: 'invalid_format' }, { status: 400 });
  }

  const state = await getProgressCodeStateAndTouch(code);
  if (!state) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  return NextResponse.json({ state });
}
