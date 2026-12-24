'use client';

/** Opens a closed lesson again for another day (lib/session/lifetime.ts): one made in advance, or closed too early. */
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { t } from '@/lib/i18n';

export function ReopenSessionButton({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function reopen() {
    setBusy(true);
    const response = await fetch(`/api/dashboard/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reopen' })
    }).catch(() => null);
    setBusy(false);
    setFailed(!response?.ok);
    if (response?.ok) router.refresh();
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button
        type="button"
        disabled={busy}
        onClick={() => void reopen()}
        className="rounded-lg border border-accent px-3 py-1.5 text-sm text-accent disabled:opacity-50"
      >
        {t('dashboard.reopenSession')}
      </button>
      <span className="text-sm text-ink-muted">{t('dashboard.reopenNote')}</span>
      {failed && (
        <p role="alert" className="text-sm text-attention">
          {t('dashboard.actionFailed')}
        </p>
      )}
    </div>
  );
}
