'use client';

/**
 * The three outcomes, none of which is punishment.
 *
 * Nothing here is red, nothing shakes, nothing says "Error" as a heading, and
 * failure never costs progress — there is always an obvious way to try again.
 * Meaning is carried by shape and wording as well as colour, because a class of
 * twenty-five contains someone who cannot separate red from green.
 *
 * Interpreter messages never reach the student: lib/errors/ rewrites them into
 * an explanation and a next step, with the student's own line shown inline.
 */
import { useEffect } from 'react';
import { useGatedCheck } from './CheckGate';
import { PassedNote, ResultFrame as Frame } from './ResultFrame';
import { humanize, humanizeStop, setUnmatchedReporter } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { notYetNote } from '@/lib/task/not-yet-note';
import type { CheckReport } from '@/lib/checker';
import type { RunResult } from '@/lib/runner';

interface ResultPanelProps {
  result: RunResult;
  report: CheckReport | null;
  code: string;
  onRetry: () => void;
}

/**
 * Installed once this panel is ever on screen — every task type that can run
 * Python renders one (CodeTaskView, FixTaskView, FillTaskView), so this is
 * the one place all of them cross. Re-registering on remount is harmless:
 * the reporter itself is stateless.
 */
function useUnmatchedErrorReporting() {
  useEffect(() => {
    setUnmatchedReporter((error) => {
      fetch('/api/errors/unmatched', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(error)
      }).catch(() => undefined);
    });
  }, []);
}

export function ResultPanel({ result, report, code, onRetry }: ResultPanelProps) {
  useUnmatchedErrorReporting();
  // "Try again" hands the task in again, so in a graded session it asks first, like Hand in.
  const retry = useGatedCheck(onRetry);

  if (result.timedOut || result.error) {
    const human = result.timedOut ? humanizeStop(result.stopReason) : humanize(result.error!, code);
    return (
      <Frame icon={result.timedOut ? '◷' : '◆'} title={human.title}>
        <p>{human.explanation}</p>
        {human.sourceLine && (
          <p className="mt-2 rounded-md bg-code-bg px-3 py-2 font-mono text-sm">
            {human.line !== null && (
              <span className="mr-3 text-ink-muted">{t('result.errorLine', { line: human.line })}</span>
            )}
            {human.sourceLine}
          </p>
        )}
        {human.hint && <p className="mt-2 text-ink-muted">{human.hint}</p>}
        {result.stopReason !== 'user' && (
          <button
            type="button"
            onClick={retry}
            className="mt-3 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-surface"
          >
            {t('workspace.tryAgain')}
          </button>
        )}
      </Frame>
    );
  }

  if (!report) {
    return null;
  }

  if (report.passed) {
    return <PassedNote />;
  }

  const failures = report.results.filter((check) => !check.passed);
  return (
    <Frame icon="○" title={t('result.notYet')}>
      <ul className="space-y-1">
        {failures.map((check, index) => (
          <li key={`${check.check.kind}-${index}`}>{check.message}</li>
        ))}
      </ul>
      <p className="mt-2 text-ink-muted">{t(`result.notYetNote.${notYetNote(failures.map((failure) => failure.check))}`)}</p>
    </Frame>
  );
}
