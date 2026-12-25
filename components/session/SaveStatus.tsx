'use client';

/**
 * Says so when a handed-in answer has not reached the server yet
 * (lib/session/outbox.ts). Silent while things work: the first failure to send
 * is what brings it up, and it goes away by itself once everything is stored.
 * Over the page, not in it, because a Check can happen on any of the room's screens
 * and each lays itself out differently; at the top, where the app bar is empty.
 * On a narrow screen nothing up there is empty, so it takes a place of its own
 * above the page instead of covering the way back to the task list.
 */
import { t } from '@/lib/i18n';
import { outboxFor, useOutboxState } from '@/lib/session/use-attempt-outbox';

export function SaveStatus({ code }: { code: string }) {
  const { failing, sending, rejected } = useOutboxState(code);
  const lost = rejected.length > 0;
  return (
    <div role="status" className="pointer-events-none sticky top-0 z-50 flex justify-center px-3 lg:fixed lg:inset-x-0 lg:top-2">
      {(failing || lost) && (
        <div
          data-testid="save-status"
          className="pointer-events-auto max-lg:my-2 flex max-w-xl items-center gap-3 rounded-xl border-2 border-failure bg-surface px-3 py-2 text-sm text-ink shadow-lg"
        >
          <p className="min-w-0 flex-1">
            <span className="block font-semibold text-failure">
              <span aria-hidden="true">! </span>
              {t(failing ? 'session.unsentTitle' : 'session.rejectedTitle')}
            </span>
            {t(failing ? 'session.unsentNote' : 'session.rejectedNote')}
          </p>
          <button
            type="button"
            disabled={failing && sending}
            onClick={() => (failing ? void outboxFor(code).flush() : outboxFor(code).dismissRejected())}
            className="flex-none rounded-lg border border-accent px-3 py-1.5 font-semibold text-accent disabled:opacity-60"
          >
            {failing ? t(sending ? 'session.unsentSending' : 'session.unsentRetry') : t('session.rejectedDismiss')}
          </button>
        </div>
      )}
    </div>
  );
}
