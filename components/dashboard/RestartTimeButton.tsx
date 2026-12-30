'use client';

/**
 * Gives one student their whole time again (lib/session/time-limit.ts): their
 * computer died, or someone opened a task under their name. Asks first; what
 * they handed in stays.
 */
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { t } from '@/lib/i18n';

export function RestartTimeButton({ sessionId, studentId, studentName }: { sessionId: string; studentId: string; studentName: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function restart() {
    if (!window.confirm(t('studentCard.timeRestartConfirm', { name: studentName }))) return;
    setBusy(true);
    setError(false);
    const response = await fetch(`/api/dashboard/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'restart-time', studentId })
    }).catch(() => null);
    setBusy(false);
    if (!response?.ok) {
      setError(true);
      return;
    }
    router.refresh();
  }

  return (
    <>
      <button
        type="button"
        onClick={restart}
        disabled={busy}
        className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink hover:border-accent disabled:opacity-50"
      >
        {t('studentCard.timeRestart')}
      </button>
      {error && <span className="text-sm text-attention">{t('dashboard.actionFailed')}</span>}
    </>
  );
}
