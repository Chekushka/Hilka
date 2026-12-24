import { describe, expect, it } from 'vitest';
import { parseUnmatchedReport } from './unmatched-report';

const NOW = 1_800_000_000_000;

describe('parseUnmatchedReport', () => {
  it('keeps a real report as it is', () => {
    const report = { type: 'ValueError', message: 'bad input', at: NOW - 5 };
    expect(parseUnmatchedReport(report, NOW)).toEqual(report);
  });

  it('shortens long text and replaces what the database refuses', () => {
    const parsed = parseUnmatchedReport({ type: 'x'.repeat(500), message: `\u0000${'y'.repeat(5000)}`, at: NOW }, NOW);
    expect(parsed?.type).toHaveLength(100);
    expect(parsed?.message).toHaveLength(1000);
    expect(parsed?.message[0]).toBe('\ufffd');
  });

  it.each([1e99, -1, Number.NaN])('uses the time now when the reported one is impossible: %s', (at) => {
    expect(parseUnmatchedReport({ type: 'a', message: 'b', at }, NOW)?.at).toBe(NOW);
  });

  it('refuses anything else', () => {
    expect(parseUnmatchedReport(null, NOW)).toBeNull();
    expect(parseUnmatchedReport({ type: 'a', message: 1, at: NOW }, NOW)).toBeNull();
  });
});
