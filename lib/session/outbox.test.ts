import { describe, expect, it } from 'vitest';
import { AttemptOutbox, outcomeOf, verdictOf, RETRY_DELAYS_MS, type OutboxEntry, type SendOutcome } from './outbox';

function entry(id: string, taskId = 'task-1'): OutboxEntry {
  return {
    attempt: {
      id,
      sessionId: 'session',
      studentId: 'student',
      taskId,
      taskVersion: 1,
      submittedAnswer: { code: 'print(1)' },
      passed: true,
      hintsUsed: 0,
      durationMs: 10
    },
    createdAt: '2026-01-01T10:00:00.000Z'
  };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key)
  };
}

/** An outbox whose server and clock the test drives. */
function setup(answer: (id: string) => SendOutcome | Promise<SendOutcome>, storage = memoryStorage()) {
  const sent: string[] = [];
  const timers: { callback: () => void; ms: number }[] = [];
  const outbox = new AttemptOutbox({
    storageKey: 'box',
    storage: () => storage,
    send: async ({ attempt }) => {
      sent.push(attempt.id);
      return { outcome: await answer(attempt.id) };
    },
    schedule: (callback, ms) => {
      const timer = { callback, ms };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer), 1);
    }
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const tick = async () => {
    timers.shift()?.callback();
    await settle();
  };
  return { outbox, sent, timers, storage, settle, tick };
}

const ids = (entries: readonly OutboxEntry[]) => entries.map(({ attempt }) => attempt.id);

describe('AttemptOutbox', () => {
  it('sends at once and keeps nothing once stored', async () => {
    const { outbox, sent, timers, storage, settle } = setup(() => 'stored');
    const settled: string[] = [];
    outbox.onSettled(({ attempt }, { outcome }) => settled.push(`${attempt.id}:${outcome}`));
    outbox.add(entry('a'));
    expect(storage.map.has('box')).toBe(true);
    await settle();
    expect(sent).toEqual(['a']);
    expect(settled).toEqual(['a:stored']);
    expect(outbox.getState()).toEqual({ pending: [], failing: false, sending: false, rejected: [] });
    expect(storage.map.has('box')).toBe(false);
    expect(timers).toEqual([]);
  });

  it('keeps an attempt that could not be sent, says so, and sends the same one again', async () => {
    let online = false;
    const { outbox, sent, timers, settle, tick } = setup(() => (online ? 'stored' : 'unreachable'));
    outbox.add(entry('a'));
    await settle();
    expect(outbox.getState()).toMatchObject({ failing: true, sending: false });
    expect(timers.map(({ ms }) => ms)).toEqual([RETRY_DELAYS_MS[0]]);
    await tick();
    expect(timers.map(({ ms }) => ms)).toEqual([RETRY_DELAYS_MS[1]]);
    online = true;
    await tick();
    expect(sent).toEqual(['a', 'a', 'a']);
    expect(outbox.getState()).toMatchObject({ pending: [], failing: false });
    expect(timers).toEqual([]);
  });

  it('treats a send that throws as unreachable', async () => {
    const { outbox, settle } = setup(() => Promise.reject(new TypeError('Failed to fetch')));
    outbox.add(entry('a'));
    await settle();
    expect(outbox.getState()).toMatchObject({ failing: true, sending: false });
  });

  it('is picked up by the next load of the page', async () => {
    const storage = memoryStorage();
    const before = setup(() => 'unreachable', storage);
    before.outbox.add(entry('a'));
    await before.settle();
    const after = setup(() => 'stored', storage);
    expect(ids(after.outbox.getState().pending)).toEqual(['a']);
    await after.outbox.flush();
    expect(after.sent).toEqual(['a']);
    expect(storage.map.has('box')).toBe(false);
  });

  it('never sends a later attempt at a task before an earlier one, but lets other tasks through', async () => {
    let broken = true;
    const { outbox, sent, settle, tick } = setup((id) => (broken && id === 'a1' ? 'failing' : 'stored'));
    outbox.add(entry('a1', 'a'));
    outbox.add(entry('a2', 'a'));
    outbox.add(entry('b1', 'b'));
    await settle();
    expect(sent).toEqual(['a1', 'b1']);
    expect(ids(outbox.getState().pending)).toEqual(['a1', 'a2']);
    broken = false;
    await tick();
    expect(sent).toEqual(['a1', 'b1', 'a1', 'a2']);
  });

  it('stops a round at the first attempt that finds no server', async () => {
    const { outbox, sent, settle } = setup(() => 'unreachable');
    outbox.add(entry('a', 'a'));
    outbox.add(entry('b', 'b'));
    await settle();
    expect(sent).toEqual(['a']);
  });

  it('drops a refused attempt and keeps a rejected one to show until dismissed', async () => {
    const { outbox, settle } = setup((id) => (id === 'a' ? 'refused' : 'rejected'));
    outbox.add(entry('a', 'a'));
    outbox.add(entry('b', 'b'));
    await settle();
    expect(outbox.getState().pending).toEqual([]);
    expect(ids(outbox.getState().rejected)).toEqual(['b']);
    outbox.dismissRejected();
    expect(outbox.getState().rejected).toEqual([]);
  });

  it('forgets everything on clear, even what is being sent', async () => {
    let answer: (outcome: SendOutcome) => void = () => undefined;
    const { outbox, storage, timers, settle } = setup(() => new Promise((resolve) => (answer = resolve)));
    outbox.add(entry('a'));
    await settle();
    outbox.clear();
    expect(storage.map.has('box')).toBe(false);
    answer('unreachable');
    await settle();
    expect(outbox.getState()).toEqual({ pending: [], failing: false, sending: false, rejected: [] });
    expect(timers).toEqual([]);
  });

  it('ignores storage it cannot read', () => {
    for (const stored of ['not json', '{}', '[1, {"attempt": {}}]']) {
      const storage = memoryStorage();
      storage.map.set('box', stored);
      expect(setup(() => 'stored', storage).outbox.getState().pending).toEqual([]);
    }
  });
});

describe('outcomeOf', () => {
  it('reads this app\'s answers', () => {
    expect(outcomeOf(201, { id: 'a' })).toBe('stored');
    expect(outcomeOf(200, { id: 'a' })).toBe('stored');
    expect(outcomeOf(409, { error: 'no_checks_left' })).toBe('refused');
    expect(outcomeOf(409, { error: 'task_changed' })).toBe('changed');
    expect(outcomeOf(409, { error: 'time_up' })).toBe('rejected');
    expect(outcomeOf(403, { error: 'invalid_session' })).toBe('rejected');
    expect(outcomeOf(400, { error: 'invalid_body' })).toBe('rejected');
    expect(outcomeOf(413, null)).toBe('rejected');
  });

  it('never takes someone else\'s answer for one — a proxy page, a crash, a rate limit', () => {
    expect(outcomeOf(200, null)).toBe('failing');
    expect(outcomeOf(403, null)).toBe('failing');
    expect(outcomeOf(429, { error: 'rate_limited' })).toBe('failing');
    expect(outcomeOf(500, null)).toBe('failing');
  });
});

describe('verdictOf', () => {
  it('reads the verdict and nothing that is not one', () => {
    expect(verdictOf({ id: 'a', verdict: { passed: false, messages: ['Look again.'] } })).toEqual({
      passed: false,
      messages: ['Look again.']
    });
    expect(verdictOf({ id: 'a', verdict: { passed: true } })).toEqual({ passed: true, messages: [] });
    expect(verdictOf({ id: 'a' })).toBeUndefined();
    expect(verdictOf({ id: 'a', verdict: 'passed' })).toBeUndefined();
    expect(verdictOf(null)).toBeUndefined();
  });
});
