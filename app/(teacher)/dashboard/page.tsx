import Link from 'next/link';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { DeleteSessionButton } from '@/components/dashboard/DeleteSessionButton';
import { getCurrentTeacher } from '@/lib/auth/current-teacher';
import {
  CLASS_SORTS,
  CLASS_SORT_COOKIE_NAME,
  OVERVIEW_SESSION_LIMIT,
  parseClassSort,
  sortClasses,
  type ClassSort
} from '@/lib/dashboard/class-order';
import { listClassesForTeacher, type TeacherClassSummary } from '@/lib/db/classes';
import { formatDay } from '@/lib/dashboard/time';
import { t } from '@/lib/i18n';

/**
 * Class overview (docs/TASKS.md, "Results dashboard"). Session and task
 * creation are separate flows linked from here; class creation and roster
 * editing (docs/TASKS.md, "Class + roster management") happen on this
 * page's own /classes/new and /classes/[id].
 *
 * With several classes, a row of links at the top goes to one class
 * (`?class=<id>`), which then shows all its sessions; the overview shows each
 * class's newest few (lib/dashboard/class-order.ts).
 * The order of the classes is the teacher's choice, kept in a cookie by
 * POST /api/dashboard/class-sort.
 */
export const dynamic = 'force-dynamic';

const SORT_LABEL_KEYS: Record<ClassSort, string> = {
  grade: 'dashboard.classSortGrade',
  name: 'dashboard.classSortName',
  recent: 'dashboard.classSortRecent'
};

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ class?: string }> }) {
  const teacher = await getCurrentTeacher();
  if (!teacher) {
    redirect('/login');
  }

  const sort = parseClassSort((await cookies()).get(CLASS_SORT_COOKIE_NAME)?.value);
  const classes = sortClasses(await listClassesForTeacher(teacher.id), sort);
  const requested = (await searchParams).class;
  // A class that is gone or not this teacher's shows the overview instead.
  const selected = classes.find((klass) => klass.id === requested) ?? null;
  const shown = selected ? [selected] : classes;

  return (
    <main className="mx-auto max-w-3xl p-6">
      {/* Sessions, tasks and lessons are in the app bar (app/(teacher)/layout.tsx). */}
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-ink">{t('dashboard.title')}</h1>
        <Link href="/classes/new" className="rounded-md border border-accent px-3 py-1.5 text-sm text-accent">
          {t('classForm.newClass')}
        </Link>
      </div>

      <p className="mt-2 text-sm text-ink-muted">
        {t('dashboard.schoolComputersHint')}{' '}
        <Link href="/school" className="text-accent">
          {t('dashboard.schoolComputersLink')}
        </Link>
      </p>
      <p className="mt-1 text-sm text-ink-muted">
        {t('dashboard.claudeAccessHint')}{' '}
        <Link href="/tokens" className="text-accent">
          {t('dashboard.claudeAccessLink')}
        </Link>
      </p>

      {classes.length > 1 && (
        <div className="mt-5 space-y-3">
          <nav aria-label={t('dashboard.classNavLabel')} className="flex flex-wrap gap-2">
            <ClassChip href="/dashboard" current={selected === null}>
              {t('dashboard.allClasses')}
            </ClassChip>
            {classes.map((klass) => (
              <ClassChip key={klass.id} href={`/dashboard?class=${klass.id}`} current={selected?.id === klass.id}>
                {klass.title}
              </ClassChip>
            ))}
          </nav>
          <form action="/api/dashboard/class-sort" method="post" className="flex flex-wrap items-center gap-2 text-sm">
            {selected && <input type="hidden" name="class" value={selected.id} />}
            <span id="classSortLabel" className="text-ink-muted">
              {t('dashboard.classSortLabel')}
            </span>
            <div role="group" aria-labelledby="classSortLabel" className="flex flex-wrap gap-1.5">
              {CLASS_SORTS.map((option) => (
                <button
                  key={option}
                  type="submit"
                  name="sort"
                  value={option}
                  aria-pressed={option === sort}
                  className={`rounded-lg border px-3 py-1 ${
                    option === sort ? 'border-accent bg-accent-soft text-accent' : 'border-line text-ink-muted hover:text-ink'
                  }`}
                >
                  {t(SORT_LABEL_KEYS[option])}
                </button>
              ))}
            </div>
          </form>
        </div>
      )}

      {classes.length === 0 ? (
        <p className="mt-4 text-ink-muted">{t('dashboard.empty')}</p>
      ) : (
        <ul className="mt-6 space-y-6">
          {shown.map((klass) => (
            <ClassCard key={klass.id} klass={klass} whole={selected !== null || classes.length === 1} />
          ))}
        </ul>
      )}
    </main>
  );
}

function ClassChip({ href, current, children }: { href: string; current: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className={`rounded-full border px-3 py-1 text-sm transition-colors ${
        current ? 'border-accent bg-accent text-surface' : 'border-line bg-surface text-ink hover:border-accent'
      }`}
    >
      {children}
    </Link>
  );
}

/** One class: its roster and sessions — all of them when `whole`, else the newest few. */
function ClassCard({ klass, whole }: { klass: TeacherClassSummary; whole: boolean }) {
  const shown = whole ? klass.sessions : klass.sessions.slice(0, OVERVIEW_SESSION_LIMIT);
  const hidden = klass.sessions.length - shown.length;
  return (
    <li className="rounded-lg border border-line bg-surface p-4" data-class-id={klass.id}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-lg font-semibold text-ink">
          {whole ? (
            klass.title
          ) : (
            <Link href={`/dashboard?class=${klass.id}`} className="hover:text-accent">
              {klass.title}
            </Link>
          )}
          {klass.grade !== null && (
            <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 align-middle text-xs font-normal text-accent">
              {t('dashboard.classGrade', { grade: klass.grade })}
            </span>
          )}
        </h2>
        <div className="flex items-center gap-4 text-sm">
          <Link href={`/sessions/new?class=${klass.id}`} className="text-accent">
            + {t('dashboard.newSessionForClass')}
          </Link>
          <Link href={`/classes/${klass.id}`} className="text-accent">
            {t('classForm.edit')}
          </Link>
        </div>
      </div>
      <p className="mt-1 text-sm text-ink-muted">
        {t('dashboard.classStudents', { n: klass.students.length })}:{' '}
        {klass.students.map((student) => student.name).join(', ')}
      </p>
      <h3 className="mt-3 text-sm font-semibold text-ink-muted">{t('dashboard.sessionsTitle')}</h3>
      {klass.sessions.length === 0 ? (
        <p className="mt-1 text-sm text-ink-muted">{t('dashboard.sessionsEmpty')}</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {shown.map((session) => (
            <li key={session.id} className="flex items-center gap-2" data-session-code={session.code}>
              <Link
                href={`/dashboard/sessions/${session.id}`}
                className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 rounded-md border border-line px-3 py-2 text-sm text-ink hover:border-accent"
              >
                <span className="font-mono">{session.code}</span>
                <span className="text-ink-muted">
                  {session.kind === 'homework' && `${t('dashboard.homeworkBadge')} · `}
                  {session.kind === 'check' && `${t('dashboard.checkBadge')} · `}
                  {session.open ? t('dashboard.sessionOpen') : t('dashboard.sessionClosed')} ·{' '}
                  {t('dashboard.sessionTaskCount', { n: session.taskCount })} ·{' '}
                  {session.dueAt
                    ? t('dashboard.sessionDue', { date: formatDay(session.dueAt) })
                    : t('dashboard.sessionCreated', { date: formatDay(session.createdAt) })}
                </span>
              </Link>
              <DeleteSessionButton sessionId={session.id} code={session.code} homework={session.kind === 'homework'} />
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <Link href={`/dashboard?class=${klass.id}`} className="mt-2 inline-block text-sm text-accent">
          {t('dashboard.classAllSessions', { n: klass.sessions.length })}
        </Link>
      )}
    </li>
  );
}
