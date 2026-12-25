'use client';

/**
 * A single/multiple-choice quiz. Nothing executes, so — same as parsons —
 * Check judges the selected options directly, no runner involved: here in
 * practice, on the server in a session (lib/task/use-answer-check.ts).
 */
import { CheckReportPanel } from '@/components/task/CheckReportPanel';
import type { NextTaskAction } from '@/components/task/NextTaskButton';
import { CheckAction, WorkspaceDock } from '@/components/task/WorkspaceDock';
import { SuccessPanel } from '@/components/task/SuccessPanel';
import { WorkspaceFrame, type WorkspaceChrome } from '@/components/task/WorkspaceFrame';
import { t } from '@/lib/i18n';
import { isNumberList, useDraft } from '@/lib/task/draft';
import type { AttemptOutcome, QuizTask } from '@/lib/task/types';
import { useAnswerCheck, type ServerCheck } from '@/lib/task/use-answer-check';

interface QuizTaskViewProps {
  task: QuizTask;
  onSubmitAttempt?: (outcome: AttemptOutcome) => void;
  hintsEnabled?: boolean;
  next?: NextTaskAction;
  chrome?: WorkspaceChrome;
  /** lib/task/draft.ts: keeps the unfinished answer while another task is open. */
  draftScope?: string;
  /** Set in a session, where the server is the judge (lib/task/use-answer-check.ts). */
  serverCheck?: ServerCheck;
}

export function QuizTaskView({ task, onSubmitAttempt, hintsEnabled = true, next, chrome, draftScope, serverCheck }: QuizTaskViewProps) {
  const [selected, setSelected] = useDraft<number[]>(draftScope, task, [], isNumberList);
  const { verdict, waiting, delayed, onRevealHint, onEdit, check } = useAnswerCheck(task, { onSubmitAttempt, serverCheck });

  function toggle(index: number) {
    onEdit();
    if (task.payload.multiple) {
      setSelected((previous) =>
        previous.includes(index) ? previous.filter((i) => i !== index) : [...previous, index].sort((a, b) => a - b)
      );
    } else {
      setSelected([index]);
    }
  }

  return (
    <WorkspaceFrame
      task={task}
      chrome={chrome}
      hints={hintsEnabled ? task.hints : []}
      onRevealHint={onRevealHint}
      success={verdict?.passed ? <SuccessPanel next={next} /> : undefined}
      dock={
        <WorkspaceDock
          scrollKey={verdict ?? (waiting || undefined)}
          actions={
            <CheckAction
              disabled={selected.length === 0}
              busy={waiting}
              passed={verdict?.passed}
              onCheck={() => check({ choiceIndices: selected })}
            />
          }
          next={verdict?.passed ? next : undefined}
        >
          <CheckReportPanel verdict={verdict} waiting={waiting} delayed={delayed} />
        </WorkspaceDock>
      }
    >
      <div className="px-6 py-6 lg:px-8">
        <fieldset disabled={waiting} className="flex flex-col gap-3">
          <legend className="mb-3 text-sm text-ink-muted">
            {task.payload.multiple ? t('workspace.quizMultiple') : t('workspace.quizSingle')}
          </legend>
          {task.payload.options.map((option, index) => {
            const checked = selected.includes(index);
            return (
              <label
                key={index}
                className={`flex cursor-pointer items-center gap-4 rounded-xl border-[1.5px] px-4 py-3.5 text-base text-ink ${
                  checked ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-accent'
                }`}
              >
                <input
                  type={task.payload.multiple ? 'checkbox' : 'radio'}
                  name="quiz-option"
                  checked={checked}
                  onChange={() => toggle(index)}
                  className="h-5 w-5 flex-none accent-accent"
                />
                <span>{option}</span>
              </label>
            );
          })}
        </fieldset>
      </div>
    </WorkspaceFrame>
  );
}
