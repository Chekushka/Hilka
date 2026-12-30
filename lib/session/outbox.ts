/**
 * Attempts on their way to the server. A program's result is on screen at
 * once, from the browser's own checker; a quiz, a prediction and a parsons
 * answer wait for the server's (lib/task/judge.ts), which comes back through
 * here. Either way this is what makes sure the attempt is really stored: every attempt waits here until the server has
 * answered for it, and is sent again after a lost connection, a timeout or a
 * server error. Each carries an id minted here, so sending one twice — the
 * first answer was lost on the way back — stores it once.
 *
 * Attempts at one task are sent in the order they were made, because a graded
 * task counts its first. A task the server fails on does not hold up the others.
 *
 * Kept in `sessionStorage` (docs/AI_CONTEXT.md, "Unsent attempts"), so a reload
 * keeps what is unsent and the next student on a shared computer gets nothing.
 *
 * No React and no globals: what it needs is passed in.
 */
import type { Verdict } from '@/lib/task/judge';
import type { AttemptInput } from './types';

export const OUTBOX_KEY_PREFIX = 'hilka:outbox:';

export interface OutboxEntry {
  attempt: AttemptInput & { id: string };
  /** When the Check was made, ISO, by this browser's clock — for display only; the server dates the attempt itself. */
  createdAt: string;
}

/**
 * What came of sending one attempt.
 * - `stored`: it is in the database.
 * - `refused`: the rules allow no more Checks on the task; nothing to resend.
 * - `changed`: the task has a newer version, so the answer cannot be judged; no Check was used.
 * - `rejected`: it can never be stored — the session is closed, the time was up, or the student left the roster.
 * - `failing`: the server answered, but not with an answer about the attempt; try again.
 * - `unreachable`: no answer at all; try again.
 */
export type SendOutcome = 'stored' | 'refused' | 'changed' | 'rejected' | 'failing' | 'unreachable';

export interface SendAnswer {
  outcome: SendOutcome;
  /** With `stored`: what the server recorded. Absent when the answer did not say. */
  verdict?: Verdict;
}

export interface OutboxState {
  /** Not answered for yet, oldest first. */
  pending: readonly OutboxEntry[];
  /** Something pending has already failed to send at least once — the student should know. */
  failing: boolean;
  sending: boolean;
  /** Given up on; kept until dismissed. */
  rejected: readonly OutboxEntry[];
}

export const EMPTY_OUTBOX: OutboxState = { pending: [], failing: false, sending: false, rejected: [] };

export interface OutboxDeps {
  storageKey: string;
  /** Null when storage is unavailable; the outbox then lives in memory. */
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  send: (entry: OutboxEntry) => Promise<SendAnswer>;
  /** Runs `callback` after `ms`; returns how to cancel it. */
  schedule: (callback: () => void, ms: number) => () => void;
}

/** Waits between rounds of sending, the last one repeated. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000];

/**
 * Reads the server's answer. Only an answer this app gave counts as final: a
 * school proxy or a sign-in page answering 200 or 403 on its own is not one.
 */
export function outcomeOf(status: number, body: unknown): SendOutcome {
  const { id, error } = (typeof body === 'object' && body !== null ? body : {}) as { id?: unknown; error?: unknown };
  if ((status === 200 || status === 201) && typeof id === 'string') return 'stored';
  if (status === 409 && error === 'no_checks_left') return 'refused';
  if (status === 409 && error === 'task_changed') return 'changed';
  if (status === 409 && error === 'time_up') return 'rejected';
  if (status === 403 && error === 'invalid_session') return 'rejected';
  if (status === 400 && error === 'invalid_body') return 'rejected';
  // The host refuses a body this large before the route sees it; it never gets smaller.
  if (status === 413) return 'rejected';
  return 'failing';
}

/** The verdict in a `stored` answer, if it holds one. */
export function verdictOf(body: unknown): Verdict | undefined {
  const { verdict } = (typeof body === 'object' && body !== null ? body : {}) as { verdict?: Partial<Verdict> };
  if (typeof verdict?.passed !== 'boolean') return undefined;
  const messages = Array.isArray(verdict.messages) ? verdict.messages.filter((line) => typeof line === 'string') : [];
  return { passed: verdict.passed, messages };
}

function isEntry(value: unknown): value is OutboxEntry {
  if (typeof value !== 'object' || value === null) return false;
  const { attempt, createdAt } = value as { attempt?: unknown; createdAt?: unknown };
  if (typeof createdAt !== 'string' || typeof attempt !== 'object' || attempt === null) return false;
  const { id, sessionId, studentId, taskId } = attempt as Record<string, unknown>;
  return [id, sessionId, studentId, taskId].every((field) => typeof field === 'string');
}

const lineOf = ({ attempt }: OutboxEntry) => `${attempt.studentId}|${attempt.taskId}`;

export class AttemptOutbox {
  private state: OutboxState;
  private failedIds = new Set<string>();
  private failedRounds = 0;
  private cancelTimer: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private settledListeners = new Set<(entry: OutboxEntry, answer: SendAnswer) => void>();

  constructor(private readonly deps: OutboxDeps) {
    this.state = { ...EMPTY_OUTBOX, pending: this.read() };
  }

  getState = (): OutboxState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Called once per attempt, when the server has answered for it: `stored`, `refused`, `changed` or `rejected`. */
  onSettled(listener: (entry: OutboxEntry, answer: SendAnswer) => void): () => void {
    this.settledListeners.add(listener);
    return () => this.settledListeners.delete(listener);
  }

  add(entry: OutboxEntry): void {
    this.update({ pending: [...this.state.pending, entry] });
    void this.flush();
  }

  /** One round: everything pending is tried once. Does nothing while a round is under way. */
  async flush(): Promise<void> {
    if (this.state.sending || this.state.pending.length === 0) return;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.update({ sending: true });

    const tried = new Set<string>();
    const heldUp = new Set<string>();
    for (;;) {
      // Looked up afresh each time: a Check made during the round joins it.
      const entry = this.state.pending.find((item) => !tried.has(item.attempt.id) && !heldUp.has(lineOf(item)));
      if (!entry) break;
      tried.add(entry.attempt.id);
      const answer = await this.deps.send(entry).catch((): SendAnswer => ({ outcome: 'unreachable' }));
      const { outcome } = answer;
      if (outcome === 'failing' || outcome === 'unreachable') {
        // Cleared while it was being sent: nothing left to keep.
        if (!this.state.pending.includes(entry)) continue;
        this.failedIds.add(entry.attempt.id);
        heldUp.add(lineOf(entry));
        this.update({});
        if (outcome === 'unreachable') break;
      } else {
        this.settle(entry, answer);
      }
    }

    this.update({ sending: false });
    if (this.state.pending.length === 0) {
      this.failedRounds = 0;
      return;
    }
    const delay = RETRY_DELAYS_MS[Math.min(this.failedRounds, RETRY_DELAYS_MS.length - 1)];
    this.failedRounds += 1;
    this.cancelTimer = this.deps.schedule(() => {
      this.cancelTimer = null;
      void this.flush();
    }, delay);
  }

  dismissRejected(): void {
    this.update({ rejected: [] });
  }

  /** Forgets everything unsent — when a student finishes on a school computer. */
  clear(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.failedIds.clear();
    this.failedRounds = 0;
    this.update({ pending: [], rejected: [] });
  }

  private settle(entry: OutboxEntry, answer: SendAnswer): void {
    if (!this.state.pending.includes(entry)) return;
    this.failedIds.delete(entry.attempt.id);
    this.update({
      pending: this.state.pending.filter((item) => item !== entry),
      rejected: answer.outcome === 'rejected' ? [...this.state.rejected, entry] : this.state.rejected
    });
    this.settledListeners.forEach((listener) => listener(entry, answer));
  }

  private update(change: Partial<OutboxState>): void {
    const next = { ...this.state, ...change };
    next.failing = next.pending.some((entry) => this.failedIds.has(entry.attempt.id));
    const pendingChanged = next.pending !== this.state.pending;
    this.state = next;
    if (pendingChanged) this.write();
    this.listeners.forEach((listener) => listener());
  }

  private read(): OutboxEntry[] {
    try {
      const parsed: unknown = JSON.parse(this.deps.storage()?.getItem(this.deps.storageKey) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
    } catch {
      return [];
    }
  }

  private write(): void {
    try {
      const storage = this.deps.storage();
      if (this.state.pending.length === 0) storage?.removeItem(this.deps.storageKey);
      else storage?.setItem(this.deps.storageKey, JSON.stringify(this.state.pending));
    } catch {
      // Full or blocked storage: what is unsent lives in memory, and is still sent while the page is open.
    }
  }
}
