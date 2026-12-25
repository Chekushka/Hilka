'use client';

/**
 * Same screen as `code` (CodeTaskView) — the only difference is what the
 * editor starts with: `payload.broken` instead of `payload.starter`. Kept as
 * its own file rather than a shared component, same as quiz/predict's
 * near-identical result panels — one file per task type
 * (docs/AI_CONTEXT.md, "Every task type implements one shared component
 * interface").
 */
import { useEffect, useMemo, useRef } from 'react';
import { CodeEditor } from '@/components/editor/CodeEditor';
import { GridCommands, GridRunNote } from '@/components/canvas/GridView';
import { CodePane, CodeVisual } from '@/components/task/CodePane';
import { FileDelivery } from '@/components/task/FileDelivery';
import type { NextTaskAction } from '@/components/task/NextTaskButton';
import { OutputPanel } from '@/components/task/OutputPanel';
import { ResultPanel } from '@/components/task/ResultPanel';
import { RunCheckActions, RunDockIdle, WorkspaceDock } from '@/components/task/WorkspaceDock';
import { SuccessPanel } from '@/components/task/SuccessPanel';
import { WorkspaceFrame, type WorkspaceChrome } from '@/components/task/WorkspaceFrame';
import { t } from '@/lib/i18n';
import { NO_ACTIVITY, recordChange, type EditorActivity } from '@/lib/task/activity';
import { isString, useDraft, useHydrated } from '@/lib/task/draft';
import { gridWorldOf } from '@/lib/task/grid';
import { showsTurtleCanvas } from '@/lib/task/surface';
import { useTaskRunner } from '@/lib/task/use-task-runner';
import type { AttemptOutcome, FixTask } from '@/lib/task/types';

interface FixTaskViewProps {
  task: FixTask;
  /** Fired once per completed Check. Absent in plain practice — only a session records attempts. */
  onSubmitAttempt?: (outcome: AttemptOutcome) => void;
  hintsEnabled?: boolean;
  next?: NextTaskAction;
  chrome?: WorkspaceChrome;
  /** lib/task/draft.ts: keeps the unfinished answer while another task is open. */
  draftScope?: string;
  /** Refuse code pasted from outside the editor (lib/task/paste-guard.ts). */
  blockPaste?: boolean;
}

export function FixTaskView({
  task,
  onSubmitAttempt,
  hintsEnabled = true,
  next,
  chrome,
  draftScope,
  blockPaste = false
}: FixTaskViewProps) {
  // File delivery: the code arrives by upload, not typing — nothing to run until it does.
  const fileSpec = task.payload.delivery === 'file' ? task.payload.file : undefined;
  // A file task's code is the uploaded file, never a draft.
  const [code, setCode] = useDraft(fileSpec ? undefined : draftScope, task, fileSpec ? '' : task.payload.broken, isString);
  const hydrated = useHydrated();
  const world = gridWorldOf(task);
  const runnable = useMemo(() => ({ ...task, grid: world }), [task, world]);
  const { engine, busy, result, report, target, pendingInput, run, check, stop, submitInput, parse, retryEngine } = useTaskRunner(runnable);

  const hintsUsedRef = useRef(0);
  const openedAtRef = useRef(0);
  // Paste and edit counts since the task opened (lib/task/activity.ts); the server keeps them for homework only.
  const activityRef = useRef<EditorActivity>(NO_ACTIVITY);
  const onSubmitAttemptRef = useRef(onSubmitAttempt);
  // What was actually submitted to Check, captured at click time rather than
  // read from `code` inside the effect below — the student can keep typing
  // while a check is in flight, and the attempt must record what was tested.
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
      submittedAnswer: { code: lastCheckedCodeRef.current },
      activity: activityRef.current
    });
  }, [report]);

  const notReady = engine !== 'ready';
  const disabled = notReady || busy || (fileSpec !== undefined && code.length === 0);

  const retry = () => {
    lastCheckedCodeRef.current = code;
    check(code);
  };
  const showsOutput =
    task.payload.surface === 'console' || (result?.stdout ?? '').length > 0 || pendingInput !== null;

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
          {showsOutput && !notReady ? (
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
        before={
          fileSpec && (
            <FileDelivery
              taskId={task.id}
              version={task.version}
              spec={fileSpec}
              prompt={task.payload.prompt}
              starterCode={task.payload.broken}
              onAccepted={setCode}
              parse={parse}
              disabled={notReady || busy}
            />
          )
        }
        visual={
          hasVisual ? (
            <CodeVisual world={world} grid={result?.grid ?? null} drawing={result?.drawing ?? []} target={target} />
          ) : undefined
        }
      >
        {(!fileSpec || code.length > 0) && (
          // Read-only in file mode: what gets checked must be exactly the file
          // the student sent, so edits go through IDLE and a new upload.
          <CodeEditor
            // CodeMirror owns its document after mount; a new upload remounts it.
            // A server-rendered task remounts once after hydration, picking up the draft.
            key={fileSpec ? code : hydrated ? 'client' : 'server'}
            value={code}
            onChange={setCode}
            onActivity={(change) => (activityRef.current = recordChange(activityRef.current, change))}
            blockPaste={blockPaste}
            errorLine={result?.error?.line ?? null}
            inputLine={pendingInput?.line ?? null}
            readOnly={fileSpec !== undefined}
            ariaLabel={t('workspace.editorLabel')}
            variant="fill"
          />
        )}
      </CodePane>
    </WorkspaceFrame>
  );
}
