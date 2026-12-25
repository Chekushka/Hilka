'use client';

/**
 * A Check for the task types where nothing runs — quiz, predict, parsons.
 * In practice and in previews the browser judges the answer itself and the
 * verdict is instant. In a session the server does (lib/task/judge.ts): the
 * answer goes out through the room, which hands back `serverCheck` with the
 * wait and then the verdict, so a lost connection or a trip to the task list
 * in between changes nothing here.
 */
import { useEffect, useRef, useState } from 'react';
import type { Submission } from '@/lib/checker';
import { judgeAnswer, type AnswerTask, type Verdict } from './judge';
import type { AttemptOutcome } from './types';

/** Where the server's verdict on this task stands. Set by the page that sends the answer. */
export interface ServerCheck {
  /** An answer is on its way: it cannot be changed or handed in again. */
  waiting: boolean;
  /** It could not be sent yet, and will be once there is a connection. */
  delayed: boolean;
  /** The last answer's verdict, until the student changes something. */
  verdict: Verdict | null;
  onEdit: () => void;
}

export function useAnswerCheck(
  task: AnswerTask,
  { onSubmitAttempt, serverCheck }: { onSubmitAttempt?: (outcome: AttemptOutcome) => void; serverCheck?: ServerCheck }
) {
  const [ownVerdict, setOwnVerdict] = useState<Verdict | null>(null);
  const hintsUsedRef = useRef(0);
  const openedAtRef = useRef(0);
  useEffect(() => {
    openedAtRef.current = Date.now();
  }, []);

  return {
    verdict: serverCheck ? serverCheck.verdict : ownVerdict,
    waiting: serverCheck?.waiting ?? false,
    delayed: (serverCheck?.waiting && serverCheck.delayed) ?? false,
    onRevealHint: () => {
      hintsUsedRef.current += 1;
    },
    /** The answer changed, so the last verdict is no longer about it. */
    onEdit: () => (serverCheck ? serverCheck.onEdit() : setOwnVerdict(null)),
    check: (submission: Submission) => {
      if (serverCheck?.waiting) return;
      const submittedAnswer = { ...submission };
      const judged = serverCheck ? null : judgeAnswer(task, submittedAnswer);
      if (judged) setOwnVerdict(judged.verdict);
      onSubmitAttempt?.({
        ...(judged ? { passed: judged.verdict.passed } : {}),
        hintsUsed: hintsUsedRef.current,
        durationMs: Date.now() - openedAtRef.current,
        submittedAnswer
      });
    }
  };
}
