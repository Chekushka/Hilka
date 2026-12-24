'use client';

/**
 * Wires one task to the runner and the checker.
 *
 * Expected results are computed by executing the author's reference solution,
 * never stored by hand — so the reference runs once when the engine warms up
 * and its segment log becomes the target the student's drawing is compared and
 * overlaid against.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Check, CheckReport, CheckResult } from '@/lib/checker';
import { t } from '@/lib/i18n';
import { createRunner, type GridWorld, type ParseResult, type PythonRunner, type RunResult, type Segment } from '@/lib/runner';
import { checkCode } from './check-code';
import type { Reference, RunCase } from './types';

export type EngineState = 'loading' | 'ready' | 'failed';

/**
 * A Check's report plus the share of input cases that passed — partial
 * credit in a graded session (lib/grading/). 1 when every case passed, and
 * a task without `cases` is a single case, so it is 1 or 0 there.
 */
export type CaseScoredReport = CheckReport & { score: number };

export interface TaskRunnerState {
  engine: EngineState;
  busy: boolean;
  /** The last run, whether it was a plain run or a check. */
  result: RunResult | null;
  /** Set only after Check, so a plain run never judges the student. */
  report: CaseScoredReport | null;
  target: Segment[];
  /**
   * Set while a plain Run is inside `input()`, waiting on the student;
   * `null` outside of a wait. `submitInput` is how the workspace answers it.
   */
  pendingInput: PendingInput | null;
}

/** An `input()` call the student's own program is waiting in. */
export interface PendingInput {
  /**
   * What the code passed to `input(...)`, shown next to the answer field
   * rather than printed into stdout (the engine hands it over separately,
   * never as part of the program's own output).
   */
  prompt: string;
  /** The program line whose `input()` is asking — null when the engine could not tell. */
  line: number | null;
  /**
   * That line's source as it was when the run started, so a program with
   * several `input()` calls shows which one is asking even after the student
   * edits the code mid-run, and in `fill`, which has no line numbers.
   */
  source: string | null;
}

/** How often a program that keeps printing may redraw the output: each redraw lays out all of it again. */
const OUTPUT_REFRESH_MS = 60;

const EMPTY_RESULT: RunResult = {
  stdout: '',
  error: null,
  drawing: [],
  dots: [],
  grid: null,
  timedOut: false,
  stopReason: null,
  inputsConsumed: 0,
  elapsedMs: 0,
  vars: {},
  exprResults: {}
};

/**
 * Everything this hook needs from a task — `code` and `fix` both satisfy it
 * (the student edits different starting code, `payload.starter` vs
 * `payload.broken`, but run and Check work identically once there's a
 * `reference` to warm up against and `checks` to judge with).
 */
export interface RunnableTask {
  checks: Check[];
  /** Input-driven only. Absent (or empty) means a single implicit case with no stdin. */
  cases?: RunCase[];
  reference: Reference;
  /** The grid world every run of this task takes (lib/task/grid.ts's `gridWorldOf`); absent off the grid. */
  grid?: GridWorld;
}

export function useTaskRunner(task: RunnableTask) {
  const runnerRef = useRef<PythonRunner | null>(null);
  // Not state: resolving it is how the worker's postMessage round trip
  // continues, not something a re-render should ever trigger on its own.
  const inputResolveRef = useRef<((value: string) => void) | null>(null);
  // Check's case loop needs the warmed-up target mid-run, before the final
  // setState — a ref survives that gap without going stale between renders
  // the way a value closed over by the memoized `execute` below would.
  const targetRef = useRef<Segment[]>([]);
  const [state, setState] = useState<TaskRunnerState>({
    engine: 'loading',
    busy: false,
    result: null,
    report: null,
    target: [],
    pendingInput: null
  });
  // Counts the student's retries of a failed engine: each starts the effect below over.
  const [engineTry, setEngineTry] = useState(0);

  useEffect(() => {
    const runner = createRunner();
    runnerRef.current = runner;
    let cancelled = false;

    runner
      .warmUp()
      // The first case's stdin, if there is one — a console-surface
      // reference that calls input() needs it to run at all. Turtle
      // references never have cases, so this is `[]` for them, unchanged.
      .then(() =>
        runner.run(task.reference.code, { mode: 'headless', stdin: task.cases?.[0]?.stdin ?? [], grid: task.grid })
      )
      .then((reference) => {
        if (cancelled) return;
        // Without the reference's drawing every Check would compare with nothing.
        if (reference.timedOut) throw new Error('The reference solution did not finish');
        targetRef.current = reference.drawing;
        setState((previous) => ({
          ...previous,
          engine: 'ready',
          target: reference.drawing
        }));
      })
      .catch(() => {
        if (!cancelled) {
          setState((previous) => ({ ...previous, engine: 'failed' }));
        }
      });

    return () => {
      cancelled = true;
      runner.dispose();
      runnerRef.current = null;
    };
  }, [task.reference.code, task.cases, task.grid, engineTry]);

  /** Loads the engine again, after it failed or while it takes too long. */
  const retryEngine = useCallback(() => {
    setState((previous) => ({ ...previous, engine: 'loading' }));
    setEngineTry((n) => n + 1);
  }, []);

  /**
   * Check: one headless run per case (docs/TASK_SCHEMA.md, "Run cases"), a
   * single implicit no-stdin case when the task has none — that fallback is
   * exactly the old single-run behaviour, so a task with no `cases` is
   * unaffected. Every case's checks (task-level plus its own) are evaluated
   * and merged into one report; a case beyond the first is a case that must
   * ALSO pass for the task to pass. A case that errors or does not finish stops
   * the run there — that becomes the shown result, same as a plain run's own
   * error/timeout — rather than piling one failure on top of another.
   */
  const runChecks = useCallback(
    async (code: string) => {
      const runner = runnerRef.current;
      if (!runner) return;
      const outcome = await checkCode(
        { ...task, referenceCode: task.reference.code },
        code,
        (source, options) => runner.run(source, options),
        targetRef.current
      );
      const multipleCases = outcome.casesTotal > 1;
      const results: CheckResult[] = outcome.cases.flatMap((caseOutcome) => {
        const label = multipleCases ? (caseOutcome.label ?? t('workspace.caseLabel', { n: caseOutcome.index + 1 })) : null;
        return caseOutcome.results.map((result) => (label ? { ...result, message: `${label}: ${result.message}` } : result));
      });

      setState((previous) => ({
        ...previous,
        busy: false,
        pendingInput: null,
        result: outcome.erroredResult ?? outcome.shownResult ?? EMPTY_RESULT,
        report: outcome.erroredResult
          ? null
          : { passed: outcome.passed, results, score: outcome.casesPassed / outcome.casesTotal }
      }));
    },
    [task]
  );

  /**
   * Plain Run: interactive, so the student answers their own program's
   * input() calls live and sees stdout as it streams in — see
   * docs/TASKS.md, "Interactive input line in the output panel". Never
   * judged, and never paged through `cases` — the student is exploring
   * their own program, not being graded against the author's scenarios.
   */
  const grid = task.grid;
  const runInteractive = useCallback(async (code: string) => {
    const runner = runnerRef.current;
    if (!runner) return;
    let printed = '';
    let refresh: ReturnType<typeof setTimeout> | null = null;
    const showPrinted = () => {
      if (refresh !== null) clearTimeout(refresh);
      refresh = null;
      // Another task or a reloaded engine has its own output by now.
      if (runnerRef.current !== runner) return;
      setState((previous) => ({ ...previous, result: { ...EMPTY_RESULT, stdout: printed } }));
    };
    let result: RunResult;
    try {
      result = await runner.run(code, {
        mode: 'interactive',
        grid,
        onStdout: (chunk) => {
          printed += chunk;
          refresh ??= setTimeout(showPrinted, OUTPUT_REFRESH_MS);
        },
        onInputRequest: (prompt, line) =>
          new Promise<string>((resolve) => {
            inputResolveRef.current = resolve;
            const source = line === null ? null : (code.split('\n')[line - 1]?.trim() ?? null);
            // Everything printed before the question is on screen with it.
            showPrinted();
            setState((previous) => ({ ...previous, pendingInput: { prompt, line, source } }));
          })
      });
    } finally {
      if (refresh !== null) clearTimeout(refresh);
    }
    inputResolveRef.current = null;
    setState((previous) => ({ ...previous, busy: false, pendingInput: null, result, report: null }));
  }, [grid]);

  const execute = useCallback(
    async (code: string, judge: boolean) => {
      const runner = runnerRef.current;
      if (!runner) return;
      inputResolveRef.current = null;
      setState((previous) => ({
        ...previous,
        busy: true,
        report: null,
        pendingInput: null,
        // A plain Run streams into this from here; Check keeps the previous
        // result on screen until its own single result replaces it below.
        result: judge ? previous.result : EMPTY_RESULT
      }));
      try {
        await (judge ? runChecks(code) : runInteractive(code));
      } catch {
        // Not the program's fault: the engine died under it. Nothing is judged and no attempt is used.
        // A runner replaced meanwhile (another task, a retry) has its own state already.
        if (runnerRef.current !== runner) return;
        inputResolveRef.current = null;
        setState((previous) => ({
          ...previous,
          engine: 'failed',
          busy: false,
          pendingInput: null,
          result: null,
          report: null
        }));
      }
    },
    [runChecks, runInteractive]
  );

  const run = useCallback((code: string) => execute(code, false), [execute]);
  const check = useCallback((code: string) => execute(code, true), [execute]);

  /**
   * Stops the program now, one waiting in `input()` included. The run then ends
   * with `stopReason: 'user'` and nothing is judged, so a stopped Check uses no attempt.
   */
  const stop = useCallback(() => runnerRef.current?.cancel(), []);

  /** Answers the pending `input()` call. A no-op once nothing is waiting. */
  const submitInput = useCallback((value: string) => {
    const resolve = inputResolveRef.current;
    if (!resolve) return;
    inputResolveRef.current = null;
    setState((previous) => ({ ...previous, pendingInput: null }));
    resolve(value);
  }, []);

  /**
   * File delivery's upload lint (lib/task/file-lint.ts) reads the parse
   * before anything runs. Rejects if the engine is not up or restarts
   * mid-parse — never resolves as "unparseable", which would skip the lint.
   */
  const parse = useCallback(async (code: string): Promise<ParseResult> => {
    const runner = runnerRef.current;
    if (!runner) throw new Error('Runner not ready');
    return runner.parse(code);
  }, []);

  return { ...state, run, check, stop, submitInput, parse, retryEngine };
}
