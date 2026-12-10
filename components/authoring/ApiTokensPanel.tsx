'use client';

/**
 * Minting and revoking the teacher's personal access tokens (app/(teacher)/tokens).
 * A new token is shown once, with the `claude mcp add` command that uses it;
 * after a reload it is gone for good — only its first characters stay in the list.
 */
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ApiTokenSummary } from '@/lib/auth/api-token';
import { formatDate } from '@/lib/dashboard/time';
import { t } from '@/lib/i18n';

interface Props {
  tokens: ApiTokenSummary[];
  /** This site's MCP endpoint, for the command. */
  endpoint: string;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="rounded-md border border-line px-2 py-1 text-xs text-ink"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true));
      }}
    >
      {copied ? t('tokens.copied') : t('tokens.copy')}
    </button>
  );
}

export function ApiTokensPanel({ tokens, endpoint }: Props) {
  const router = useRouter();
  const [name, setName] = useState(t('tokens.nameDefault'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      const result = (await response.json().catch(() => null)) as { token?: string; error?: string } | null;
      if (!response.ok || !result?.token) {
        setError(
          result?.error === 'too_many_tokens'
            ? t('tokens.errorTooMany')
            : result?.error === 'invalid_name'
              ? t('tokens.errorName')
              : t('tokens.errorGeneric')
        );
        return;
      }
      setCreated(result.token);
      router.refresh();
    } catch {
      setError(t('tokens.errorGeneric'));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(token: ApiTokenSummary) {
    if (!window.confirm(t('tokens.revokeConfirm', { name: token.name }))) return;
    const response = await fetch(`/api/tokens/${token.id}`, { method: 'DELETE' }).catch(() => null);
    if (!response?.ok) {
      setError(t('tokens.errorGeneric'));
      return;
    }
    router.refresh();
  }

  const command = created ? `claude mcp add --transport http hilka ${endpoint} --header "Authorization: Bearer ${created}"` : '';

  return (
    <div className="mt-6 space-y-6">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className="flex flex-col gap-1 text-sm text-ink">
          {t('tokens.nameLabel')}
          <input
            id="tokenName"
            value={name}
            maxLength={60}
            onChange={(event) => setName(event.target.value)}
            className="rounded-md border border-line bg-surface px-3 py-1.5 text-ink"
          />
        </label>
        <button
          type="submit"
          disabled={busy || name.trim().length === 0}
          className="rounded-md bg-accent px-3 py-1.5 text-sm text-surface disabled:opacity-50"
        >
          {busy ? t('tokens.creating') : t('tokens.create')}
        </button>
        {error && <p className="w-full text-sm text-attention">{error}</p>}
      </form>

      {created && (
        <section className="rounded-lg border border-accent bg-accent-soft p-4" data-testid="new-token">
          <h2 className="font-semibold text-ink">{t('tokens.createdTitle')}</h2>
          <p className="mt-1 text-sm text-ink">{t('tokens.createdOnce')}</p>
          <div className="mt-3 flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1 font-mono text-sm text-ink" data-testid="token-value">
              {created}
            </code>
            <CopyButton text={created} />
          </div>
          <p className="mt-3 text-sm text-ink">{t('tokens.commandLabel')}</p>
          <div className="mt-1 flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1 font-mono text-xs text-ink">{command}</code>
            <CopyButton text={command} />
          </div>
        </section>
      )}

      <section>
        <h2 className="text-sm font-semibold text-ink-muted">{t('tokens.listTitle')}</h2>
        {tokens.length === 0 ? (
          <p className="mt-1 text-sm text-ink-muted">{t('tokens.empty')}</p>
        ) : (
          <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-surface">
            {tokens.map((token) => (
              <li key={token.id} className="flex flex-wrap items-center justify-between gap-2 p-3" data-token-id={token.id}>
                <div className="min-w-0">
                  <p className="text-ink">
                    {token.name} <span className="font-mono text-xs text-ink-muted">{token.prefix}…</span>
                  </p>
                  <p className="text-xs text-ink-muted">
                    {t('tokens.created', { date: formatDate(token.createdAt) })} ·{' '}
                    {token.lastUsedAt ? t('tokens.lastUsed', { date: formatDate(token.lastUsedAt) }) : t('tokens.neverUsed')}
                    {token.revokedAt && <> · {t('tokens.revoked', { date: formatDate(token.revokedAt) })}</>}
                  </p>
                </div>
                {!token.revokedAt && (
                  <button type="button" className="text-sm text-attention" onClick={() => void revoke(token)}>
                    {t('tokens.revoke')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
