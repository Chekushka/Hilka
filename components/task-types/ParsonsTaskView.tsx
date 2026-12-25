'use client';

/**
 * A Parsons puzzle: assemble a program from lines given out of order,
 * distractors mixed in. Nothing executes and nothing can raise a syntax
 * error (docs/TASK_SCHEMA.md) — Check judges the assembled order directly, no
 * runner involved: here in practice, on the server in a session
 * (lib/task/use-answer-check.ts). Lines are numbered by the bank
 * (lib/task/parsons.ts, `parsonsBank`), which says nothing about their place.
 *
 * `indentMode: 'given'` shows each line's indent for context, fixed, not
 * graded. `'chosen'` (lib/task/types.ts) hides it — every line starts flat
 * and the student sets its indent with the Indent/Outdent buttons on each
 * answer row, graded by `order_equals`'s `checkIndent`/`indents`.
 *
 * Reordering works by drag (@dnd-kit, pointer + keyboard sensors) and by the
 * add/remove buttons alone, so a student who cannot or does not want to drag
 * still has a complete keyboard path: remove and re-add in the right order.
 */
import { useMemo, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { isNumberList, useDraft } from '@/lib/task/draft';
import { CheckReportPanel } from '@/components/task/CheckReportPanel';
import type { NextTaskAction } from '@/components/task/NextTaskButton';
import { CheckAction, WorkspaceDock } from '@/components/task/WorkspaceDock';
import { SuccessPanel } from '@/components/task/SuccessPanel';
import { WorkspaceFrame, type WorkspaceChrome } from '@/components/task/WorkspaceFrame';
import { t } from '@/lib/i18n';
import { parsonsBank, type ParsonsBankItem } from '@/lib/task/parsons';
import type { AttemptOutcome, ParsonsTask } from '@/lib/task/types';
import { useAnswerCheck, type ServerCheck } from '@/lib/task/use-answer-check';

interface ParsonsTaskViewProps {
  task: ParsonsTask;
  onSubmitAttempt?: (outcome: AttemptOutcome) => void;
  hintsEnabled?: boolean;
  next?: NextTaskAction;
  chrome?: WorkspaceChrome;
  /** lib/task/draft.ts: keeps the unfinished answer while another task is open. */
  draftScope?: string;
  /** Set in a session, where the server is the judge (lib/task/use-answer-check.ts). */
  serverCheck?: ServerCheck;
}

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** One step of indentation, drawn as a guide line — the shape of the block, not a count of spaces. */
function IndentGuides({ level }: { level: number }) {
  return (
    <>
      {Array.from({ length: level }, (_, i) => (
        <span key={i} aria-hidden="true" className="w-6 flex-none self-stretch border-l-2 border-dashed border-line" />
      ))}
    </>
  );
}

const lineClass = 'whitespace-pre font-mono text-base text-ink';

function BankRow({ item, onAdd }: { item: ParsonsBankItem; onAdd: () => void }) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-lg border-[1.5px] border-line bg-surface px-4 py-2.5 hover:border-accent">
      <span className={`min-w-0 overflow-x-auto ${lineClass}`}>{item.text}</span>
      <button
        type="button"
        onClick={onAdd}
        className="flex-none rounded-md px-2 py-1 text-sm font-medium text-accent hover:bg-accent-soft"
      >
        {t('parsons.add')}
      </button>
    </li>
  );
}

function AnswerRow({
  item,
  indent,
  onRemove,
  onIndentChange
}: {
  item: ParsonsBankItem;
  indent: number;
  onRemove: () => void;
  /** Present only in `indentMode: 'chosen'` — absent means indent is fixed, per `'given'`. */
  onIndentChange?: (delta: number) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.bankIndex
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition
  };
  // Lifted while dragged: the one raised shadow, so the block feels picked up.
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`relative flex flex-wrap items-stretch gap-2 rounded-lg border-[1.5px] bg-surface py-2 pl-2 pr-3 ${
        isDragging ? 'z-10 border-accent shadow-[var(--shadow-raised)]' : 'border-line hover:border-accent'
      }`}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={t('parsons.dragHandle')}
        // touch-none: on a touch screen the finger drags the line instead of scrolling the page.
        className={`flex-none touch-none rounded-md px-2 text-xl leading-none text-ink-muted hover:bg-accent-soft ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        ⠿
      </button>
      <IndentGuides level={indent} />
      <span className={`min-w-0 flex-1 self-center overflow-x-auto ${lineClass}`}>{item.text}</span>
      <span className="ml-auto flex flex-none items-center gap-2">
        {onIndentChange && (
          <span className="flex items-center gap-1 text-xs text-ink-muted">
            <button
              type="button"
              onClick={() => onIndentChange(-1)}
              disabled={indent === 0}
              aria-label={t('parsons.indentOut')}
              className="rounded-md border border-line px-2 py-1 text-sm text-ink hover:border-accent disabled:opacity-30"
            >
              ←
            </button>
            <span aria-live="polite" className="min-w-[6.5rem] text-center">
              {t('parsons.indentLabel', { level: indent })}
            </span>
            <button
              type="button"
              onClick={() => onIndentChange(1)}
              aria-label={t('parsons.indentIn')}
              className="rounded-md border border-line px-2 py-1 text-sm text-ink hover:border-accent"
            >
              →
            </button>
          </span>
        )}
        <button
          type="button"
          onClick={onRemove}
          className="rounded-md px-2 py-1 text-sm font-medium text-accent hover:bg-accent-soft"
        >
          {t('parsons.remove')}
        </button>
      </span>
    </li>
  );
}

const isIndentRecord = (value: unknown): value is Record<number, number> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((indent) => Number.isInteger(indent) && indent >= 0);

export function ParsonsTaskView({ task, onSubmitAttempt, hintsEnabled = true, next, chrome, draftScope, serverCheck }: ParsonsTaskViewProps) {
  const isChosen = task.payload.indentMode === 'chosen';
  const pool = useMemo(() => parsonsBank(task.payload), [task.payload]);
  const byIndex = useMemo(() => new Map(pool.map((item) => [item.bankIndex, item])), [pool]);

  // The bank keeps one shuffle for the visit; what is in the answer is the draft (lib/task/draft.ts).
  const [bankOrder] = useState<number[]>(() => shuffled(pool.map((item) => item.bankIndex)));
  const [answer, setAnswer] = useDraft<number[]>(
    draftScope,
    // `:bank` — drafts from before the bank had numbers of its own meant other lines.
    { id: `${task.id}:bank`, version: task.version },
    [],
    (value): value is number[] =>
      isNumberList(value) && new Set(value).size === value.length && value.every((index) => byIndex.has(index))
  );
  const bank = bankOrder.filter((bankIndex) => !answer.includes(bankIndex));
  // 'chosen' only — every line starts flat; the student sets each one's
  // indent, which is the whole thing being graded. Unset entries read as 0.
  const [chosenIndents, setChosenIndents] = useDraft<Record<number, number>>(
    draftScope,
    // Kept beside the order, under its own key.
    { id: `${task.id}:bank-indents`, version: task.version },
    {},
    isIndentRecord
  );
  const { verdict, waiting, delayed, onRevealHint, onEdit, check } = useAnswerCheck(task, { onSubmitAttempt, serverCheck });

  function indentOf(bankIndex: number): number {
    return isChosen ? (chosenIndents[bankIndex] ?? 0) : (byIndex.get(bankIndex)?.indent ?? 0);
  }

  function changeIndent(bankIndex: number, delta: number) {
    onEdit();
    setChosenIndents((previous) => ({
      ...previous,
      [bankIndex]: Math.max(0, (previous[bankIndex] ?? 0) + delta)
    }));
  }

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  function addToAnswer(bankIndex: number) {
    onEdit();
    setAnswer((previous) => [...previous, bankIndex]);
  }

  function removeFromAnswer(bankIndex: number) {
    onEdit();
    setAnswer((previous) => previous.filter((i) => i !== bankIndex));
    // Re-adding starts flat again, same as its first placement.
    setChosenIndents((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => Number(key) !== bankIndex))
    );
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    onEdit();
    setAnswer((previous) => {
      const from = previous.indexOf(Number(active.id));
      const to = previous.indexOf(Number(over.id));
      if (from === -1 || to === -1) return previous;
      return arrayMove(previous, from, to);
    });
  }

  function handIn() {
    check({ orderedLines: answer.map((bankIndex) => ({ index: bankIndex, indent: indentOf(bankIndex) })) });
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
            <CheckAction disabled={answer.length === 0} busy={waiting} passed={verdict?.passed} onCheck={handIn} />
          }
          next={verdict?.passed ? next : undefined}
        >
          <CheckReportPanel verdict={verdict} waiting={waiting} delayed={delayed} />
        </WorkspaceDock>
      }
    >
      <fieldset disabled={waiting} aria-label={t('workspace.work.parsons')} className="flex min-w-0 flex-col gap-6 px-6 py-6 lg:px-8">
        <section aria-labelledby="parsons-bank-title">
          <h2 id="parsons-bank-title" className="text-sm font-semibold text-ink-muted">
            {t('parsons.bankTitle')}
          </h2>
          <ul className="mt-2 flex flex-col gap-2">
            {bank.length === 0 && <li className="text-sm text-ink-muted">{t('parsons.bankEmpty')}</li>}
            {bank.map((bankIndex) => {
              const item = byIndex.get(bankIndex);
              return item ? <BankRow key={bankIndex} item={item} onAdd={() => addToAnswer(bankIndex)} /> : null;
            })}
          </ul>
        </section>

        <section aria-labelledby="parsons-answer-title">
          <h2 id="parsons-answer-title" className="text-sm font-semibold text-ink-muted">
            {t('parsons.answerTitle')}
          </h2>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={answer} disabled={waiting} strategy={verticalListSortingStrategy}>
              <ul className="mt-2 flex min-h-[4.5rem] flex-col gap-2 rounded-xl border-2 border-dashed border-line bg-code-bg p-2.5">
                {answer.length === 0 && (
                  <li className="flex flex-1 items-center justify-center px-2 py-3 text-sm text-ink-muted">
                    {t('parsons.answerEmpty')}
                  </li>
                )}
                {answer.map((bankIndex) => {
                  const item = byIndex.get(bankIndex);
                  return item ? (
                    <AnswerRow
                      key={bankIndex}
                      item={item}
                      indent={indentOf(bankIndex)}
                      onRemove={() => removeFromAnswer(bankIndex)}
                      onIndentChange={isChosen ? (delta) => changeIndent(bankIndex, delta) : undefined}
                    />
                  ) : null;
                })}
              </ul>
            </SortableContext>
          </DndContext>
        </section>
      </fieldset>
    </WorkspaceFrame>
  );
}
