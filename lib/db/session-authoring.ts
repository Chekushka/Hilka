/**
 * Session builder writes (docs/TASKS.md, "Session builder"). Distinct from
 * lib/db/sessions.ts, which is the join-side read path — this is the
 * teacher-side create path, the same split task-authoring.ts draws against
 * lib/db/tasks.ts.
 */
import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { DEFAULT_CLASS_SORT, sortClasses } from '@/lib/dashboard/class-order';
import { SESSION_CODE_ALPHABET, SESSION_CODE_LENGTH } from '@/lib/session/code';
import type { CreateSessionRequest } from '@/lib/session/create-request';
import type { TaskPool } from '@/lib/seed';
import { cleanStudentRoutes, type StudentRoutes } from '@/lib/session/routes';
import { poolsByTaskType } from '@/lib/session/type-pools';
import type { SessionKind, SessionMode } from '@/lib/session/types';
import { isFileDelivery } from '@/lib/task/prerequisite';
import { normalizeTags, type TaskTag } from '@/lib/task/tags';
import type { TaskType } from '@/lib/task/types';
import { getClassWithRosterForTeacher } from './classes';
import { isUuid } from '@/lib/uuid';
import { getDb, type Executor } from './client';
import { classes, sessions, tasks, topics } from './schema';

const MAX_MINT_ATTEMPTS = 5;

function generateSessionCode(): string {
  let code = '';
  for (let i = 0; i < SESSION_CODE_LENGTH; i++) {
    code += SESSION_CODE_ALPHABET[randomInt(SESSION_CODE_ALPHABET.length)];
  }
  return code;
}

export interface TaskPickerOption {
  id: string;
  slug: string;
  title: string;
  topicSlug: string;
  topicTitle: string;
  gradeTags: number[];
  difficulty: number;
  /** With `fileDelivery`, what the builder's sequencing warning reads (lib/task/prerequisite.ts). */
  type: TaskType;
  fileDelivery: boolean;
  /** Each student gets their own variant (`tasks.params`, lib/task/params.ts). */
  parameterized: boolean;
  /** What kind of work it is (lib/task/tags.ts) — what the routes are filled from. */
  tags: TaskTag[];
}

/** Every published task, for the builder's own client-side topic/grade filtering — the catalog is small enough not to need a filtered query. */
export async function listPublishedTasksForPicker(): Promise<TaskPickerOption[]> {
  const rows = await getDb()
    .select({
      id: tasks.id,
      slug: tasks.slug,
      title: tasks.title,
      topicSlug: topics.slug,
      topicTitle: topics.title,
      gradeTags: tasks.gradeTags,
      difficulty: tasks.difficulty,
      type: tasks.type,
      payload: tasks.payload,
      params: tasks.params,
      tags: tasks.tags
    })
    .from(tasks)
    .innerJoin(topics, eq(tasks.topicId, topics.id))
    .where(eq(tasks.status, 'published'))
    .orderBy(asc(topics.order), asc(tasks.slug));
  return rows.map(({ payload, params, ...row }) => ({
    ...row,
    fileDelivery: isFileDelivery(payload),
    parameterized: params !== null,
    tags: normalizeTags(row.tags)
  }));
}

export interface BuilderClassOption {
  id: string;
  title: string;
  grade: number | null;
  /** Ids and names only — who can be put on a route. */
  students: { id: string; name: string }[];
  /** The routes of this class's latest session that had any, for «як минулого разу»; empty when none did. */
  lastRoutes: StudentRoutes;
}

/**
 * The teacher's classes for the session builder, each with its roster and the
 * routes its latest session used. Routes are read from that session, never
 * stored on the class: a teacher repeats a choice, the class carries no label.
 */
export async function listClassesForBuilder(teacherId: string): Promise<BuilderClassOption[]> {
  const db = getDb();
  const rows = await db
    .select({ id: classes.id, title: classes.title, grade: classes.grade, students: classes.students })
    .from(classes)
    .where(eq(classes.teacherId, teacherId));
  if (rows.length === 0) return [];
  const routed = await db
    .select({ classId: sessions.classId, studentRoutes: sessions.studentRoutes })
    .from(sessions)
    .where(
      and(
        inArray(
          sessions.classId,
          rows.map((row) => row.id)
        ),
        sql`${sessions.studentRoutes} <> '{}'::jsonb`
      )
    )
    .orderBy(desc(sessions.createdAt));
  const latest = new Map<string, StudentRoutes>();
  for (const row of routed) if (!latest.has(row.classId)) latest.set(row.classId, row.studentRoutes);
  // The dashboard's default order (lib/dashboard/class-order.ts): "9-А" before "10-А".
  return sortClasses(rows, DEFAULT_CLASS_SORT).map((row) => {
    const onRoster = new Set(row.students.map((student) => student.id));
    const last = latest.get(row.id) ?? {};
    return {
      id: row.id,
      title: row.title,
      grade: row.grade,
      students: row.students.map(({ id, name }) => ({ id, name })),
      // A student removed from the roster since is left out.
      lastRoutes: Object.fromEntries(Object.entries(last).filter(([id]) => onRoster.has(id)))
    };
  });
}

/**
 * The routes of a class's latest session that had any, other than `exceptSessionId`,
 * for "as last time" on a session's own page; students no longer on the roster are left out.
 */
export async function lastRoutesForClass(
  classId: string,
  exceptSessionId: string,
  roster: { id: string }[]
): Promise<StudentRoutes> {
  const [row] = await getDb()
    .select({ studentRoutes: sessions.studentRoutes })
    .from(sessions)
    .where(
      and(eq(sessions.classId, classId), ne(sessions.id, exceptSessionId), sql`${sessions.studentRoutes} <> '{}'::jsonb`)
    )
    .orderBy(desc(sessions.createdAt))
    .limit(1);
  const onRoster = new Set(roster.map((student) => student.id));
  return Object.fromEntries(Object.entries(row?.studentRoutes ?? {}).filter(([id]) => onRoster.has(id)));
}

/** Narrows a teacher-submitted task id list down to ones that are actually published, in the order given. */
export async function filterToPublishedTaskIds(candidateIds: string[]): Promise<string[]> {
  const ids = candidateIds.filter(isUuid);
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(inArray(tasks.id, ids), eq(tasks.status, 'published')));
  const published = new Set(rows.map((row) => row.id));
  return ids.filter((id) => published.has(id));
}

/** Each task's type, for pools by type (lib/session/type-pools.ts). */
async function taskTypesOf(ids: string[]): Promise<Map<string, TaskType>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb().select({ id: tasks.id, type: tasks.type }).from(tasks).where(inArray(tasks.id, ids));
  return new Map(rows.map((row) => [row.id, row.type]));
}

export interface CreateSessionInput {
  classId: string;
  mode: SessionMode;
  kind: SessionKind;
  taskIds: string[];
  improvementTaskIds: string[];
  timeLimitS: number | null;
  hintsEnabled: boolean;
  shuffle: boolean;
  /** Each student gets this many of `taskIds`; null for all. */
  poolSize?: number | null;
  /** Separate pools (lib/seed/assignment.ts), each drawn on its own; replace `poolSize`. */
  pools?: TaskPool[];
  dueAt: Date | null;
  /** A class check only: the homework it checks. */
  checksSessionId?: string | null;
  /** Routes (lib/session/routes.ts): extra tasks per route, and who is on which. */
  supportTaskIds?: string[];
  extensionTaskIds?: string[];
  studentRoutes?: StudentRoutes;
  /** The class race (lib/game/race.ts); lessons only. */
  game?: boolean;
  /** Pasting into the code editor is allowed (lib/task/paste-guard.ts); refused unless true. */
  allowPaste?: boolean;
}

/**
 * Mints a code unique among open sessions and inserts the row. Codes are
 * recycled once a session closes (docs/AI_CONTEXT.md), so the retry here is
 * only against another *currently open* session, not the whole table's
 * history — collisions are correspondingly more likely than the 8-char
 * practice code's, hence the same bounded-retry shape as
 * `lib/db/progress-codes.ts`'s `mintProgressCode`.
 */
export async function createSession(
  input: CreateSessionInput,
  db: Executor = getDb()
): Promise<{ id: string; code: string }> {
  for (let attempt = 0; attempt < MAX_MINT_ATTEMPTS; attempt++) {
    const code = generateSessionCode();
    const [row] = await db
      .insert(sessions)
      .values({
        classId: input.classId,
        code,
        mode: input.mode,
        kind: input.kind,
        taskIds: input.taskIds,
        improvementTaskIds: input.improvementTaskIds,
        timeLimitS: input.timeLimitS,
        hintsEnabled: input.hintsEnabled,
        shuffle: input.shuffle,
        poolSize: input.poolSize ?? null,
        pools: input.pools ?? [],
        dueAt: input.dueAt,
        checksSessionId: input.checksSessionId ?? null,
        supportTaskIds: input.supportTaskIds ?? [],
        extensionTaskIds: input.extensionTaskIds ?? [],
        studentRoutes: input.studentRoutes ?? {},
        game: input.game ?? false,
        allowPaste: input.allowPaste ?? false
      })
      .onConflictDoNothing()
      .returning({ id: sessions.id, code: sessions.code });
    if (row) return row;
  }
  throw new Error('createSession: exhausted retries — too many currently open sessions share this code space');
}

/**
 * One session per input, all or none — the builder's «також для класів»: the
 * same tasks and settings handed to several classes at once, each its own
 * session with its own code, roster and results.
 */
export async function createSessions(inputs: CreateSessionInput[]): Promise<{ id: string; code: string }[]> {
  return getDb().transaction(async (tx) => {
    const created: { id: string; code: string }[] = [];
    for (const input of inputs) created.push(await createSession(input, tx));
    return created;
  });
}

export type CreateSessionsOutcome =
  | { ok: true; sessions: { id: string; code: string; classId: string }[] }
  | { ok: false; error: 'unknown_class' | 'no_tasks' | 'no_deadline' };

/**
 * A teacher's request to create a session, checked against the database and
 * written — what POST /api/sessions and the MCP `create_session` tool share.
 * Scoped to classes the teacher owns. Several classes make one session per
 * class, all or none: the same tasks and settings, each class with its own
 * code, roster and results. Route tasks go to every class; the students on
 * routes are kept only for a single class, since they name one roster's students.
 */
export async function createSessionsForTeacher(
  teacherId: string,
  request: CreateSessionRequest
): Promise<CreateSessionsOutcome> {
  const ownClasses = await Promise.all(request.classIds.map((id) => getClassWithRosterForTeacher(id, teacherId)));
  if (ownClasses.some((klass) => klass === null)) return { ok: false, error: 'unknown_class' };
  const single = ownClasses.length === 1 ? ownClasses[0] : null;

  // The request is untrusted (CLAUDE.md, "Cheating and Trust") — a task id that
  // is not actually published (deleted, unpublished, typo'd) is silently dropped
  // rather than stored and breaking the join flow later.
  const taskIds = await filterToPublishedTaskIds(request.taskIds);
  if (taskIds.length === 0) return { ok: false, error: 'no_tasks' };

  // Homework is always graded, has a deadline and no exam clock (docs/HOMEWORK.md);
  // an improvement task is never also a main task.
  const homework = request.kind === 'homework';
  if (homework && !request.dueAt) return { ok: false, error: 'no_deadline' };
  const improvementTaskIds = homework
    ? (await filterToPublishedTaskIds(request.improvementTaskIds)).filter((id) => !taskIds.includes(id))
    : [];

  // A task sits in one place in a session: a route never repeats a main or improvement task, nor the other route's.
  // With several classes nobody is on a route yet — the teacher picks them on each session's page afterwards.
  const taken = new Set([...taskIds, ...improvementTaskIds]);
  const supportTaskIds = (await filterToPublishedTaskIds(request.supportTaskIds)).filter((id) => !taken.has(id));
  supportTaskIds.forEach((id) => taken.add(id));
  const extensionTaskIds = (await filterToPublishedTaskIds(request.extensionTaskIds)).filter((id) => !taken.has(id));
  const studentRoutes = single
    ? cleanStudentRoutes(request.studentRoutes, new Set(single.students.map((student) => student.id)), {
        support: supportTaskIds,
        extension: extensionTaskIds
      })
    : {};

  const byType = Object.keys(request.poolsByType).length > 0;
  const settings: Omit<CreateSessionInput, 'classId'> = {
    mode: homework ? 'graded' : request.mode,
    kind: homework ? 'homework' : 'lesson',
    taskIds,
    improvementTaskIds,
    timeLimitS: homework ? null : request.timeLimitS,
    hintsEnabled: request.hintsEnabled,
    shuffle: request.shuffle,
    // A pool as large as the list is no pool at all; pools by type replace the common one.
    poolSize: byType ? null : request.poolSize && request.poolSize < taskIds.length ? request.poolSize : null,
    pools: byType ? poolsByTaskType(taskIds, await taskTypesOf(taskIds), request.poolsByType) : [],
    dueAt: homework && request.dueAt ? new Date(request.dueAt) : null,
    supportTaskIds,
    extensionTaskIds,
    studentRoutes,
    // A race is a lesson in class; homework is worked alone over days.
    game: !homework && request.game,
    allowPaste: request.allowPaste
  };
  const created = await createSessions(request.classIds.map((classId) => ({ classId, ...settings })));
  return { ok: true, sessions: created.map((session, index) => ({ ...session, classId: request.classIds[index] })) };
}
