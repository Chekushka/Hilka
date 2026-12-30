import { describe, expect, it } from 'vitest';
import { arrivalOf, GRACE_S, LATE_ARRIVAL_MAX_S, timeLeftS } from './time-limit';

const start = new Date('2026-01-01T10:00:00.000Z');
const LIMIT = 600;
const at = (seconds: number) => start.getTime() + seconds * 1000;

describe('timeLeftS', () => {
  it('counts down from the start and stops at zero', () => {
    expect(timeLeftS(LIMIT, start, at(0))).toBe(600);
    expect(timeLeftS(LIMIT, start, at(599.5))).toBe(1);
    expect(timeLeftS(LIMIT, start, at(601))).toBe(0);
  });

  it('is unknown without a limit or before the start', () => {
    expect(timeLeftS(null, start, at(5))).toBeNull();
    expect(timeLeftS(LIMIT, null, at(5))).toBeNull();
  });
});

describe('arrivalOf', () => {
  it('takes everything without a limit, before the start and up to the end', () => {
    expect(arrivalOf(null, start, at(9999), 0).status).toBe('in_time');
    expect(arrivalOf(LIMIT, null, at(9999), 0).status).toBe('in_time');
    expect(arrivalOf(LIMIT, start, at(LIMIT + GRACE_S), 0).status).toBe('in_time');
  });

  it('refuses a Check made after the end', () => {
    expect(arrivalOf(LIMIT, start, at(LIMIT + GRACE_S + 1), 0).status).toBe('too_late');
    expect(arrivalOf(LIMIT, start, at(LIMIT + 300), 60_000).status).toBe('too_late');
  });

  it('takes one a lost connection kept back, and says by how much it is late', () => {
    expect(arrivalOf(LIMIT, start, at(LIMIT + 300), 320_000)).toEqual({ status: 'arrived_late', afterS: 300 });
  });

  it('takes none long after the end, whatever the browser says', () => {
    expect(arrivalOf(LIMIT, start, at(LIMIT + LATE_ARRIVAL_MAX_S + 1), 1e9).status).toBe('too_late');
  });
});
