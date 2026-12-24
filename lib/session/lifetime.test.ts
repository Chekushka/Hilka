import { describe, expect, it } from 'vitest';
import { autoClosesAt, isSessionOpen, LESSON_LIFETIME_MS } from './lifetime';

const createdAt = new Date('2026-12-01T08:00:00Z');
const lesson = { kind: 'lesson' as const, createdAt, opensAt: null, closesAt: null };
const after = (ms: number) => createdAt.getTime() + ms;

describe('session lifetime', () => {
  it('closes a lesson and a class check a day after they were created', () => {
    for (const kind of ['lesson', 'check'] as const) {
      expect(isSessionOpen({ ...lesson, kind }, after(LESSON_LIFETIME_MS - 1))).toBe(true);
      expect(isSessionOpen({ ...lesson, kind }, after(LESSON_LIFETIME_MS))).toBe(false);
    }
    expect(autoClosesAt(lesson)).toEqual(new Date('2026-12-02T08:00:00Z'));
  });

  it('never closes homework by itself', () => {
    expect(autoClosesAt({ ...lesson, kind: 'homework' })).toBeNull();
    expect(isSessionOpen({ ...lesson, kind: 'homework' }, after(30 * LESSON_LIFETIME_MS))).toBe(true);
  });

  it('counts the day again from when the teacher opened it again', () => {
    const reopened = { ...lesson, opensAt: new Date(after(5 * LESSON_LIFETIME_MS)) };
    expect(isSessionOpen(reopened, after(5.5 * LESSON_LIFETIME_MS))).toBe(true);
    expect(isSessionOpen(reopened, after(6 * LESSON_LIFETIME_MS))).toBe(false);
  });

  it('a session the teacher closed is closed, whatever its kind', () => {
    const closesAt = new Date(after(1000));
    expect(isSessionOpen({ ...lesson, closesAt }, after(2000))).toBe(false);
    expect(isSessionOpen({ ...lesson, kind: 'homework', closesAt }, after(2000))).toBe(false);
  });
});
