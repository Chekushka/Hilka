import { describe, expect, it } from 'vitest';
import type { OutboxEntry } from './outbox';
import { withUnsent } from './own-attempts';
import type { OwnAttempt } from './types';

const stored = (id: string, createdAt: string): OwnAttempt => ({
  id,
  taskId: 'task',
  passed: false,
  score: null,
  hintsUsed: 0,
  createdAt
});

const unsent = (id: string, createdAt: string): OutboxEntry => ({
  attempt: {
    id,
    sessionId: 'session',
    studentId: 'student',
    taskId: 'task',
    taskVersion: 1,
    submittedAnswer: {},
    passed: true,
    hintsUsed: 1,
    durationMs: 5
  },
  createdAt
});

describe('withUnsent', () => {
  it('counts an unsent attempt after the stored ones', () => {
    const merged = withUnsent([stored('a', '2026-01-01T10:00:00.000Z')], [unsent('b', '2026-01-01T10:05:00.000Z')]);
    expect(merged).toEqual([
      stored('a', '2026-01-01T10:00:00.000Z'),
      { id: 'b', taskId: 'task', passed: true, score: null, hintsUsed: 1, createdAt: '2026-01-01T10:05:00.000Z' }
    ]);
  });

  it('counts one the server already has once', () => {
    const merged = withUnsent(
      [stored('a', '2026-01-01T10:00:00.000Z')],
      [unsent('a', '2026-01-01T10:00:01.000Z'), unsent('b', '2026-01-01T10:05:00.000Z'), unsent('b', '2026-01-01T10:05:00.000Z')]
    );
    expect(merged.map(({ id }) => id)).toEqual(['a', 'b']);
  });

  it('keeps the order when this computer\'s clock is behind', () => {
    const merged = withUnsent([stored('a', '2026-01-01T10:00:00.000Z')], [unsent('b', '2026-01-01T07:00:00.000Z')]);
    expect(merged[1].createdAt).toBe('2026-01-01T10:00:00.000Z');
  });
});
