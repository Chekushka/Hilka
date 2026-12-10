import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { ApiTokensPanel } from '@/components/authoring/ApiTokensPanel';
import { getCurrentTeacher } from '@/lib/auth/current-teacher';
import { listApiTokens } from '@/lib/db/api-tokens';
import { t } from '@/lib/i18n';

/**
 * Personal access tokens for the MCP endpoint (docs/AI_CONTEXT.md, "MCP
 * Access"): what an assistant may do as this teacher, a token to give it, and
 * the tokens already given, each revocable.
 */
export const dynamic = 'force-dynamic';

export default async function TokensPage() {
  const teacher = await getCurrentTeacher();
  if (!teacher) redirect('/login');

  const head = await headers();
  const host = head.get('x-forwarded-host') ?? head.get('host') ?? '';
  const proto = head.get('x-forwarded-proto') ?? (host.startsWith('127.0.0.1') || host.startsWith('localhost') ? 'http' : 'https');

  return (
    <main className="mx-auto w-full max-w-3xl p-6">
      <Link href="/dashboard" className="text-sm text-accent">
        {t('dashboard.backToDashboard')}
      </Link>
      <h1 className="mt-2 text-xl font-semibold text-ink">{t('tokens.title')}</h1>
      <p className="mt-2 text-sm text-ink-muted">{t('tokens.intro')}</p>
      <p className="mt-2 text-sm text-ink-muted">{t('tokens.namesNote')}</p>
      <ApiTokensPanel tokens={await listApiTokens(teacher.id)} endpoint={`${proto}://${host}/api/mcp`} />
    </main>
  );
}
