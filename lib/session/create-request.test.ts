import { describe, expect, it } from 'vitest';
import { MAX_CLASSES_PER_REQUEST, parseCreateSessionRequest } from './create-request';

const minimal = { classIds: ['c1'], mode: 'graded', taskIds: ['t1'], timeLimitS: null, hintsEnabled: true, shuffle: false };

describe('parseCreateSessionRequest', () => {
  it('fills the optional fields with their defaults: a lesson, no pool, no routes, no race, no pasting', () => {
    expect(parseCreateSessionRequest(minimal)).toEqual({
      classIds: ['c1'],
      mode: 'graded',
      kind: 'lesson',
      taskIds: ['t1'],
      timeLimitS: null,
      hintsEnabled: true,
      shuffle: false,
      poolSize: null,
      poolsByType: {},
      dueAt: null,
      improvementTaskIds: [],
      supportTaskIds: [],
      extensionTaskIds: [],
      studentRoutes: {},
      game: false,
      allowPaste: false
    });
  });

  it("accepts an older client's single classId, and drops a repeated class", () => {
    expect(parseCreateSessionRequest({ ...minimal, classIds: undefined, classId: 'c9' })?.classIds).toEqual(['c9']);
    expect(parseCreateSessionRequest({ ...minimal, classIds: ['a', 'b', 'a'] })?.classIds).toEqual(['a', 'b']);
  });

  it('keeps homework settings and routes as sent', () => {
    const parsed = parseCreateSessionRequest({
      ...minimal,
      kind: 'homework',
      dueAt: '2026-12-20T18:00:00Z',
      poolSize: 3,
      improvementTaskIds: ['t2'],
      supportTaskIds: ['t3'],
      extensionTaskIds: ['t4'],
      studentRoutes: { s1: 'support' },
      game: true,
      allowPaste: true
    });
    expect(parsed).toMatchObject({
      kind: 'homework',
      dueAt: '2026-12-20T18:00:00Z',
      poolSize: 3,
      improvementTaskIds: ['t2'],
      supportTaskIds: ['t3'],
      extensionTaskIds: ['t4'],
      studentRoutes: { s1: 'support' },
      game: true,
      allowPaste: true
    });
  });

  it('keeps pools by task type, which replace a common pool', () => {
    const parsed = parseCreateSessionRequest({ ...minimal, poolSize: 4, poolsByType: { quiz: 15, code: 3 } });
    expect(parsed).toMatchObject({ poolSize: null, poolsByType: { quiz: 15, code: 3 } });
    expect(parseCreateSessionRequest({ ...minimal, poolSize: 4, poolsByType: {} })).toMatchObject({ poolSize: 4, poolsByType: {} });
  });

  it.each([
    ['no class', { ...minimal, classIds: [] }],
    ['too many classes', { ...minimal, classIds: Array.from({ length: MAX_CLASSES_PER_REQUEST + 1 }, (_, i) => `c${i}`) }],
    ['an empty class id', { ...minimal, classIds: [''] }],
    ['an unknown mode', { ...minimal, mode: 'exam' }],
    ['an unknown kind', { ...minimal, kind: 'check' }],
    ['tasks not a list', { ...minimal, taskIds: 't1' }],
    ['a zero time limit', { ...minimal, timeLimitS: 0 }],
    ['hints not a boolean', { ...minimal, hintsEnabled: 'yes' }],
    ['a fractional pool', { ...minimal, poolSize: 1.5 }],
    ['a pool for an unknown task type', { ...minimal, poolsByType: { essay: 2 } }],
    ['a type pool of zero', { ...minimal, poolsByType: { quiz: 0 } }],
    ['type pools as a list', { ...minimal, poolsByType: [15] }],
    ['a date that is not one', { ...minimal, dueAt: 'tomorrow' }],
    ['route tasks not a list', { ...minimal, supportTaskIds: 'x' }],
    ['routes not an object', { ...minimal, studentRoutes: 'support' }],
    ['a race that is not a boolean', { ...minimal, game: 1 }],
    ['pasting that is not a boolean', { ...minimal, allowPaste: 'yes' }],
    ['not an object', null]
  ])('refuses %s', (_label, body) => {
    expect(parseCreateSessionRequest(body)).toBeNull();
  });
});
