/** The untrusted body of `POST /api/errors/unmatched` as a row worth keeping, or null. Pure. */
import { storableText } from '@/lib/http/text';

export interface UnmatchedErrorInput {
  type: string;
  message: string;
  /** Epoch milliseconds: when the browser first saw it. */
  at: number;
}

const MAX_TYPE = 100;
const MAX_MESSAGE = 1_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseUnmatchedReport(body: unknown, now: number): UnmatchedErrorInput | null {
  if (typeof body !== 'object' || body === null) return null;
  const { type, message, at } = body as Record<string, unknown>;
  if (typeof type !== 'string' || typeof message !== 'string' || typeof at !== 'number') return null;
  return {
    type: storableText(type.slice(0, MAX_TYPE)),
    message: storableText(message.slice(0, MAX_MESSAGE)),
    // A clock more than a day out says nothing useful, and may not even be a date.
    at: Math.abs(at - now) <= DAY_MS ? at : now
  };
}
