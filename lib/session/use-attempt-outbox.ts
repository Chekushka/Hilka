'use client';

/**
 * The browser side of the outbox (lib/session/outbox.ts): one per session
 * code, living as long as the page — not the room — so an attempt keeps being
 * sent while the student looks at something else on the site.
 */
import { useSyncExternalStore } from 'react';
import { AttemptOutbox, EMPTY_OUTBOX, OUTBOX_KEY_PREFIX, outcomeOf, verdictOf, type OutboxEntry, type SendAnswer } from './outbox';

/** A request with no answer by then counts as lost; sending it again is safe. */
const SEND_TIMEOUT_MS = 15_000;
/** Browsers refuse a keepalive body over 64 KiB, all requests in flight together. */
const KEEPALIVE_MAX_CHARS = 15_000;

/** A random UUID. `crypto.randomUUID` is missing in older browsers and outside https; this is not. */
export function newAttemptId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function send({ attempt, createdAt }: OutboxEntry): Promise<SendAnswer> {
  // Both times are this browser's own, so a clock that is wrong does not matter.
  const waitedMs = Math.max(0, Date.now() - Date.parse(createdAt));
  const body = JSON.stringify({ ...attempt, waitedMs });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SEND_TIMEOUT_MS);
  try {
    const response = await fetch('/api/attempts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: abort.signal,
      // Lets the request finish when the student closes the page right after handing in.
      keepalive: body.length <= KEEPALIVE_MAX_CHARS
    });
    const answer: unknown = await response.json().catch(() => null);
    return { outcome: outcomeOf(response.status, answer), verdict: verdictOf(answer) };
  } finally {
    clearTimeout(timer);
  }
}

const outboxes = new Map<string, AttemptOutbox>();

function sessionStore(): Storage | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

function flushAll(): void {
  outboxes.forEach((outbox) => void outbox.flush());
}

function warnWhileUnsent(event: BeforeUnloadEvent): void {
  if ([...outboxes.values()].some((outbox) => outbox.getState().failing)) event.preventDefault();
}

/** Browser only: call it from an effect or an event handler. */
export function outboxFor(code: string): AttemptOutbox {
  const existing = outboxes.get(code);
  if (existing) return existing;
  if (outboxes.size === 0) {
    window.addEventListener('online', flushAll);
    window.addEventListener('beforeunload', warnWhileUnsent);
  }
  const outbox = new AttemptOutbox({
    storageKey: `${OUTBOX_KEY_PREFIX}${code}`,
    storage: sessionStore,
    send,
    schedule: (callback, ms) => {
      // Spread out, so a whole class coming back online does not send at the same instant.
      const timer = setTimeout(callback, ms * (0.75 + Math.random() * 0.5));
      return () => clearTimeout(timer);
    }
  });
  outboxes.set(code, outbox);
  // What an earlier load of this page left unsent.
  void outbox.flush();
  return outbox;
}

export function useOutboxState(code: string) {
  return useSyncExternalStore(
    (listener) => outboxFor(code).subscribe(listener),
    () => outboxes.get(code)?.getState() ?? EMPTY_OUTBOX,
    () => EMPTY_OUTBOX
  );
}

function storedKeys(): string[] {
  const storage = sessionStore();
  if (!storage) return [];
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(
    (key): key is string => key?.startsWith(OUTBOX_KEY_PREFIX) ?? false
  );
}

/** Whether this tab still holds attempts the server has not answered for. */
export function hasUnsentAttempts(): boolean {
  return storedKeys().length > 0 || [...outboxes.values()].some((outbox) => outbox.getState().pending.length > 0);
}

/** Forgets every unsent attempt in this tab — «Завершити» on a school computer (docs/AI_CONTEXT.md, "School Computers"). */
export function discardUnsentAttempts(): void {
  outboxes.forEach((outbox) => outbox.clear());
  storedKeys().forEach((key) => sessionStore()?.removeItem(key));
}
