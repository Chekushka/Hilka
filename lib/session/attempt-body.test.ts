import { describe, expect, it } from 'vitest';
import { parseAttemptBody, recordedVersion } from './attempt-body';

const uuid = '3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b';
const valid = {
  id: uuid,
  sessionId: uuid,
  studentId: 'abc123',
  taskId: uuid,
  taskVersion: 2,
  submittedAnswer: { code: 'print(1)' },
  passed: true,
  score: 1,
  hintsUsed: 1,
  durationMs: 1500
};

describe('parseAttemptBody', () => {
  it('takes what the room sends, with or without an id', () => {
    expect(parseAttemptBody(valid)).toMatchObject(valid);
    expect(parseAttemptBody({ ...valid, id: undefined })).toMatchObject({ ...valid, id: undefined });
    expect(parseAttemptBody({ ...valid, submittedAnswer: { slots: { 0: 'a' }, choiceIndices: [1] } })).toMatchObject({
      submittedAnswer: { slots: { 0: 'a' }, choiceIndices: [1] }
    });
  });

  it.each([
    ['not an object', null],
    ['an id that is not a uuid', { ...valid, id: 'x' }],
    ['a session id that is not a uuid', { ...valid, sessionId: 'abc' }],
    ['a task id that is not a uuid', { ...valid, taskId: 'abc' }],
    ['a student id no roster could hold', { ...valid, studentId: 'a\u0000' }],
    ['a fractional version', { ...valid, taskVersion: 1.5 }],
    ['a version too large to store', { ...valid, taskVersion: 1e15 }],
    ['version zero', { ...valid, taskVersion: 0 }],
    ['a score over 1', { ...valid, score: 2 }],
    ['an answer that is a list', { ...valid, submittedAnswer: [] }],
    ['hints that are not a number', { ...valid, hintsUsed: '1' }],
    ['an answer nested past any real one', { ...valid, submittedAnswer: { a: [[[[[[[1]]]]]]] } }]
  ])('refuses %s', (_name, body) => {
    expect(parseAttemptBody(body)).toBeNull();
  });

  it('takes an answer without a verdict, which the server is to give, but not with a false one', () => {
    expect(parseAttemptBody({ ...valid, passed: undefined })).toMatchObject({ passed: undefined });
    expect(parseAttemptBody({ ...valid, passed: 'yes' })).toBeNull();
  });

  it('reads how long the answer waited, and no wait from anything odd', () => {
    expect(parseAttemptBody({ ...valid, waitedMs: 1200.4 })?.waitedMs).toBe(1200);
    expect(parseAttemptBody({ ...valid, waitedMs: -5 })?.waitedMs).toBe(0);
    expect(parseAttemptBody({ ...valid, waitedMs: 'long' })?.waitedMs).toBe(0);
  });

  it('brings odd counts into range rather than losing the answer', () => {
    expect(parseAttemptBody({ ...valid, hintsUsed: -3, durationMs: 1.5 })).toMatchObject({ hintsUsed: 0, durationMs: 2 });
    expect(parseAttemptBody({ ...valid, durationMs: -5000 })).toMatchObject({ durationMs: 0 });
    expect(parseAttemptBody({ ...valid, durationMs: 1e12 })).toMatchObject({ durationMs: 2_147_483_647 });
  });

  it('replaces characters the database refuses and keeps every other one', () => {
    const parsed = parseAttemptBody({ ...valid, submittedAnswer: { code: 'a\u0000b\ud800c😀ї' } });
    expect(parsed?.submittedAnswer).toEqual({ code: 'a\ufffdb\ufffdc😀ї' });
  });
});

describe('recordedVersion', () => {
  it('keeps an older version and never one that does not exist yet', () => {
    expect(recordedVersion(1, 3)).toBe(1);
    expect(recordedVersion(3, 3)).toBe(3);
    expect(recordedVersion(999, 3)).toBe(3);
  });
});
