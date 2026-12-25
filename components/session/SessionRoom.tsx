'use client';

/**
 * Join-by-code entry (design-brief-python-platform.md, "Entry"): pick a name
 * from the class roster, then work through the session's tasks. Once a name is
 * picked, the student's own attempts are read back from the server
 * (`GET /api/sessions/[code]/me`), so done marks, locks and fixes left survive
 * a reload, another device and another day — homework (docs/HOMEWORK.md)
 * depends on it, and a graded lesson's lock no longer resets on a reload.
 * Every Check is appended to that list as it is posted, and the rules in
 * lib/homework/rules.ts derive everything shown from it; the server applies
 * the same rules and refuses what they do not allow. Posting goes through an
 * outbox that keeps an attempt until the server has answered for it
 * (lib/session/outbox.ts); SaveStatus tells the student when one is stuck.
 *
 * The student is kept by roster id (lib/classes/roster.ts), so a rename by the
 * teacher mid-session changes nothing here.
 *
 * The stored value is read from sessionStorage through `useSyncExternalStore`
 * rather than an effect: the value only exists in the browser, so the server
 * render and the first client render must agree (null) and the real value
 * appears once React swaps in the client snapshot — the mismatch-free way to
 * read a browser-only store on mount.
 *
 * Exam mode (docs/TASKS.md) is not a separate flag — it is what enforcing the
 * session builder's three existing knobs amounts to: `hintsEnabled` is
 * threaded into `TaskWorkspace`, `timeLimitS` drives the countdown below, and
 * a `'graded'` session locks a task to its first Check (`'practice'` keeps
 * unlimited retries, unchanged) — resolving TASKS.md's open question of
 * whether a graded attempt is final on first submit. The server holds the
 * student to both: it starts their clock when it hands them their first task
 * (lib/session/time-limit.ts) and says what is left, so the room only counts down.
 *
 * A program is judged in this browser, so its result is on screen at once. A
 * quiz, a prediction or a parsons answer is judged by the server
 * (lib/task/judge.ts): its Check is used the moment it is made, and the room
 * holds the task as waiting until the verdict comes back through the outbox.
 *
 * Homework adds: the deadline and the late rule above the list, a note that
 * every device is marked (option D — entry stays free), two fixes after a
 * failed first Check, and the improvement tasks once a point is lost. A class
 * check of a homework runs as a graded lesson, with a note saying what it does
 * to the homework's grade.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { RaceCard } from '@/components/game/RaceCard';
import { GradingRules } from '@/components/session/GradingRules';
import { SaveStatus } from '@/components/session/SaveStatus';
import { CheckGateProvider, ConfirmCheckDialog } from '@/components/task/CheckGate';
import { NextTaskButton, type NextTaskAction } from '@/components/task/NextTaskButton';
import { PrerequisiteNote } from '@/components/task/PrerequisiteNote';
import { CriteriaList, LevelChip, TaskCriteria, pointsText } from '@/components/task/TaskCriteria';
import { TaskWorkspace, type AttemptOutcome } from '@/components/task/TaskWorkspace';
import { DEFAULT_GRADING } from '@/lib/grading/config';
import { taskPoints } from '@/lib/grading/grade';
import { deadlineDistance, formatDeadline } from '@/lib/homework/deadline';
import { checksLeft, improvementOpen, lateCredit, taskState, type SessionRules, type TaskState } from '@/lib/homework/rules';
import { t } from '@/lib/i18n';
import { findStudent, seedKeyOf } from '@/lib/classes/roster';
import { assignTasks } from '@/lib/seed';
import { nextOpenTaskId } from '@/lib/session/next-task';
import {
  judgedAttempts,
  waitingTaskIds,
  withUnsent,
  withVerdict,
  type RoomAttempt
} from '@/lib/session/own-attempts';
import { sessionProgress, type SessionProgress } from '@/lib/session/progress';
import { newAttemptId, outboxFor, useOutboxState } from '@/lib/session/use-attempt-outbox';
import { sessionDraftScope } from '@/lib/task/draft';
import { filePrerequisite } from '@/lib/task/prerequisite';
import type { OutboxEntry } from '@/lib/session/outbox';
import type { JoinedSession, JoinedSessionTask, OwnSessionState, SessionTaskPayload } from '@/lib/session/types';
import { isAnswerTask, type Verdict } from '@/lib/task/judge';

interface SessionRoomProps {
  code: string;
  session: JoinedSession;
  /** From a link to one task (`/s/CODE?task=…`): opened once the student's own state is read. */
  initialTaskId?: string | null;
}

/** Holds the student's roster id. The key's `name` is historical: it held the name before students had ids. */
function studentStorageKey(code: string) {
  return `hilka:session:${code}:name`;
}

const noSubscription = () => () => {};

function useStoredStudent(code: string): string | null {
  return useSyncExternalStore(
    noSubscription,
    () => {
      try {
        return sessionStorage.getItem(studentStorageKey(code));
      } catch {
        return null;
      }
    },
    () => null
  );
}

/** A task request with no answer by then has failed, and the student is offered another try. */
const TASK_LOAD_TIMEOUT_MS = 20_000;
/** How soon the student's own attempts are asked for again after the server could not be reached. */
const OWN_STATE_RETRY_MS = 5_000;

/** What the room knows of the student: `GET /api/sessions/[code]/me`, with the attempts still on their way. */
type RoomState = Omit<OwnSessionState, 'attempts' | 'timeLeftS'> & { attempts: RoomAttempt[] };

const EMPTY_ROOM_STATE: RoomState = { attempts: [], usedElsewhere: false, routeTasks: [], routeTasksFirst: false };

/** Why a task did not open: the server said it is not there, or never properly answered. */
type TaskLoadFailure = { taskId: string; reason: 'gone' | 'connection' };

function formatRemaining(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const percent = (share: number) => Math.round(share * 100);

/** The note under the deadline: what late work is worth, from the grading config. */
function lateRuleText(): string {
  const [step] = DEFAULT_GRADING.lateSteps;
  return t('session.lateRule', {
    days: Math.round(step.withinHours / 24),
    early: percent(step.credit),
    late: percent(DEFAULT_GRADING.lateCreditBeyond)
  });
}

/** A notice in the room: accent for information, attention for what needs acting on. Never red. */
function Notice({ tone = 'info', children, testId }: { tone?: 'info' | 'attention'; children: ReactNode; testId?: string }) {
  return (
    <p
      data-testid={testId}
      className={`rounded-lg border-l-4 px-4 py-3 text-sm text-ink ${
        tone === 'attention' ? 'border-attention bg-surface' : 'border-accent bg-accent-soft'
      }`}
    >
      {children}
    </p>
  );
}

/** The task list's mark for one task, in words — never colour alone. */
function StatusMark({
  state,
  waiting,
  graded,
  homework,
  left
}: {
  state: TaskState;
  /** An answer to it is waiting for the server's verdict. */
  waiting: boolean;
  graded: boolean;
  homework: boolean;
  /** Checks this task still allows; null when unlimited. */
  left: number | null;
}) {
  if (waiting) return <span className="text-sm text-ink-muted">{t('session.statusWaiting')}</span>;
  switch (state.status) {
    case 'new':
      return left === null ? null : (
        <span className="text-sm text-ink-muted" data-testid="task-checks-left">
          {t('session.taskChecksLeft', { n: left })}
        </span>
      );
    case 'passed':
      return (
        <span className="text-sm text-growth">
          {!homework
            ? t('session.taskDone')
            : state.viaFix
              ? t('session.statusFixed', { credit: percent(DEFAULT_GRADING.fixCredit) })
              : t('session.statusPassed')}
        </span>
      );
    case 'fixable':
      return <span className="text-sm text-attention">{t('session.statusFixable', { n: state.fixesLeft })}</span>;
    case 'failed':
      return (
        <span className="text-sm text-ink-muted">
          {homework ? t('session.statusFailed') : graded ? t('session.taskSubmitted') : null}
        </span>
      );
    default:
      return null;
  }
}

/** In place of a task that did not open: what happened, and a way to try again. */
function LoadFailure({ reason, onRetry }: { reason: TaskLoadFailure['reason']; onRetry: () => void }) {
  return (
    <section role="alert" className="mt-4 rounded-lg border-l-4 border-failure bg-surface p-4" data-testid="task-load-failed">
      <h1 className="text-xl font-semibold text-failure">{t(`session.taskLoad.${reason}Title`)}</h1>
      <p className="mt-2 text-ink">{t(`session.taskLoad.${reason}Note`)}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 rounded-xl bg-accent px-5 py-2.5 text-base font-bold text-surface"
      >
        {t('session.taskLoad.retry')}
      </button>
    </section>
  );
}

/** How far through the session the student is: a bar in growth, the count in words, and the Checks left. */
function SessionProgressBar({ progress }: { progress: SessionProgress }) {
  const { passed, total } = progress.main;
  return (
    <section aria-label={t('session.progressLabel')} className="rounded-lg border border-line bg-surface px-4 py-3" data-testid="session-progress">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
        <span className="font-semibold text-ink">{t('session.progressDone', { done: passed, total })}</span>
        <span className="text-ink-muted" data-testid="checks-left-total">
          {progress.checksLeft === null
            ? t('session.progressUnlimited')
            : t('session.progressChecksLeft', { n: progress.checksLeft })}
        </span>
      </div>
      <div
        className="mt-2 h-2 overflow-hidden rounded-full bg-shell"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={passed}
        aria-label={t('session.progressDone', { done: passed, total })}
      >
        <div className="h-full rounded-full bg-growth" style={{ width: `${total > 0 ? (passed / total) * 100 : 0}%` }} />
      </div>
    </section>
  );
}

/**
 * What the student takes away once nothing is left to do: how many tasks were
 * solved and, for homework, how. Which tasks — never a grade (docs/AI_CONTEXT.md,
 * "Grading"). The way it is said stays calm whatever the count.
 */
function ResultsSummary({
  progress,
  homework,
  graded,
  unsent,
  timeUp = false
}: {
  progress: SessionProgress;
  homework: boolean;
  graded: boolean;
  /** Some of it has not reached the server, so the teacher cannot see it yet. */
  unsent: boolean;
  timeUp?: boolean;
}) {
  const { main, improvement } = progress;
  const all = main.passed === main.total;
  const title = homework
    ? all
      ? t('session.resultsTitleHomeworkAll')
      : t('session.resultsTitleHomework')
    : all
      ? t('session.resultsTitleAll')
      : t('session.resultsTitle');
  return (
    <section
      aria-labelledby="results-title"
      aria-live="polite"
      data-testid="session-results"
      className={`rounded-lg border-l-4 bg-surface p-4 ${all ? 'border-growth' : 'border-accent'}`}
    >
      {!timeUp && (
        <h2 id="results-title" className={`flex items-center gap-2 text-xl font-semibold ${all ? 'text-growth' : 'text-ink'}`}>
          {all && <span aria-hidden="true">✓</span>}
          {title}
        </h2>
      )}
      <p id={timeUp ? 'results-title' : undefined} className={`text-base text-ink ${timeUp ? '' : 'mt-2'}`}>
        {timeUp
          ? t('session.timeUpResults', { passed: main.passed, total: main.total })
          : t('session.resultsSolved', { passed: main.passed, total: main.total })}
      </p>
      {homework && (
        <ul className="mt-2 space-y-0.5 text-sm text-ink">
          <li>{t('session.resultsFirst', { n: main.passed - main.passedViaFix })}</li>
          {main.passedViaFix > 0 && (
            <li>{t('session.resultsFixed', { n: main.passedViaFix, credit: percent(DEFAULT_GRADING.fixCredit) })}</li>
          )}
          {main.failed > 0 && <li>{t('session.resultsFailed', { n: main.failed })}</li>}
        </ul>
      )}
      {!homework && graded && main.failed > 0 && (
        <p className="mt-1 text-sm text-ink">{t('session.resultsFailed', { n: main.failed })}</p>
      )}
      {improvement &&
        (improvement.notStarted + improvement.inProgress > 0 ? (
          <p className="mt-2 text-sm text-ink">{t('session.resultsImprovementOpen')}</p>
        ) : (
          <p className="mt-2 text-sm text-ink">
            {t('session.resultsImprovement', { passed: improvement.passed, total: improvement.total })}
          </p>
        ))}
      <p className="mt-2 text-sm text-ink-muted">
        {unsent ? t('session.resultsUnsent') : graded ? t('session.resultsTeacherSees') : t('session.resultsPractice')}
      </p>
    </section>
  );
}

export function SessionRoom(props: SessionRoomProps) {
  return (
    <>
      <SaveStatus code={props.code} />
      <Room {...props} />
    </>
  );
}

function Room({ code, session, initialTaskId = null }: SessionRoomProps) {
  const storedRef = useStoredStudent(code);
  const [pickedId, setPickedId] = useState<string | null>(null);
  // A stored student no longer on the roster (removed since) goes back to the name screen.
  const student = findStudent(session.roster, pickedId ?? storedRef);
  const studentId = student?.id ?? null;

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  // What the selected task looked like when it was opened: a homework task
  // passed during this visit keeps its success moment, one already passed
  // before opens on the "counted" screen instead.
  const [openedAs, setOpenedAs] = useState<TaskState['status'] | null>(null);
  const [taskCache, setTaskCache] = useState<Record<string, SessionTaskPayload>>({});
  const [taskLoadFailed, setTaskLoadFailed] = useState<TaskLoadFailure | null>(null);
  /** Tasks being fetched now. One left before it arrived still lands in the cache. */
  const loadingTasksRef = useRef<Set<string>>(new Set());
  const [own, setOwn] = useState<RoomState | null>(null);
  /** How the server answered for each attempt it judged: a `/me` asked for before that answer does not know it yet. */
  const answeredRef = useRef<Map<string, boolean | null>>(new Map());
  /** The server's last verdict on each task, until the student changes the answer or opens the task again. */
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  /** The teacher published a new version while an answer to the old one was on its way. */
  const [changedTaskId, setChangedTaskId] = useState<string | null>(null);
  // Attempts the server has answered for: the race card re-reads its board on
  // these, not on the room's own list, which moves before the attempt is stored.
  const [storedAttempts, setStoredAttempts] = useState(0);
  const outbox = useOutboxState(code);
  const unsent = outbox.pending.length > 0 || outbox.rejected.length > 0;
  // The Check waiting on the student's yes in the confirm question (components/task/CheckGate.tsx).
  const [pendingCheck, setPendingCheck] = useState<(() => void) | null>(null);
  const graded = session.mode === 'graded';
  const homework = session.kind === 'homework';
  const classCheck = session.kind === 'check' && (
    <Notice testId="check-notice">
      {t('session.checkNotice', { credit: percent(DEFAULT_GRADING.fixCredit) })}
    </Notice>
  );
  // This student's own tasks, in their own order: all of them, or a pool drawn for them, maybe
  // shuffled (lib/seed/assignment.ts) — the server draws the same.
  const myTasks: JoinedSessionTask[] = student
    ? assignTasks(
        session.tasks.map((task) => task.id),
        session.id,
        seedKeyOf(student),
        session.assignment
      ).flatMap((taskId) => session.tasks.filter((task) => task.id === taskId))
    : session.tasks;
  // The student's route tasks, if the teacher gave them a route (lib/session/routes.ts): read with their attempts.
  const routeTasks: JoinedSessionTask[] = own?.routeTasks ?? [];
  const rules: SessionRules = {
    kind: session.kind,
    mode: session.mode,
    taskIds: myTasks.map((task) => task.id),
    improvementTaskIds: session.improvementTasks.map((task) => task.id),
    routeTaskIds: routeTasks.map((task) => task.id)
  };
  const attempts = judgedAttempts(own?.attempts ?? []);
  const waitingTasks = waitingTaskIds(own?.attempts ?? []);
  const stateOf = (taskId: string) => taskState(rules, taskId, attempts);
  // A Check waiting for its verdict is used all the same.
  const checksLeftOf = (taskId: string) => {
    const left = checksLeft(rules, taskId, attempts);
    return left === null ? null : Math.max(0, left - (waitingTasks.has(taskId) ? 1 : 0));
  };
  const judgedProgress = sessionProgress(rules, attempts);
  const progress: SessionProgress = {
    ...judgedProgress,
    checksLeft:
      judgedProgress.checksLeft === null
        ? null
        : Math.max(0, judgedProgress.checksLeft - rules.taskIds.filter((taskId) => waitingTasks.has(taskId)).length)
  };
  const improvementVisible = improvementOpen(rules, attempts);
  const mainAndImprovement = improvementVisible ? [...myTasks, ...session.improvementTasks] : myTasks;
  // A support route's tasks come first — something to finish before the main tasks; an extension route's last.
  const visibleTasks: JoinedSessionTask[] = own?.routeTasksFirst
    ? [...routeTasks, ...mainAndImprovement]
    : [...mainAndImprovement, ...routeTasks];

  const hasTimeLimit = session.timeLimitS !== null;
  // When the student's time ends by this browser's clock; null until the server has started it.
  const [endsAtMs, setEndsAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  /** Null changes nothing: an answer from before the clock started must not stop one that has. */
  const setTimeLeft = useCallback((leftS: number | null) => {
    if (leftS === null) return;
    const now = Date.now();
    setNowMs(now);
    setEndsAtMs(now + leftS * 1000);
  }, []);
  useEffect(() => {
    if (endsAtMs === null) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [endsAtMs]);
  // The deadline is shown in days and hours, so a minute's tick is plenty.
  useEffect(() => {
    if (!session.dueAt) return;
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [session.dueAt]);
  const remainingS = endsAtMs === null ? null : Math.max(0, Math.ceil((endsAtMs - nowMs) / 1000));
  const timeUp = remainingS === 0;

  const loadOwnState = useCallback(
    async (id: string): Promise<boolean> => {
      // Unsent as of now: one stored while this request is under way may be missing from its answer.
      const unsentOf = () => outboxFor(code).getState().pending.filter(({ attempt }) => attempt.studentId === id);
      const before = unsentOf();
      try {
        const response = await fetch(`/api/sessions/${code}/me?student=${encodeURIComponent(id)}`);
        if (!response.ok) throw new Error('own state');
        const { timeLeftS, ...state } = (await response.json()) as OwnSessionState;
        const known = withUnsent(state.attempts, [...before, ...unsentOf()]);
        setOwn({
          ...state,
          attempts: [...answeredRef.current].reduce((list, [attemptId, passed]) => withVerdict(list, attemptId, passed), known)
        });
        setTimeLeft(timeLeftS);
        return true;
      } catch {
        // Unreachable server: the student can still work; the server keeps the count either way.
        setOwn((previous) => previous ?? { ...EMPTY_ROOM_STATE, attempts: withUnsent([], unsentOf()) });
        return false;
      }
    },
    [code, setTimeLeft]
  );

  // Asked for until it is answered: without it a finished task looks new, and route tasks are missing.
  useEffect(() => {
    if (!studentId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const loaded = await loadOwnState(studentId);
      if (!loaded && !stopped) timer = setTimeout(load, OWN_STATE_RETRY_MS);
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [studentId, loadOwnState]);

  useEffect(
    () =>
      outboxFor(code).onSettled(({ attempt }, { outcome, verdict }) => {
        if (attempt.passed === undefined) {
          const recorded = outcome === 'stored' && verdict ? verdict : null;
          answeredRef.current.set(attempt.id, recorded?.passed ?? null);
          setOwn(
            (previous) =>
              previous && { ...previous, attempts: withVerdict(previous.attempts, attempt.id, recorded?.passed ?? null) }
          );
          if (recorded) setVerdicts((previous) => ({ ...previous, [attempt.taskId]: recorded }));
        }
        if (outcome === 'changed') {
          setTaskCache((previous) =>
            Object.fromEntries(Object.entries(previous).filter(([taskId]) => taskId !== attempt.taskId))
          );
          setChangedTaskId(attempt.taskId);
        }
        // Not recorded, or without saying how: the room re-reads what counts.
        if (outcome !== 'stored' || (attempt.passed === undefined && !verdict)) void loadOwnState(attempt.studentId);
        setStoredAttempts((n) => n + 1);
      }),
    [code, loadOwnState]
  );

  const selected = selectedTaskId ? (taskCache[selectedTaskId] ?? null) : null;
  const selectedTask = selected?.task ?? null;
  const selectedLoadFailure = taskLoadFailed?.taskId === selectedTaskId ? taskLoadFailed : null;
  const taskToLoad = selectedTask || selectedLoadFailure ? null : selectedTaskId;

  useEffect(() => {
    const loading = loadingTasksRef.current;
    if (!taskToLoad || !studentId || loading.has(taskToLoad)) return;
    loading.add(taskToLoad);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TASK_LOAD_TIMEOUT_MS);
    // `student` lets a parameterized task (docs/TASK_SCHEMA.md) resolve to
    // this student's own variant server-side; a task with no params ignores it.
    // Never cancelled when the student goes back to the list: on a slow
    // connection the task is then ready when they open it again.
    fetch(`/api/sessions/${code}/tasks/${taskToLoad}?student=${encodeURIComponent(studentId)}`, { signal: abort.signal })
      .then(async (response) => {
        if (response.status === 404) {
          setTaskLoadFailed({ taskId: taskToLoad, reason: 'gone' });
          return;
        }
        const body: unknown = await response.json().catch(() => null);
        // Out of time by the server's clock, whatever this one says.
        if (response.status === 403 && (body as { error?: unknown } | null)?.error === 'time_up') {
          setTimeLeft(0);
          return;
        }
        if (!response.ok || body === null) throw new Error('task');
        const payload = body as SessionTaskPayload;
        setTaskCache((previous) => ({ ...previous, [taskToLoad]: payload }));
        setTimeLeft(payload.timeLeftS);
      })
      .catch(() => setTaskLoadFailed({ taskId: taskToLoad, reason: 'connection' }))
      .finally(() => {
        clearTimeout(timer);
        loading.delete(taskToLoad);
      });
  }, [code, taskToLoad, studentId, setTimeLeft]);

  // A link to one task opens it once, as soon as it is known to be this student's —
  // set while rendering, React's way of acting on what the last render could not know yet.
  // Not this student's (another's pool, a route they are not on): the list, as from the code.
  const [linkedTaskId, setLinkedTaskId] = useState(initialTaskId);
  if (linkedTaskId && own) {
    setLinkedTaskId(null);
    if (visibleTasks.some((task) => task.id === linkedTaskId)) {
      setSelectedTaskId(linkedTaskId);
      setOpenedAs(stateOf(linkedTaskId).status);
    }
  }

  const pickStudent = useCallback(
    (id: string) => {
      setPickedId(id);
      try {
        sessionStorage.setItem(studentStorageKey(code), id);
      } catch {
        // Nothing to persist across a reload; the student stays on this page.
      }
    },
    [code]
  );

  function forgetVerdict(taskId: string) {
    setVerdicts((previous) =>
      taskId in previous ? Object.fromEntries(Object.entries(previous).filter(([id]) => id !== taskId)) : previous
    );
  }

  function openTask(taskId: string | null) {
    setPendingCheck(null);
    // Opening a task again is another try at loading it.
    setTaskLoadFailed(null);
    setChangedTaskId(null);
    if (taskId) forgetVerdict(taskId);
    setSelectedTaskId(taskId);
    setOpenedAs(taskId ? stateOf(taskId).status : null);
    window.scrollTo(0, 0);
  }

  function submitAttempt(taskId: string, taskVersion: number, outcome: AttemptOutcome) {
    if (!studentId) return;
    const entry: OutboxEntry = {
      attempt: {
        id: newAttemptId(),
        sessionId: session.id,
        studentId,
        taskId,
        taskVersion,
        submittedAnswer: outcome.submittedAnswer,
        ...(outcome.passed !== undefined ? { passed: outcome.passed } : {}),
        ...(outcome.score !== undefined ? { score: outcome.score } : {}),
        hintsUsed: outcome.hintsUsed,
        durationMs: outcome.durationMs,
        ...(outcome.activity ? { activity: outcome.activity } : {})
      },
      createdAt: new Date().toISOString()
    };
    // Appended at once, so the room moves with the Check; the server's answer
    // only matters when it refuses, and then the room re-reads what counts.
    setOwn((previous) => ({ ...(previous ?? EMPTY_ROOM_STATE), attempts: withUnsent(previous?.attempts ?? [], [entry]) }));
    setChangedTaskId(null);
    forgetVerdict(taskId);
    outboxFor(code).add(entry);
  }

  const lateNow = session.dueAt ? lateCredit(nowMs, Date.parse(session.dueAt)) : 1;
  const deadline = homework && session.dueAt && (
    <div className="space-y-2" data-testid="homework-deadline">
      <p className="text-sm font-semibold text-accent">{t('session.homeworkTitle')}</p>
      <p className="text-base text-ink">
        {t('session.dueAt', { date: formatDeadline(session.dueAt), distance: deadlineDistance(session.dueAt, nowMs) })}
      </p>
      {lateNow < 1 ? (
        <Notice tone="attention" testId="homework-late">
          {t('session.lateNow', { credit: percent(lateNow) })}
        </Notice>
      ) : (
        <p className="text-sm text-ink-muted">{lateRuleText()}</p>
      )}
    </div>
  );

  if (!student) {
    return (
      <main className="mx-auto w-full max-w-3xl p-6">
        <p className="text-sm text-ink-muted">{t('session.sessionCode', { code })}</p>
        <h1 className="mt-1 text-2xl font-semibold text-ink">{t('session.pickName')}</h1>
        {homework && (
          <div className="mt-4 space-y-3">
            {deadline}
            <Notice testId="device-notice">{t('session.deviceNotice')}</Notice>
          </div>
        )}
        {classCheck && <div className="mt-4">{classCheck}</div>}
        {/* Big targets in a grid: a class of 25 finds a name by scanning, not by reading a line. */}
        <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {session.roster.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => pickStudent(entry.id)}
                className="w-full rounded-lg border border-line bg-surface px-4 py-3 text-left text-lg text-ink hover:border-accent focus-visible:border-accent"
              >
                {entry.name}
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-sm text-ink-muted">{t('session.pickNameNote')}</p>
      </main>
    );
  }

  const timerBadge = hasTimeLimit && remainingS !== null && !timeUp && (
    <span
      className="rounded-full bg-shell px-3 py-1 text-sm font-semibold tabular-nums text-ink"
      aria-live="off"
    >
      {t('session.timeRemaining', { time: formatRemaining(remainingS) })}
    </span>
  );

  if (timeUp) {
    return (
      <main className="mx-auto max-w-2xl p-6">
        <section className="rounded-md border-l-4 border-attention bg-surface p-4" aria-live="polite">
          <h1 className="flex items-center gap-2 text-xl font-semibold text-attention">
            <span aria-hidden="true">◷</span>
            {t('session.timeUpTitle')}
          </h1>
          <p className="mt-2 text-ink">{t('session.timeUpNote')}</p>
        </section>
        {own && (
          <div className="mt-4">
            <ResultsSummary progress={progress} homework={homework} graded={graded} unsent={unsent} timeUp />
          </div>
        )}
      </main>
    );
  }

  if (!own) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p className="text-sm text-ink-muted">{t('session.loadingState')}</p>
      </main>
    );
  }

  if (selectedTaskId) {
    const state = stateOf(selectedTaskId);
    const isImprovement = rules.improvementTaskIds.includes(selectedTaskId);
    const isRouteTask = rules.routeTaskIds?.includes(selectedTaskId) ?? false;
    // A graded lesson locks a task at its first Check, as it always did. Homework
    // locks once no Check is left, and on reopening a task already counted.
    // A route task is never graded, so it never locks.
    const locked = isRouteTask
      ? false
      : homework
        ? state.status === 'failed' || (state.status === 'passed' && openedAs === 'passed')
        : graded && state.status !== 'new';
    const lockedPassed = state.status === 'passed';
    // Offered only after a passed Check. A locked task is skipped rather than
    // reopened.
    const nextId = nextOpenTaskId(
      visibleTasks.map((task) => task.id),
      selectedTaskId,
      (taskId) => {
        const status = stateOf(taskId).status;
        return status === 'passed' || status === 'failed' || waitingTasks.has(taskId);
      }
    );
    // A file task's in-browser prerequisite in the teacher's order (lib/task/prerequisite.ts):
    // advice while it is not passed, never a lock.
    const prerequisite = filePrerequisite(
      visibleTasks.map((task) => ({ ...task, topicKey: task.topicId })),
      selectedTaskId
    );
    const prerequisiteState = prerequisite ? stateOf(prerequisite.id).status : null;
    const showPrerequisite =
      prerequisite !== null && prerequisiteState !== 'passed' && prerequisiteState !== 'failed';
    const next: NextTaskAction = {
      kind: 'button',
      label: nextId ? t('result.nextTask') : t('result.backToTaskList'),
      shortLabel: nextId ? t('result.nextShort') : t('result.backToTaskListShort'),
      onSelect: () => openTask(nextId)
    };
    const position = visibleTasks.findIndex((task) => task.id === selectedTaskId) + 1;
    const selectedChecksLeft = checksLeftOf(selectedTaskId);
    // In a graded session a task locks at its first Check, and the way back to
    // the list is the only thing left to press — so there it is a real button,
    // large enough that students notice it (project owner, after classroom use).
    const backToList = (
      <button
        type="button"
        onClick={() => openTask(null)}
        className={
          graded
            ? 'inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-accent bg-accent-soft px-5 py-2 text-base font-bold text-accent hover:bg-accent hover:text-surface'
            : 'text-accent'
        }
      >
        ← {t('session.backToList')}
      </button>
    );
    if (locked || !selected || !selectedTask) {
      const lockedTitle = homework
        ? lockedPassed
          ? t('session.homeworkPassedTitle')
          : t('session.homeworkFailedTitle')
        : t('session.taskLockedTitle');
      const lockedNote = homework
        ? state.status === 'passed'
          ? state.viaFix
            ? t('session.homeworkFixedNote', { credit: percent(DEFAULT_GRADING.fixCredit) })
            : t('session.homeworkPassedNote')
          : t('session.homeworkFailedNote')
        : lockedPassed
          ? t('session.taskLockedPassedNote')
          : t('session.taskLockedFailedNote');
      return (
        <main className="mx-auto w-full max-w-2xl p-6">
          <div className="flex items-center justify-between text-sm">
            {backToList}
            {timerBadge}
          </div>
          {locked ? (
            <section
              className={`mt-4 rounded-lg border-l-4 ${lockedPassed ? 'border-growth' : 'border-attention'} bg-surface p-4`}
              aria-live="polite"
            >
              <h1
                className={`flex items-center gap-2 text-xl font-semibold ${lockedPassed ? 'text-growth' : 'text-attention'}`}
              >
                <span aria-hidden="true">{lockedPassed ? '✓' : '○'}</span>
                {lockedTitle}
              </h1>
              <p className="mt-2 text-ink">{lockedNote}</p>
              {homework && !lockedPassed && improvementVisible && !isImprovement && (
                <p className="mt-2 text-ink">{t('session.homeworkImprovementHint')}</p>
              )}
              {(lockedPassed || homework) && <NextTaskButton action={next} />}
            </section>
          ) : selectedLoadFailure ? (
            <LoadFailure
              reason={selectedLoadFailure.reason}
              onRetry={() => setTaskLoadFailed(null)}
            />
          ) : (
            <p className="mt-4 text-sm text-ink-muted">{t('session.loadingTask')}</p>
          )}
        </main>
      );
    }
    const routeNotice = isRouteTask && graded && <Notice testId="route-task-notice">{t('session.routeTaskNotice')}</Notice>;
    // A graded task shows what it is judged on before the student starts (lib/task/criteria.ts).
    const criteriaPanel = graded && !isRouteTask && (
      <TaskCriteria difficulty={selectedTask.difficulty} criteria={selected.criteria} />
    );
    const changedNotice = changedTaskId === selectedTaskId && (
      <Notice tone="attention" testId="task-changed">
        {t('session.taskChanged')}
      </Notice>
    );
    // Every Check that still counts is asked about first, in the middle of the screen.
    const gated = (selectedChecksLeft ?? 0) > 0;
    const fixCredit = percent(DEFAULT_GRADING.fixCredit);
    const attemptNote =
      session.kind === 'check'
        ? t('confirmCheck.classCheck', { credit: fixCredit })
        : !homework
          ? t('confirmCheck.graded')
          : isImprovement
            ? t('confirmCheck.improvement')
            : state.status === 'fixable'
              ? state.fixesLeft > 1
                ? t('confirmCheck.homeworkFix', { left: state.fixesLeft - 1, credit: fixCredit })
                : t('confirmCheck.homeworkLastFix', { credit: fixCredit })
              : t('confirmCheck.homeworkFirst', { n: DEFAULT_GRADING.maxFixes, credit: fixCredit });
    // What the task is worth only where its own points count: not in a class check, not for an improvement task.
    const showWorth = session.kind !== 'check' && !isImprovement;
    const homeworkNotice =
      homework &&
      !isRouteTask &&
      (isImprovement ? (
        <Notice>{t('session.improvementOneCheck')}</Notice>
      ) : state.status === 'new' ? (
        <Notice>
          {t('session.firstCheckCounts', {
            n: DEFAULT_GRADING.maxFixes,
            credit: percent(DEFAULT_GRADING.fixCredit)
          })}
        </Notice>
      ) : state.status === 'fixable' ? (
        <Notice tone="attention" testId="fixes-left">
          {t('session.fixesLeft', { n: state.fixesLeft, credit: percent(DEFAULT_GRADING.fixCredit) })}
        </Notice>
      ) : null);
    return (
      <CheckGateProvider gate={gated ? (proceed) => setPendingCheck(() => proceed) : null}>
        <TaskWorkspace
          key={`${selectedTask.id}:${selectedTask.version}`}
          task={selectedTask}
          hintsEnabled={session.hintsEnabled}
          blockPaste={!session.allowPaste}
          draftScope={sessionDraftScope(code, student.id)}
          next={next}
          onSubmitAttempt={(outcome) => submitAttempt(selectedTask.id, selectedTask.version, outcome)}
          serverCheck={
            isAnswerTask(selectedTask)
              ? {
                  waiting: waitingTasks.has(selectedTask.id),
                  delayed: outbox.failing,
                  verdict: verdicts[selectedTask.id] ?? null,
                  onEdit: () => forgetVerdict(selectedTask.id)
                }
              : undefined
          }
          chrome={{
            context: (
              <>
                {backToList}
                <span className="flex-1" />
                {position > 0 && (
                  <span className="text-ink-muted">{t('task.position', { n: position, total: visibleTasks.length })}</span>
                )}
                {selectedChecksLeft !== null && (
                  <span className="rounded-full bg-shell px-3 py-1 text-ink" data-testid="workspace-checks-left">
                    {t('session.workspaceChecksLeft', { n: selectedChecksLeft })}
                  </span>
                )}
                {timerBadge}
              </>
            ),
            notice: (changedNotice || criteriaPanel || homeworkNotice || routeNotice || showPrerequisite) && (
              <>
                {changedNotice && <div className="px-5 pt-4">{changedNotice}</div>}
                {criteriaPanel && <div className="px-5 pt-4">{criteriaPanel}</div>}
                {homeworkNotice && <div className="px-5 pt-4">{homeworkNotice}</div>}
                {routeNotice && <div className="px-5 pt-4">{routeNotice}</div>}
                {showPrerequisite && (
                  <PrerequisiteNote
                    action={{
                      kind: 'button',
                      title: prerequisite.title,
                      onSelect: () => openTask(prerequisite.id)
                    }}
                  />
                )}
              </>
            )
          }}
        />
        <ConfirmCheckDialog
          open={pendingCheck !== null}
          onCancel={() => setPendingCheck(null)}
          onConfirm={() => {
            const proceed = pendingCheck;
            setPendingCheck(null);
            proceed?.();
          }}
        >
          <p className="rounded-lg border-l-4 border-attention bg-shell px-4 py-3 font-semibold" data-testid="confirm-check-note">
            {attemptNote}
          </p>
          {homework && lateNow < 1 && <p>{t('confirmCheck.late', { credit: percent(lateNow) })}</p>}
          {showWorth && (
            <p>{t('confirmCheck.worth', { points: pointsText(taskPoints(selectedTask.difficulty)) })}</p>
          )}
          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-ink-muted">{t('confirmCheck.criteriaTitle')}</p>
            <CriteriaList criteria={selected.criteria} />
          </div>
        </ConfirmCheckDialog>
      </CheckGateProvider>
    );
  }

  // What each task is worth, in the list of a graded session — only for the tasks whose own points count.
  const worthShown = (task: JoinedSessionTask) =>
    graded &&
    session.kind !== 'check' &&
    !rules.routeTaskIds?.includes(task.id) &&
    !rules.improvementTaskIds.includes(task.id);

  // Numbered, with the kind of work under the title and a solved task ticked,
  // so the list is not a column of identical grey rows.
  const taskButton = (task: JoinedSessionTask, index: number) => {
    const state = stateOf(task.id);
    const passed = state.status === 'passed';
    return (
      <li key={task.id}>
        <button
          type="button"
          data-task-id={task.id}
          onClick={() => openTask(task.id)}
          className={`flex w-full items-center gap-3.5 rounded-xl border-2 bg-surface px-4 py-3 text-left text-ink hover:border-accent ${
            passed ? 'border-growth/60' : 'border-line'
          }`}
        >
          <span
            aria-hidden="true"
            className={`flex h-8 w-8 flex-none items-center justify-center rounded-full text-sm font-bold ${
              passed ? 'bg-growth text-surface' : 'bg-accent-soft text-accent'
            }`}
          >
            {passed ? '✓' : index + 1}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{task.title}</span>
            {/* Visual only: the row's name stays the task's title, which is how it is announced and found. */}
            <span aria-hidden="true" className="block text-xs text-ink-muted">
              {t(`task.types.${task.type}`)}
            </span>
            {worthShown(task) && (
              <span aria-hidden="true" data-testid="task-worth" className="mt-1 block">
                <LevelChip difficulty={task.difficulty} />
              </span>
            )}
          </span>
          <StatusMark
            state={state}
            waiting={waitingTasks.has(task.id)}
            graded={graded && !rules.routeTaskIds?.includes(task.id)}
            homework={homework && !rules.routeTaskIds?.includes(task.id)}
            left={checksLeftOf(task.id)}
          />
        </button>
      </li>
    );
  };

  // One neutral heading for either route: nobody reads from the screen which one a classmate is on.
  const routeSection = routeTasks.length > 0 && (
    <section aria-labelledby="route-title" className="space-y-2 pt-2" data-testid="route-tasks">
      <h2 id="route-title" className="text-lg font-semibold text-ink">
        {t('session.routeTitle')}
      </h2>
      <p className="text-sm text-ink-muted">{t(graded ? 'session.routeNoteGraded' : 'session.routeNote')}</p>
      <ul className="space-y-2">{routeTasks.map(taskButton)}</ul>
    </section>
  );

  return (
    <main className="mx-auto w-full max-w-2xl space-y-4 p-6">
      {deadline}
      {classCheck}
      {own.usedElsewhere && (
        <Notice tone="attention" testId="used-elsewhere">
          {t('session.usedElsewhere')}
        </Notice>
      )}
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-ink">{t('session.taskListTitle')}</h1>
        {timerBadge}
      </div>
      {hasTimeLimit && remainingS === null && (
        <Notice testId="time-not-started">
          {t('session.timeNotStarted', { minutes: Math.round(session.timeLimitS! / 60) })}
        </Notice>
      )}
      {progress.complete && <ResultsSummary progress={progress} homework={homework} graded={graded} unsent={unsent} />}
      <GradingRules
        defaultOpen={own.attempts.length === 0}
        input={{
          kind: session.kind,
          mode: session.mode,
          hintsEnabled: session.hintsEnabled,
          timeLimitS: session.timeLimitS,
          difficulties: [...myTasks, ...(homework ? session.improvementTasks : [])].map((task) => task.difficulty),
          hasImprovementTasks: session.improvementTasks.length > 0
        }}
      />
      {myTasks.length > 0 && <SessionProgressBar progress={progress} />}
      {session.game && <RaceCard code={code} studentId={student.id} refreshKey={storedAttempts} />}
      {own.routeTasksFirst && routeSection}
      <ul className="space-y-2">{myTasks.map(taskButton)}</ul>
      {improvementVisible && (
        <section aria-labelledby="improvement-title" className="space-y-2 pt-2">
          <h2 id="improvement-title" className="text-lg font-semibold text-ink">
            {t('session.improvementTitle')}
          </h2>
          <p className="text-sm text-ink-muted">{t('session.improvementNote')}</p>
          <ul className="space-y-2">{session.improvementTasks.map(taskButton)}</ul>
        </section>
      )}
      {!own.routeTasksFirst && routeSection}
    </main>
  );
}
