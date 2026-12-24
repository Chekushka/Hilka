/**
 * Where the browser reports a `PyError` no `lib/errors/` rule matched
 * (`lib/errors/unmatched.ts`'s reporter seam). No auth, no session or task
 * reference: this is anonymous telemetry to grow the rule base from, not an
 * attempt, and the body already carries nothing that could identify a
 * student (CLAUDE.md rule 8).
 *
 * Anonymous and writing rows, so it is bounded on every side: the body's
 * size, how often one address reports, and how many rows a day are kept at
 * all (lib/db/unmatched-errors.ts). A report over a limit is simply dropped.
 */
import { NextResponse } from 'next/server';
import { recordUnmatchedError } from '@/lib/db/unmatched-errors';
import { parseUnmatchedReport } from '@/lib/errors/unmatched-report';
import { readJson } from '@/lib/http/body';
import { clientKey } from '@/lib/http/client-key';
import { createFixedWindowLimiter } from '@/lib/http/rate-limit';

const MAX_BODY_BYTES = 8 * 1024;
/** A class behind one address, a few unknown errors each. */
const limiter = createFixedWindowLimiter(100, 5 * 60 * 1000);

export async function POST(request: Request) {
  if (!limiter.attempt(clientKey(request))) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }
  const read = await readJson(request, MAX_BODY_BYTES);
  if (!read.ok) {
    return NextResponse.json({ error: read.error }, { status: read.status });
  }
  const report = parseUnmatchedReport(read.value, Date.now());
  if (!report) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  await recordUnmatchedError(report);
  return NextResponse.json({ ok: true }, { status: 201 });
}
