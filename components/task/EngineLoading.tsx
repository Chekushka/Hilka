'use client';

/**
 * The wait while Skulpt loads — several seconds on a classroom machine.
 * Without it the student sees a dead button and presses F5. The mark's two
 * forks light up in turn (docs/mockups, the brand screen): the same mark, no separate
 * spinner, and the words say it too. A wait that goes on past `SLOW_AFTER_MS`
 * offers to start over — a stalled connection never reports itself as failed.
 */
import { useEffect, useState } from 'react';
import { BrandMark } from '@/components/brand/BrandMark';
import { t } from '@/lib/i18n';

const SLOW_AFTER_MS = 20_000;

const retryClass = 'self-start rounded-xl border-2 border-accent px-4 py-2 text-sm font-bold text-accent';

export function EngineLoading({ onRetry }: { onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="flex flex-col gap-3">
      <span className="flex items-center gap-2 text-sm text-ink-muted" role="status">
        <BrandMark size={20} className="stroke-accent" loading />
        <span>
          {t('workspace.loadingEngine')}{' '}
          <span className="text-xs">{t(slow ? 'workspace.loadingSlow' : 'workspace.loadingHint')}</span>
        </span>
      </span>
      {slow && (
        <button type="button" onClick={onRetry} className={retryClass}>
          {t('workspace.engineRetry')}
        </button>
      )}
    </div>
  );
}

/** Python did not load, or died: a system failure, said as one, with the way to try again. */
export function EngineFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-3 text-sm" data-testid="engine-failed">
      <p className="text-ink">
        <span className="block font-semibold text-failure">{t('workspace.engineFailedTitle')}</span>
        {t('workspace.engineFailedNote')}
      </p>
      <button type="button" onClick={onRetry} className={retryClass}>
        {t('workspace.engineRetry')}
      </button>
    </div>
  );
}
