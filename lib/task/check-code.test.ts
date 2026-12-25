import { describe, expect, it } from 'vitest';
import type { RunOptions, RunResult, StopReason } from '@/lib/runner';
import { checkCode } from './check-code';

function result(stdout: string, stopReason: StopReason | null = null): RunResult {
  return {
    stdout,
    error: null,
    drawing: [],
    dots: [],
    grid: null,
    timedOut: stopReason !== null,
    stopReason,
    inputsConsumed: 0,
    elapsedMs: 1,
    vars: {},
    exprResults: {}
  };
}

const task = {
  checks: [{ kind: 'matches_reference' as const, compare: 'last_line' as const }],
  cases: [{ stdin: ['1'] }, { stdin: ['2'] }],
  referenceCode: 'reference'
};

describe('checkCode with a run that was stopped', () => {
  it('judges nothing when the student stops the Check', async () => {
    const run = async (_code: string, options: RunOptions) =>
      options.stdin?.[0] === '2' ? result('', 'user') : result('5\n');
    const outcome = await checkCode(task, 'student', run, []);
    expect(outcome.passed).toBe(false);
    expect(outcome.erroredResult?.stopReason).toBe('user');
  });

  it('judges nothing when the stop lands on the reference run', async () => {
    // Compared with what a stopped reference printed, a right answer would fail and use an attempt.
    const run = async (code: string) => (code === 'reference' ? result('', 'user') : result('5\n'));
    const outcome = await checkCode(task, 'student', run, []);
    expect(outcome.erroredResult?.stopReason).toBe('user');
    expect(outcome.cases).toHaveLength(0);
  });

  it('judges as usual when both runs end', async () => {
    const outcome = await checkCode(task, 'student', async () => result('5\n'), []);
    expect(outcome.erroredResult).toBeNull();
    expect(outcome.passed).toBe(true);
  });
});
