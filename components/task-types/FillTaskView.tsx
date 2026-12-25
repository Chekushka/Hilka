'use client';

/**
 * `payload.template` renders as code with an inline input at every `{{n}}`
 * gap — the student fills in values instead of typing a program from
 * scratch. Run/Check substitute those values (`lib/task/fill.ts`) into a
 * `code` string and hand it to `useTaskRunner`, the exact hook `code` and
 * `fix` already share via its `RunnableTask` shape, so everything past
 * assembly — the run, the checker, the result panel — is identical to them.
 *
 * With a word bank the gaps take dragged cards instead (./FillBank.tsx).
 */
import { useEffect, useMemo, useRef } from 'react';
import { GridCommands, GridRunNote } from '@/components/canvas/GridView';
import { CodePane, CodeVisual } from '@/components/task/CodePane';
import { BankTemplate, isBankPlacement, placementValues, type BankPlacement } from './FillBank';
import type { NextTaskAction } from '@/components/task/NextTaskButton';
import { OutputPanel } from '@/components/task/OutputPanel';
import { ResultPanel } from '@/components/task/ResultPanel';
import { RunCheckActions, RunDockIdle, WorkspaceDock } from '@/components/task/WorkspaceDock';
import { SuccessPanel } from '@/components/task/SuccessPanel';
import { WorkspaceFrame, type WorkspaceChrome } from '@/components/task/WorkspaceFrame';
import { t } from '@/lib/i18n';
import { bankDisplayOrder, parseFillTemplate, substituteFillTemplate } from '@/lib/task/fill';
import { isStringRecord, useDraft } from '@/lib/task/draft';
import { gridWorldOf } from '@/lib/task/grid';
import { showsTurtleCanvas } from '@/lib/task/surface';
import { useTaskRunner } from '@/lib/task/use-task-runner';
import type { AttemptOutcome, FillTask } from '@/lib/task/types';

interface FillTaskViewProps {
  task: FillTask;
  /** Fired once per completed Check. Absent in plain practice — only a session records attempts. */
  onSubmitAttempt?: (outcome: AttemptOutcome) => void;
  hintsEnabled?: boolean;
  next?: NextTaskAction;
  chrome?: WorkspaceChrome;
  /** lib/task/draft.ts: keeps the unfinished answer while another task is open. */
  draftScope?: string;
}

export function FillTaskView({ task, onSubmitAttempt, hintsEnabled = true, next, chrome, draftScope }: FillTaskViewProps) {
  const [typed, setValues] = useDraft<Record<number, string>>(draftScope, task, {}, isStringRecord);
  // A word bank (lib/task/fill.ts): cards dragged into the gaps instead of typing. Kept as which card is in which gap.
  const bank = useMemo(
    () => (task.payload.bank ? bankDisplayOrder(task.payload.bank, task.id) : null),
    [task.payload.bank, task.id]
  );
  const [placement, setPlacement] = useDraft<BankPlacement>(
    bank ? draftScope : undefined,
    { id: `${task.id}:bank`, version: task.version },
    {},
    isBankPlacement
  );
  const values = bank ? placementValues(placement, bank) : typed;
  const world = gridWorldOf(task);
  const runnable = useMemo(() => ({ ...task, grid: world }), [task, world]);
  const { engine, busy, result, report, target, pendingInput, run, check, stop, submitInput, retryEngine } = useTaskRunner(runnable);

  const hintsUsedRef = useRef(0);
  const openedAtRef = useRef(0);
  const onSubmitAttemptRef = useRef(onSubmitAttempt);
  // What was actually submitted to Check, captured at click time — the
  // student can keep editing gaps while a check is in flight.
  const lastCheckedCodeRef = useRef('');

  useEffect(() => {
    openedAtRef.current = Date.now();
  }, []);
  useEffect(() => {
    onSubmitAttemptRef.current = onSubmitAttempt;
  }, [onSubmitAttempt]);

  useEffect(() => {
    if (!report) return;
    onSubmitAttemptRef.current?.({
      passed: report.passed,
      score: report.score,
      hintsUsed: hintsUsedRef.current,
      durationMs: Date.now() - openedAtRef.current,
      submittedAnswer: { code: lastCheckedCodeRef.current }
    });
  }, [report]);

  const parts = useMemo(() => parseFillTemplate(task.payload.template), [task.payload.template]);
  const code = substituteFillTemplate(task.payload.template, values);

  const notReady = engine !== 'ready';
  const disabled = notReady || busy;

  const retry = () => {
    lastCheckedCodeRef.current = code;
    check(code);
  };
  const showsOutput = (result?.stdout ?? '').length > 0 || pendingInput !== null;

  const hasVisual = Boolean(world) || showsTurtleCanvas(task, result?.drawing ?? []);

  return (
    <WorkspaceFrame
      task={task}
      chrome={chrome}
      hints={hintsEnabled ? task.hints : []}
      onRevealHint={() => (hintsUsedRef.current += 1)}
      reference={world && <GridCommands />}
      success={report?.passed ? <SuccessPanel next={next} /> : undefined}
      dock={
        <WorkspaceDock
          // A console task's result is its output, which needs room; a drawing's is the picture beside the code.
          tall={!hasVisual}
          scrollKey={result ?? undefined}
          actions={
            <RunCheckActions
              busy={busy}
              disabled={disabled}
              passed={report?.passed}
              onRun={() => run(code)}
              onStop={stop}
              onCheck={retry}
            />
          }
          next={report?.passed ? next : undefined}
        >
          {showsOutput ? (
            <OutputPanel stdout={result?.stdout ?? ''} pendingInput={pendingInput} onSubmitInput={submitInput} />
          ) : (
            !result && <RunDockIdle engine={engine} onRetry={retryEngine} />
          )}
          {world && result && !result.error && !result.timedOut && !report?.passed && (
            <GridRunNote run={result.grid} />
          )}
          {result && <ResultPanel result={result} report={report} code={code} onRetry={retry} />}
        </WorkspaceDock>
      }
    >
      <CodePane
        visual={
          hasVisual ? (
            <CodeVisual world={world} grid={result?.grid ?? null} drawing={result?.drawing ?? []} target={target} />
          ) : undefined
        }
      >
        {bank ? (
          <BankTemplate parts={parts} bank={bank} placement={placement} onChange={setPlacement} />
        ) : (
          // Same size and face as the editor, so a gap reads as part of the program.
          <div className="flex-1 overflow-auto whitespace-pre-wrap px-5 py-4 font-mono text-base leading-[2.1] text-ink">
            {parts.map((part, index) =>
              part.kind === 'text' ? (
                <span key={index}>{part.value}</span>
              ) : (
                <input
                  key={index}
                  type="text"
                  value={values[part.index] ?? ''}
                  onChange={(event) => {
                    setValues((previous) => ({ ...previous, [part.index]: event.target.value }));
                  }}
                  aria-label={t('fill.gapLabel', { n: part.index })}
                  size={Math.max(3, (values[part.index] ?? '').length || 3)}
                  className="mx-0.5 inline-block rounded-md border-[1.5px] border-dashed border-accent bg-accent-soft px-1.5 py-0.5 text-center font-mono text-base text-ink focus:border-solid focus:outline-none"
                />
              )
            )}
          </div>
        )}
      </CodePane>
    </WorkspaceFrame>
  );
}
