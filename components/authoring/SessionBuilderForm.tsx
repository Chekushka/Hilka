'use client';

/**
 * Creates a session: pick a class, filter the published task catalog by
 * topic and grade, choose which tasks to assign (in click order — that
 * order becomes `sessions.task_ids`, the order a student meets them in),
 * and set the graded-session knobs (docs/TASKS.md, "Session builder").
 *
 * The task catalog is small enough today (a handful of seed tasks) that
 * filtering happens client-side against the full published list rather than
 * a separate filtered query per topic/grade change.
 *
 * Laid out as the mockups' session builder: settings and filters on the
 * left, the task bank in the middle, the chosen tasks — in the order
 * students meet them, reorderable — with the create button on the right.
 *
 * A whole lesson can be added at once (core, then additional tasks). In
 * graded mode the form warns — without blocking — about any chosen task that
 * is not a core task of a mandatory lesson (docs/AI_CONTEXT.md, "Grading").
 *
 * The third mode is homework (docs/HOMEWORK.md): graded, with a deadline in
 * place of a time limit, and any chosen task can be marked as an improvement
 * task — offered only to students who lost points.
 *
 * The same session can go to several classes at once (the "also for classes" boxes):
 * one session per class, each with its own code, roster and results. Route
 * tasks go to every class alike; the students on them belong to one roster, so
 * with several classes they are picked on each class's session page afterwards.
 */
import { CopyLink } from '@/components/dashboard/CopyLink';
import { ShowToClassButton } from '@/components/dashboard/ShowToClassButton';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { DEFAULT_GRADING } from '@/lib/grading/config';
import { formatDeadline } from '@/lib/homework/deadline';
import { t } from '@/lib/i18n';
import { addLessonToSelection, findNonGradedTasks } from '@/lib/lessons/graded-warnings';
import { unsequencedFileTasks } from '@/lib/task/prerequisite';
import { GradeBandNote } from '@/components/authoring/GradeBandNote';
import { CatalogSortSelect } from '@/components/authoring/CatalogSortSelect';
import { DifficultyMeter, TaskTagChip, TaskTypeChip } from '@/components/authoring/TaskBadges';
import { sessionAllowsHighBand } from '@/lib/grading/grade';
import { TaskFilterBar } from '@/components/authoring/TaskFilterBar';
import { TaskPreviewLink } from '@/components/authoring/TaskPreviewLink';
import { RoutesPanel, type RouteTarget } from '@/components/authoring/RoutesPanel';
import { EMPTY_FILTER, filterCatalog, sortCatalog, type CatalogFilter, type CatalogSort } from '@/lib/task/catalog-filter';
import { ROUTE_KEYS, type RouteKey, type StudentRoutes } from '@/lib/session/routes';
import type { LessonKind } from '@/lib/lessons/types';
import type { SessionMode } from '@/lib/session/types';
import type { TaskTag } from '@/lib/task/tags';
import { TASK_TYPES, type TaskType } from '@/lib/task/types';

// Mirrors the database layer's shapes rather than importing them — the
// database is off-limits to a client component, even for a type (CLAUDE.md
// rule 4).
interface ClassOption {
  id: string;
  title: string;
  grade: number | null;
  students: { id: string; name: string }[];
  /** The routes of this class's latest session that had any — for copying them as last time. */
  lastRoutes: StudentRoutes;
}

interface TaskOption {
  id: string;
  slug: string;
  title: string;
  topicSlug: string;
  topicTitle: string;
  gradeTags: number[];
  difficulty: number;
  type: TaskType;
  fileDelivery: boolean;
  parameterized: boolean;
  tags: TaskTag[];
}

interface LessonOption {
  id: string;
  grade: number;
  order: number;
  kind: LessonKind;
  title: string;
  coreTaskIds: string[];
  additionalTaskIds: string[];
}

interface SessionBuilderFormProps {
  classes: ClassOption[];
  /** The class to start on (`/sessions/new?class=`), when it is one of `classes`. */
  initialClassId?: string;
  tasks: TaskOption[];
  lessons: LessonOption[];
}


type BuilderMode = SessionMode | 'homework';

/** One session the builder made — one per chosen class. */
interface CreatedSession {
  id: string;
  code: string;
  classId: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `days` from today at 18:00 on this computer's clock, as a datetime-local value. */
function deadlineInDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T18:00`;
}

const DEADLINE_PRESETS = [
  { days: 1, label: 'sessionBuilder.duePresetTomorrow' },
  { days: 3, label: 'sessionBuilder.duePresetThreeDays' },
  { days: 7, label: 'sessionBuilder.duePresetWeek' }
] as const;

const percent = (share: number) => Math.round(share * 100);

/** The task bank's grade filter for a class: its grade, when it has one and some task carries it. */
function gradeFilterFor(klass: ClassOption | undefined, gradeOptions: readonly number[]): number | null {
  return klass?.grade && gradeOptions.includes(klass.grade) ? klass.grade : null;
}

const NO_ROUTE_TASKS: Record<RouteKey, string[]> = { support: [], extension: [] };

export function SessionBuilderForm({ classes, initialClassId, tasks, lessons }: SessionBuilderFormProps) {
  const startClass = classes.find((klass) => klass.id === initialClassId) ?? classes[0];
  const [classId, setClassId] = useState(startClass?.id ?? '');
  // Further classes that get the same session, each its own (lib: `createSessions`).
  const [extraClassIds, setExtraClassIds] = useState<string[]>([]);
  const [mode, setMode] = useState<BuilderMode>('practice');
  // datetime-local, on the teacher's own clock; set when homework is chosen, so the server never renders a time.
  const [dueAt, setDueAt] = useState('');
  const [improvementIds, setImprovementIds] = useState<string[]>([]);
  const gradeOptions = [...new Set(tasks.flatMap((task) => task.gradeTags))].sort((a, b) => a - b);
  // The bank opens on the class's grade (set on the class form); the teacher can widen it.
  const [filter, setFilter] = useState<CatalogFilter>(() => ({
    ...EMPTY_FILTER,
    grade: gradeFilterFor(startClass, gradeOptions)
  }));
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  // Routes (lib/session/routes.ts): where a click in the bank puts a task, each route's tasks, and who is on which.
  const [target, setTarget] = useState<RouteTarget>('main');
  const [routeTaskIds, setRouteTaskIds] = useState<Record<RouteKey, string[]>>(NO_ROUTE_TASKS);
  const [studentRoutes, setStudentRoutes] = useState<StudentRoutes>({});
  const [timeLimitMinutes, setTimeLimitMinutes] = useState('');
  const [hintsEnabled, setHintsEnabled] = useState(true);
  // The class race (lib/game/race.ts): a lesson only.
  const [game, setGame] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  // Pasting code into the editor (lib/task/paste-guard.ts): refused unless the teacher allows it.
  const [allowPaste, setAllowPaste] = useState(false);
  // Each student gets this many of the chosen tasks (lib/seed/assignment.ts); empty for all.
  const [poolSize, setPoolSize] = useState('');
  // Or a pool per task type — "15 of the quiz tasks, 3 of the code tasks" — each empty for all of that type.
  const [poolByType, setPoolByType] = useState(false);
  const [typePoolSizes, setTypePoolSizes] = useState<Partial<Record<TaskType, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedSession[] | null>(null);
  const [lessonToAdd, setLessonToAdd] = useState('');

  const [sort, setSort] = useState<CatalogSort>('topic');
  const visibleTasks = sortCatalog(filterCatalog(tasks, filter), sort);
  const klass = classes.find((option) => option.id === classId);
  const multiClass = extraClassIds.length > 0;

  function toggleExtraClass(id: string) {
    const adding = !extraClassIds.includes(id);
    setExtraClassIds((previous) => (adding ? [...previous, id] : previous.filter((existing) => existing !== id)));
    // The students on a route belong to one roster; with a second class they would mean nothing. The tasks stay.
    if (adding) setStudentRoutes({});
  }

  /** Where a task sits in this session: the main list, a route, or nowhere. */
  function placeOf(id: string): RouteTarget | null {
    if (selectedTaskIds.includes(id)) return 'main';
    return ROUTE_KEYS.find((route) => routeTaskIds[route].includes(id)) ?? null;
  }

  function removeEverywhere(id: string) {
    setSelectedTaskIds((previous) => previous.filter((existing) => existing !== id));
    setRouteTaskIds((previous) => ({
      support: previous.support.filter((existing) => existing !== id),
      extension: previous.extension.filter((existing) => existing !== id)
    }));
  }

  /** A click in the bank: into the list being filled, or out of it; a task is only ever in one list. */
  function toggleTask(id: string, into: RouteTarget = target) {
    const place = placeOf(id);
    removeEverywhere(id);
    if (place === into) return;
    if (into === 'main') setSelectedTaskIds((previous) => [...previous, id]);
    else setRouteTaskIds((previous) => ({ ...previous, [into]: [...previous[into], id] }));
  }

  function moveTask(id: string, step: -1 | 1) {
    setSelectedTaskIds((previous) => {
      const from = previous.indexOf(id);
      const to = from + step;
      if (from < 0 || to < 0 || to >= previous.length) return previous;
      const next = [...previous];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }

  function addLesson() {
    const lesson = lessons.find((candidate) => candidate.id === lessonToAdd);
    if (!lesson) return;
    const routed = new Set([...routeTaskIds.support, ...routeTaskIds.extension]);
    const assignable = new Set(tasks.map((task) => task.id).filter((id) => !routed.has(id)));
    setSelectedTaskIds((previous) => addLessonToSelection(previous, lesson, assignable));
  }

  const titlesById = new Map(tasks.map((task) => [task.id, task.title]));
  const homework = mode === 'homework';
  // Homework is graded too; an improvement task is extra by design and never warned about.
  const nonGraded =
    mode === 'graded' || homework
      ? findNonGradedTasks(
          selectedTaskIds.filter((id) => !(homework && improvementIds.includes(id))),
          lessons
        )
      : [];
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  // The sequencing rule for file tasks (lib/task/prerequisite.ts), in the order students meet them. A warning only.
  const unsequenced = unsequencedFileTasks(
    selectedTaskIds
      .map((id) => tasksById.get(id))
      .filter((task): task is TaskOption => task !== undefined)
      .map((task) => ({ ...task, topicKey: task.topicSlug }))
  );

  /** The main tasks of each type, in a fixed type order — the rows of the pools by type. */
  function typeCounts(main: readonly string[]): { type: TaskType; count: number }[] {
    return TASK_TYPES.map((type) => ({
      type,
      count: main.filter((id) => tasksById.get(id)?.type === type).length
    })).filter(({ count }) => count > 0);
  }

  /** The pools by type to send: only a size that leaves some tasks of its type out. */
  function typePoolsFor(main: readonly string[]): Partial<Record<TaskType, number>> {
    const pools: Partial<Record<TaskType, number>> = {};
    for (const { type, count } of typeCounts(main)) {
      const size = Number(typePoolSizes[type] ?? '');
      if (Number.isInteger(size) && size > 0 && size < count) pools[type] = size;
    }
    return pools;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    if (!classId) {
      setError(t('sessionBuilder.noClass'));
      return;
    }
    const improvement = homework ? selectedTaskIds.filter((id) => improvementIds.includes(id)) : [];
    const main = selectedTaskIds.filter((id) => !improvement.includes(id));
    if (main.length === 0) {
      setError(t('sessionBuilder.noTasks'));
      return;
    }
    const due = homework && dueAt ? new Date(dueAt) : null;
    if (homework && (due === null || Number.isNaN(due.getTime()))) {
      setError(t('sessionBuilder.noDeadline'));
      return;
    }

    const poolsByType = poolByType ? typePoolsFor(main) : {};

    setSaving(true);
    const response = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        classIds: [classId, ...extraClassIds],
        mode: homework ? 'graded' : mode,
        kind: homework ? 'homework' : 'lesson',
        taskIds: main,
        improvementTaskIds: improvement,
        timeLimitS: !homework && timeLimitMinutes ? Number(timeLimitMinutes) * 60 : null,
        hintsEnabled,
        shuffle,
        poolSize: !poolByType && poolSize && Number(poolSize) < main.length ? Number(poolSize) : null,
        poolsByType,
        dueAt: due ? due.toISOString() : null,
        supportTaskIds: routeTaskIds.support,
        extensionTaskIds: routeTaskIds.extension,
        studentRoutes: multiClass ? {} : studentRoutes,
        game: !homework && game,
        allowPaste
      })
    });

    if (!response.ok) {
      setSaving(false);
      setError(t('sessionBuilder.createError'));
      return;
    }

    const data: { id: string; code: string; sessions?: CreatedSession[] } = await response.json();
    setSaving(false);
    setCreated(data.sessions ?? [{ ...data, classId }]);
  }

  if (created && created.length > 1) {
    return (
      <div className="mx-auto mt-10 max-w-xl rounded-2xl border border-line bg-surface p-8">
        <p className="text-center text-ink">{t('sessionBuilder.createdMany')}</p>
        {homework && dueAt && (
          <p className="mt-3 text-center text-ink">
            {t('sessionBuilder.createdDue', { date: formatDeadline(new Date(dueAt).toISOString()) })}
          </p>
        )}
        <ul className="mt-5 flex flex-col gap-2" data-testid="created-sessions">
          {created.map((session) => (
            <li key={session.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-shell px-4 py-3">
              <span className="min-w-0 flex-1 font-medium text-ink">
                {classes.find((option) => option.id === session.classId)?.title}
              </span>
              <span className="font-mono text-2xl font-semibold tracking-[0.2em] text-ink">{session.code}</span>
              <a href={`/dashboard/sessions/${session.id}`} className="text-sm text-accent">
                {t('sessionBuilder.viewSession')}
              </a>
              <a href={`/dashboard/sessions/${session.id}?routes=1#routes`} className="text-sm text-accent">
                {t('sessionBuilder.setRoutes')}
              </a>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm text-ink-muted">{t('sessionBuilder.createdManyHint')}</p>
        {!homework && <p className="mt-2 text-sm text-ink-muted">{t('sessionBuilder.createdLifetime')}</p>}
        <p className="mt-2 text-sm text-ink-muted" data-testid="created-routes-hint">
          {routeTaskIds.support.length + routeTaskIds.extension.length > 0
            ? t('sessionBuilder.createdManyRoutesHint')
            : t('sessionBuilder.createdManyNoRoutesHint')}
        </p>
      </div>
    );
  }

  if (created) {
    const [session] = created;
    return (
      <div className="mx-auto mt-10 max-w-xl rounded-2xl border border-line bg-surface p-8 text-center">
        <p className="text-ink">{t('sessionBuilder.created')}</p>
        <p className="mt-3 font-mono text-2xl font-semibold tracking-[0.2em] text-ink md:text-7xl">{session.code}</p>
        <div className="mt-4 flex flex-col items-center gap-3">
          <ShowToClassButton href={`/show/${session.id}`} />
          <CopyLink path={`/s/${session.code}`} />
        </div>
        {homework && dueAt && (
          <p className="mt-3 text-ink">
            {t('sessionBuilder.createdDue', { date: formatDeadline(new Date(dueAt).toISOString()) })}
          </p>
        )}
        <p className="mt-4 text-sm text-ink-muted">{t('sessionBuilder.createdHint')}</p>
        {!homework && <p className="mt-2 text-sm text-ink-muted">{t('sessionBuilder.createdLifetime')}</p>}
        <a
          href={`/dashboard/sessions/${session.id}`}
          className="mt-6 inline-block rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-surface"
        >
          {t('sessionBuilder.viewSession')}
        </a>
      </div>
    );
  }

  if (classes.length === 0) {
    return (
      <p className="mt-6 text-ink-muted">
        {t('sessionBuilder.noClasses')}{' '}
        <Link href="/classes/new" className="text-accent">
          {t('classForm.newClass')}
        </Link>
      </p>
    );
  }

  const fieldClass = 'rounded-lg border border-line bg-surface px-3 py-2 text-ink';
  const labelClass = 'text-sm text-ink-muted';
  const panelClass =
    'flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 lg:sticky lg:top-4 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto';
  const selected = selectedTaskIds
    .map((id) => tasksById.get(id))
    .filter((task): task is TaskOption => task !== undefined);
  const minutes = timeLimitMinutes === '' ? null : Number(timeLimitMinutes);
  const mainIds = selectedTaskIds.filter((id) => !(homework && improvementIds.includes(id)));
  const mainCount = mainIds.length;
  const mainTypeCounts = typeCounts(mainIds);

  return (
    <form onSubmit={handleSubmit} className="mt-5 grid items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)_19rem]">
      <div className={panelClass}>
        <h2 className="text-sm font-semibold text-ink">{t('sessionBuilder.settingsTitle')}</h2>
        <div className="flex flex-col gap-1.5">
          <label className={labelClass} htmlFor="class">
            {t('sessionBuilder.classLabel')}
          </label>
          <select
            id="class"
            required
            value={classId}
            onChange={(event) => {
              setClassId(event.target.value);
              setExtraClassIds((previous) => previous.filter((id) => id !== event.target.value));
              const next = classes.find((option) => option.id === event.target.value);
              if (next?.grade) setFilter((previous) => ({ ...previous, grade: gradeFilterFor(next, gradeOptions) }));
              // Another class, other students: nobody carries a route across.
              setStudentRoutes({});
            }}
            className={fieldClass}
          >
            {classes.map((klass) => (
              <option key={klass.id} value={klass.id}>
                {klass.title}
              </option>
            ))}
          </select>
          {classes.length > 1 && (
            <fieldset className="mt-1 flex flex-col gap-1.5">
              <legend className={labelClass}>{t('sessionBuilder.alsoClassesLabel')}</legend>
              {classes
                .filter((option) => option.id !== classId)
                .map((option) => (
                  <label key={option.id} className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={extraClassIds.includes(option.id)}
                      onChange={() => toggleExtraClass(option.id)}
                    />
                    {option.title}
                  </label>
                ))}
              {multiClass && (
                <p className="text-xs leading-relaxed text-ink-muted" data-testid="multi-class-note">
                  {t('sessionBuilder.alsoClassesNote', { n: extraClassIds.length + 1 })}
                </p>
              )}
            </fieldset>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <label className={labelClass} htmlFor="mode">
            {t('sessionBuilder.modeLabel')}
          </label>
          <select
            id="mode"
            value={mode}
            onChange={(event) => {
              const next = event.target.value as BuilderMode;
              setMode(next);
              if (next === 'homework' && !dueAt) setDueAt(deadlineInDays(3));
            }}
            className={fieldClass}
          >
            <option value="practice">{t('sessionBuilder.modePractice')}</option>
            <option value="graded">{t('sessionBuilder.modeGraded')}</option>
            <option value="homework">{t('sessionBuilder.modeHomework')}</option>
          </select>
        </div>

        {homework && (
          <div className="flex flex-col gap-1.5">
            <label className={labelClass} htmlFor="dueAt">
              {t('sessionBuilder.dueLabel')}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {DEADLINE_PRESETS.map((preset) => {
                const value = deadlineInDays(preset.days);
                return (
                  <button
                    key={preset.days}
                    type="button"
                    aria-pressed={dueAt === value}
                    onClick={() => setDueAt(value)}
                    className={`rounded-lg border px-2.5 py-1.5 text-sm ${
                      dueAt === value ? 'border-accent bg-accent-soft text-accent' : 'border-line text-ink-muted hover:text-ink'
                    }`}
                  >
                    {t(preset.label)}
                  </button>
                );
              })}
            </div>
            <input
              id="dueAt"
              type="datetime-local"
              required
              value={dueAt}
              onChange={(event) => setDueAt(event.target.value)}
              className={`w-full ${fieldClass}`}
            />
            <p className="text-xs leading-relaxed text-ink-muted" data-testid="homework-rules">
              {t('sessionBuilder.homeworkRules', {
                fixes: DEFAULT_GRADING.maxFixes,
                fixCredit: percent(DEFAULT_GRADING.fixCredit),
                days: Math.round(DEFAULT_GRADING.lateSteps[0].withinHours / 24),
                early: percent(DEFAULT_GRADING.lateSteps[0].credit),
                late: percent(DEFAULT_GRADING.lateCreditBeyond)
              })}
            </p>
          </div>
        )}

        <div className={`flex flex-col gap-1.5 ${homework ? 'hidden' : ''}`}>
          <label className={labelClass} htmlFor="timeLimit">
            {t('sessionBuilder.timeLimitLabel')}
          </label>
          <div className="flex flex-wrap gap-1.5">
            {[15, 25, 45, null].map((preset) => {
              const active = preset === minutes;
              return (
                <button
                  key={preset ?? 'none'}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTimeLimitMinutes(preset === null ? '' : String(preset))}
                  className={`rounded-lg border px-2.5 py-1.5 text-sm tabular-nums ${
                    active ? 'border-accent bg-accent-soft text-accent' : 'border-line text-ink-muted hover:text-ink'
                  }`}
                >
                  {preset === null
                    ? t('sessionBuilder.timePresetNone')
                    : t('sessionBuilder.timePresetMinutes', { n: preset })}
                </button>
              );
            })}
          </div>
          <input
            id="timeLimit"
            type="number"
            min={1}
            placeholder={t('sessionBuilder.timeLimitPlaceholder')}
            value={timeLimitMinutes}
            onChange={(event) => setTimeLimitMinutes(event.target.value)}
            className={`w-full ${fieldClass}`}
          />
        </div>

        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={hintsEnabled} onChange={(event) => setHintsEnabled(event.target.checked)} />
          {t('sessionBuilder.hintsEnabledLabel')}
        </label>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={shuffle} onChange={(event) => setShuffle(event.target.checked)} />
          {t('sessionBuilder.shuffleLabel')}
        </label>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={allowPaste}
            onChange={(event) => setAllowPaste(event.target.checked)}
            className="mt-0.5"
            data-testid="builder-allow-paste"
          />
          <span>
            {t('sessionBuilder.allowPasteLabel')}
            <span className="block text-xs text-ink-muted">{t('sessionBuilder.allowPasteNote')}</span>
          </span>
        </label>
        {!homework && (
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={game}
              onChange={(event) => setGame(event.target.checked)}
              className="mt-0.5"
              data-testid="builder-game"
            />
            <span>
              {t('sessionBuilder.gameLabel')}
              <span className="block text-xs text-ink-muted">{t('sessionBuilder.gameNote')}</span>
            </span>
          </label>
        )}
        <div className="flex flex-col gap-1.5">
          {!poolByType && (
            <>
              <label className={labelClass} htmlFor="poolSize">
                {t('sessionBuilder.poolLabel')}
              </label>
              <input
                id="poolSize"
                type="number"
                min={1}
                placeholder={t('sessionBuilder.poolPlaceholder')}
                value={poolSize}
                onChange={(event) => setPoolSize(event.target.value)}
                className={`w-full ${fieldClass}`}
              />
              {poolSize !== '' && Number(poolSize) > 0 && Number(poolSize) < mainCount && (
                <p className="text-xs text-ink-muted" data-testid="pool-note">
                  {t('sessionBuilder.poolNote', { k: Number(poolSize), n: mainCount })}
                </p>
              )}
            </>
          )}
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={poolByType}
              onChange={(event) => setPoolByType(event.target.checked)}
              className="mt-0.5"
              data-testid="builder-pool-by-type"
            />
            <span>
              {t('sessionBuilder.poolByTypeLabel')}
              <span className="block text-xs text-ink-muted">{t('sessionBuilder.poolByTypeNote')}</span>
            </span>
          </label>
          {poolByType &&
            (mainTypeCounts.length === 0 ? (
              <p className="text-xs text-ink-muted">{t('sessionBuilder.poolByTypeEmpty')}</p>
            ) : (
              mainTypeCounts.map(({ type, count }) => {
                const value = typePoolSizes[type] ?? '';
                const size = Number(value);
                return (
                  <div key={type} className="flex flex-col gap-1">
                    <label className="text-xs text-ink" htmlFor={`pool-${type}`}>
                      {t('sessionBuilder.poolTypeLabel', { type: t(`task.types.${type}`), n: count })}
                    </label>
                    <input
                      id={`pool-${type}`}
                      type="number"
                      min={1}
                      max={count}
                      placeholder={t('sessionBuilder.poolPlaceholder')}
                      value={value}
                      onChange={(event) =>
                        setTypePoolSizes((previous) => ({ ...previous, [type]: event.target.value }))
                      }
                      className={`w-full ${fieldClass}`}
                      data-testid={`pool-type-${type}`}
                    />
                    {value !== '' && Number.isInteger(size) && size > 0 && size < count && (
                      <p className="text-xs text-ink-muted" data-testid={`pool-type-note-${type}`}>
                        {t('sessionBuilder.poolTypeNote', { k: size, n: count })}
                      </p>
                    )}
                  </div>
                );
              })
            ))}
        </div>

        {lessons.length > 0 && (
          <div className="flex flex-col gap-1.5 border-t border-line pt-4">
            <label className={labelClass} htmlFor="lessonToAdd">
              {t('sessionBuilder.lessonLabel')}
            </label>
            <select
              id="lessonToAdd"
              value={lessonToAdd}
              onChange={(event) => setLessonToAdd(event.target.value)}
              className={`min-w-0 ${fieldClass}`}
            >
              <option value="">{t('sessionBuilder.lessonPlaceholder')}</option>
              {lessons.map((lesson) => (
                <option key={lesson.id} value={lesson.id}>
                  {t('sessionBuilder.lessonOption', {
                    grade: lesson.grade,
                    order: lesson.order,
                    title: lesson.title,
                    kind: lesson.kind === 'mandatory' ? t('lessons.kindMandatory') : t('lessons.kindPractice')
                  })}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={addLesson}
              disabled={!lessonToAdd}
              className="self-start rounded-lg border border-accent px-3 py-1.5 text-sm text-accent disabled:opacity-50"
            >
              {t('sessionBuilder.addLesson')}
            </button>
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-ink">{t('sessionBuilder.filtersTitle')}</h2>
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={t('routes.targetLabel')}
          >
            <span className="text-sm text-ink-muted" aria-hidden="true">
              {t('routes.targetLabel')}
            </span>
            {(['main', ...ROUTE_KEYS] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={target === option}
                onClick={() => setTarget(option)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${
                  target === option ? 'border-accent bg-accent text-surface' : 'border-line text-ink hover:border-accent'
                }`}
              >
                {option === 'main' ? t('routes.targetMain') : t(`routes.name.${option}`)}
              </button>
            ))}
          </div>
        </div>
        <TaskFilterBar
          tasks={tasks}
          filter={filter}
          onChange={setFilter}
          shown={visibleTasks.length}
          ids={{ search: 'taskSearch', topic: 'topicFilter', grade: 'gradeFilter' }}
        />
        <CatalogSortSelect id="taskSort" value={sort} onChange={setSort} />

        {visibleTasks.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('sessionBuilder.noMatchingTasks')}</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="task-bank">
            {visibleTasks.map((task) => {
              const place = placeOf(task.id);
              const checked = place === target;
              return (
                <li key={task.id}>
                  <label
                    className={`flex cursor-pointer items-center gap-3 rounded-xl border bg-surface px-4 py-3 ${
                      checked ? 'border-accent' : place ? 'border-dashed border-ink-muted' : 'border-line hover:border-ink-muted'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-[var(--accent)]"
                      checked={checked}
                      onChange={() => toggleTask(task.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-ink">{task.title}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                        <span>
                          {t('sessionBuilder.taskMetaShort', {
                            grades: task.gradeTags.join(', '),
                            topic: task.topicTitle
                          })}
                          {task.fileDelivery && ` · ${t('sessionBuilder.fileTask')}`}
                          {task.parameterized && ` · ${t('sessionBuilder.variantTask')}`}
                        </span>
                        <DifficultyMeter difficulty={task.difficulty} />
                        {task.tags.map((tag) => (
                          <TaskTagChip key={tag} tag={tag} />
                        ))}
                        {place && place !== target && (
                          <span className="rounded-full border border-dashed border-ink-muted px-2 py-0.5" data-testid="task-place">
                            {place === 'main' ? t('routes.inMain') : t('routes.inRoute', { route: t(`routes.name.${place}`) })}
                          </span>
                        )}
                      </span>
                    </span>
                    <TaskTypeChip type={task.type} />
                    <TaskPreviewLink id={task.id} title={task.title} />
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className={panelClass}>
        <h2 className="text-sm font-semibold text-ink">
          {t('sessionBuilder.chosenTitle')} · {t('sessionBuilder.selectedCount', { n: selectedTaskIds.length })}
        </h2>
        {selected.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('sessionBuilder.chosenEmpty')}</p>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {selected.map((task, index) => (
              <li key={task.id} className="flex items-center gap-2 rounded-lg bg-shell px-2.5 py-2">
                <span className="w-5 shrink-0 text-right text-xs tabular-nums text-ink-muted">{index + 1}</span>
                <span className="min-w-0 flex-1 text-sm leading-snug text-ink">
                  {task.title}
                  {homework && (
                    <button
                      type="button"
                      aria-pressed={improvementIds.includes(task.id)}
                      aria-label={t('sessionBuilder.improvementToggle', { title: task.title })}
                      title={t('sessionBuilder.improvementToggleHint')}
                      onClick={() =>
                        setImprovementIds((previous) =>
                          previous.includes(task.id) ? previous.filter((id) => id !== task.id) : [...previous, task.id]
                        )
                      }
                      className={`mt-1 block rounded-full border px-2 py-0.5 text-xs ${
                        improvementIds.includes(task.id)
                          ? 'border-honey bg-honey/15 text-ink'
                          : 'border-line text-ink-muted hover:text-ink'
                      }`}
                    >
                      {t('sessionBuilder.improvementChip')}
                    </button>
                  )}
                </span>
                <span className="flex shrink-0">
                  <button
                    type="button"
                    onClick={() => moveTask(task.id, -1)}
                    disabled={index === 0}
                    aria-label={t('sessionBuilder.moveUp', { title: task.title })}
                    className="h-7 w-7 rounded text-ink-muted hover:text-ink disabled:opacity-30"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => moveTask(task.id, 1)}
                    disabled={index === selected.length - 1}
                    aria-label={t('sessionBuilder.moveDown', { title: task.title })}
                    className="h-7 w-7 rounded text-ink-muted hover:text-ink disabled:opacity-30"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => removeEverywhere(task.id)}
                    aria-label={t('sessionBuilder.remove', { title: task.title })}
                    className="h-7 w-7 rounded text-ink-muted hover:text-attention"
                  >
                    ×
                  </button>
                </span>
              </li>
            ))}
          </ol>
        )}

        {homework && selected.length > 0 && (
          <p className="text-xs leading-relaxed text-ink-muted">{t('sessionBuilder.improvementHint')}</p>
        )}
        {selected.length > 0 && (
          <p className="text-xs leading-relaxed text-ink-muted" data-testid="variant-count">
            {t('sessionBuilder.variantCount', {
              k: selected.filter((task) => task.parameterized).length,
              n: selected.length
            })}
          </p>
        )}

        {klass && (
          <RoutesPanel
            studentsLater={multiClass}
            students={klass.students}
            lastRoutes={klass.lastRoutes}
            tasks={tasks}
            mainTaskIds={selectedTaskIds}
            routeTaskIds={routeTaskIds}
            onRouteTaskIds={setRouteTaskIds}
            studentRoutes={studentRoutes}
            onStudentRoutes={setStudentRoutes}
            target={target}
            onTarget={setTarget}
          />
        )}

        {(mode === 'graded' || homework) && (
          <GradeBandNote
            homework={homework}
            hasTasks={mainCount > 0}
            // Homework counts its improvement tasks too, as the session page does.
            highBandReachable={sessionAllowsHighBand(selected)}
          />
        )}

        {nonGraded.length > 0 && (
          <div role="alert" className="rounded-lg border border-attention p-3 text-sm text-ink">
            <p>{t('sessionBuilder.gradedWarningTitle')}</p>
            <ul className="mt-2 list-disc pl-5">
              {nonGraded.map((entry) => (
                <li key={entry.taskId}>
                  {titlesById.get(entry.taskId) ?? entry.taskId} —{' '}
                  {entry.reason === 'additional'
                    ? t('sessionBuilder.gradedWarningAdditional')
                    : t('sessionBuilder.gradedWarningPractice')}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-ink-muted">{t('sessionBuilder.gradedWarningNote')}</p>
          </div>
        )}

        {unsequenced.length > 0 && (
          <div
            role="status"
            data-testid="file-unsequenced"
            className="rounded-lg border border-attention p-3 text-sm text-ink"
          >
            <p>{t('sessionBuilder.fileUnsequencedTitle')}</p>
            <ul className="mt-2 list-disc pl-5">
              {unsequenced.map((task) => (
                <li key={task.id}>{task.title}</li>
              ))}
            </ul>
            <p className="mt-2 text-ink-muted">{t('sessionBuilder.fileUnsequencedNote')}</p>
          </div>
        )}

        {error && <p className="text-sm text-attention">{error}</p>}

        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-surface disabled:opacity-50"
        >
          {saving ? t('sessionBuilder.creating') : t('sessionBuilder.create')}
        </button>
      </div>
    </form>
  );
}
