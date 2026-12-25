'use client';

/**
 * The Check result for the task types where nothing runs — quiz, predict,
 * parsons. Same frame and wording as ResultPanel, minus the interpreter
 * errors those types cannot raise. A pass is only noted here; SuccessPanel
 * celebrates it in the task panel.
 *
 * In a session the server is the judge, so there is a wait to show too:
 * usually a blink, but as long as the connection is gone.
 */
import { DockIdle } from './WorkspaceDock';
import { PassedNote, ResultFrame } from './ResultFrame';
import { t } from '@/lib/i18n';
import type { Verdict } from '@/lib/task/judge';

export function CheckReportPanel({
  verdict,
  waiting,
  delayed
}: {
  /** Null before the first Check, and once the answer has changed since. */
  verdict: Verdict | null;
  waiting: boolean;
  delayed: boolean;
}) {
  if (waiting) {
    return (
      <div role="status" data-testid="answer-waiting" className="text-base text-ink">
        {delayed ? (
          <>
            <p className="font-semibold">{t('workspace.answerDelayedTitle')}</p>
            <p className="mt-1 text-ink-muted">{t('workspace.answerDelayedNote')}</p>
          </>
        ) : (
          <p className="text-ink-muted">{t('workspace.checking')}</p>
        )}
      </div>
    );
  }
  if (!verdict) return <DockIdle>{t('workspace.checkIdle')}</DockIdle>;
  if (verdict.passed) return <PassedNote />;
  return (
    <ResultFrame icon="○" title={t('result.notYet')}>
      <ul className="space-y-1">
        {verdict.messages.map((message, index) => (
          <li key={index}>{message}</li>
        ))}
      </ul>
      <p className="mt-2 text-ink-muted">{t('result.notYetNote.plain')}</p>
    </ResultFrame>
  );
}
