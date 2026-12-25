'use client';

/**
 * "What does this print?" — the student reads a fixed snippet and answers
 * either by typing the predicted output (`answerMode: 'text'`) or by
 * picking one of `payload.options` (`answerMode: 'choice'`, graded like
 * quiz's single-answer mode). Like quiz, nothing executes for the student
 * either way: Check judges the submitted text or index directly, no runner
 * involved — here in practice, on the server in a session
 * (lib/task/use-answer-check.ts). `payload.code` already ran
 * once, at publish time, to confirm the checks' expected value — or chosen
 * option — actually matches its real output (lib/task/types.ts).
 */
import { useGatedCheck } from '@/components/task/CheckGate';
import { CheckReportPanel } from '@/components/task/CheckReportPanel';
import type { NextTaskAction } from '@/components/task/NextTaskButton';
import { CheckAction, WorkspaceDock } from '@/components/task/WorkspaceDock';
import { SuccessPanel } from '@/components/task/SuccessPanel';
import { WorkspaceFrame, type WorkspaceChrome } from '@/components/task/WorkspaceFrame';
import { t } from '@/lib/i18n';
import { useDraft } from '@/lib/task/draft';
import type { AttemptOutcome, PredictTask } from '@/lib/task/types';
import { useAnswerCheck, type ServerCheck } from '@/lib/task/use-answer-check';

interface PredictDraft {
  text: string;
  selected: number | null;
}

const isPredictDraft = (value: unknown): value is PredictDraft =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as PredictDraft).text === 'string' &&
  ((value as PredictDraft).selected === null || Number.isInteger((value as PredictDraft).selected));

interface PredictTaskViewProps {
  task: PredictTask;
  onSubmitAttempt?: (outcome: AttemptOutcome) => void;
  hintsEnabled?: boolean;
  next?: NextTaskAction;
  chrome?: WorkspaceChrome;
  /** lib/task/draft.ts: keeps the unfinished answer while another task is open. */
  draftScope?: string;
  /** Set in a session, where the server is the judge (lib/task/use-answer-check.ts). */
  serverCheck?: ServerCheck;
}

export function PredictTaskView({ task, onSubmitAttempt, hintsEnabled = true, next, chrome, draftScope, serverCheck }: PredictTaskViewProps) {
  const isChoice = task.payload.answerMode === 'choice';
  const [answer, setAnswer] = useDraft<PredictDraft>(draftScope, task, { text: '', selected: null }, isPredictDraft);
  const { text, selected } = answer;
  const setText = (next: string) => setAnswer((previous) => ({ ...previous, text: next }));
  const setSelected = (next: number) => setAnswer((previous) => ({ ...previous, selected: next }));
  const { verdict, waiting, delayed, onRevealHint, onEdit, check } = useAnswerCheck(task, { onSubmitAttempt, serverCheck });

  const ready = !waiting && (isChoice ? selected !== null : text.trim().length > 0);
  const handIn = () => check(isChoice ? { choiceIndices: selected === null ? [] : [selected] } : { text });
  // Enter hands in just as the button does, so it asks first where the button asks.
  const handInByKey = useGatedCheck(handIn);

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
          actions={<CheckAction disabled={!ready} busy={waiting} passed={verdict?.passed} onCheck={handIn} />}
          next={verdict?.passed ? next : undefined}
        >
          <CheckReportPanel verdict={verdict} waiting={waiting} delayed={delayed} />
        </WorkspaceDock>
      }
    >
      <div className="flex-none border-b border-line bg-code-bg px-5 py-4">
        <p className="mb-2 text-xs font-medium text-ink-muted">{t('workspace.readOnlyCode')}</p>
        <pre className="overflow-x-auto font-mono text-base leading-[1.7] text-ink">{task.payload.code}</pre>
      </div>

      <div className="px-6 py-6 lg:px-8">
        {isChoice ? (
          <fieldset disabled={waiting} className="flex flex-col gap-3">
            <legend className="mb-3 text-base font-semibold text-ink">{t('predict.answerLabel')}</legend>
            {(task.payload.options ?? []).map((option, index) => (
              <label
                key={index}
                className={`flex cursor-pointer items-center gap-4 rounded-xl border-[1.5px] px-4 py-3 text-ink ${
                  selected === index ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-accent'
                }`}
              >
                <input
                  type="radio"
                  name="predict-option"
                  checked={selected === index}
                  onChange={() => {
                    onEdit();
                    setSelected(index);
                  }}
                  className="h-5 w-5 flex-none accent-accent"
                />
                {/* Output is what the program printed — the code face, same as the output panel. */}
                <span className="whitespace-pre-wrap font-mono text-base">{option}</span>
              </label>
            ))}
          </fieldset>
        ) : (
          <div className="flex flex-col gap-2">
            <label className="text-base font-semibold text-ink" htmlFor="predict-answer">
              {t('predict.answerLabel')}
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                id="predict-answer"
                value={text}
                readOnly={waiting}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  onEdit();
                  setText(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || !ready) return;
                  // Or the same key press would go on to the question it opens and answer it.
                  event.preventDefault();
                  handInByKey();
                }}
                className="w-full max-w-md rounded-lg border-[1.5px] border-line bg-surface px-4 py-3 font-mono text-base text-ink focus:border-accent focus:outline-none"
              />
              <span className="text-sm text-ink-muted">{t('workspace.predictEnter')}</span>
            </div>
          </div>
        )}
      </div>
    </WorkspaceFrame>
  );
}
