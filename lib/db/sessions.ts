/**
 * Session queries. A session is "open" until the teacher closes it or, for a
 * lesson, its day is over (lib/session/lifetime.ts); every lookup here asks
 * that (`whereOpen`) rather than trusting a client-supplied state.
 */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { findStudent, seedKeyOf, type RosterStudent } from '@/lib/classes/roster';
import type { SessionRules } from '@/lib/homework/rules';
import { assignTasks, type AssignmentRule } from '@/lib/seed';
import { isUuid } from '@/lib/uuid';
import { autoClosesAt, isSessionOpen } from '@/lib/session/lifetime';
import {
  cleanStudentRoutes,
  routeOf,
  routeTaskIdsFor,
  routeTasksFirst,
  type RouteTaskIds,
  type StudentRoutes
} from '@/lib/session/routes';
import type {
  JoinedSession,
  JoinedSessionTask,
  OwnAttempt,
  SessionKind,
  SessionMode,
  SessionTaskSummary
} from '@/lib/session/types';
import { isFileDelivery } from '@/lib/task/prerequisite';
import { getDb, type Database, type Executor } from './client';
import { attempts, classes, sessions, tasks } from './schema';
import { filterToPublishedTaskIds } from './session-authoring';
import { orderSessionTasks } from './session-mapping';
import { generateSessionCode, MAX_MINT_ATTEMPTS, releaseCode, whereOpen } from './session-open';
import { isUniqueViolation } from './task-authoring';

export interface TeacherSessionDetail {
  id: string;
  classId: string;
  code: string;
  classTitle: string;
  /** Its code works — drives the dashboard's polling and the "still open" note. */
  open: boolean;
  /** When it closes by itself, ISO; null for homework, which only the teacher closes. */
  autoClosesAt: string | null;
  /** 'graded' sessions get a suggested grade per student (lib/grading/). */
  mode: SessionMode;
  /** 'homework' grades with lib/homework/grade.ts and shows the deadline and devices. */
  kind: SessionKind;
  /** Homework only, ISO. */
  dueAt: string | null;
  roster: RosterStudent[];
  /** The session's assigned tasks, in the order a student meets them — the "who is stuck" rollup's columns. */
  tasks: SessionTaskSummary[];
  /** Homework only. */
  improvementTasks: SessionTaskSummary[];
  /** A class check only: the homework it checks, by id and code. */
  checks: { id: string; code: string } | null;
  /** Which of `tasks` each student gets, and in what order (lib/seed/assignment.ts). */
  assignment: AssignmentRule;
  /** Routes (lib/session/routes.ts): each route's tasks, and who is on which. Never graded. */
  routes: { support: SessionTaskSummary[]; extension: SessionTaskSummary[]; studentRoutes: StudentRoutes };
  /** The class race is on (lib/game/race.ts). */
  game: boolean;
  /** Pasting code into the editor is allowed (lib/task/paste-guard.ts). */
  allowPaste: boolean;
  timeLimitS: number | null;
  /** When each student's time began, ISO by roster id; only those who have started (lib/session/time-limit.ts). */
  studentStarts: Record<string, string>;
}

/** A class check of a homework, as the homework's page lists it. */
export interface ClassCheckSummary {
  id: string;
  code: string;
  open: boolean;
  taskCount: number;
}

async function taskSummaries(db: Database, ids: string[]): Promise<SessionTaskSummary[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: tasks.id, slug: tasks.slug, title: tasks.title, difficulty: tasks.difficulty })
    .from(tasks)
    .where(inArray(tasks.id, ids));
  return orderSessionTasks(ids, rows);
}

/** A session detail, but only for the teacher who owns its class — never another teacher's. */
export async function getSessionForTeacher(
  sessionId: string,
  teacherId: string
): Promise<TeacherSessionDetail | null> {
  if (!isUuid(sessionId)) return null;
  const db = getDb();
  const [row] = await db
    .select({ session: sessions, classTitle: classes.title, roster: classes.students })
    .from(sessions)
    .innerJoin(classes, eq(sessions.classId, classes.id))
    .where(and(eq(sessions.id, sessionId), eq(classes.teacherId, teacherId)))
    .limit(1);
  if (!row) return null;

  const [checked] = row.session.checksSessionId
    ? await db
        .select({ id: sessions.id, code: sessions.code })
        .from(sessions)
        .where(eq(sessions.id, row.session.checksSessionId))
        .limit(1)
    : [];

  return {
    id: row.session.id,
    classId: row.session.classId,
    code: row.session.code,
    classTitle: row.classTitle,
    open: isSessionOpen(row.session, Date.now()),
    autoClosesAt: autoClosesAt(row.session)?.toISOString() ?? null,
    mode: row.session.mode,
    kind: row.session.kind,
    dueAt: row.session.dueAt?.toISOString() ?? null,
    roster: row.roster,
    tasks: await taskSummaries(db, row.session.taskIds),
    improvementTasks: await taskSummaries(db, row.session.improvementTaskIds),
    checks: checked ?? null,
    assignment: { poolSize: row.session.poolSize, pools: row.session.pools, shuffle: row.session.shuffle },
    routes: {
      support: await taskSummaries(db, row.session.supportTaskIds),
      extension: await taskSummaries(db, row.session.extensionTaskIds),
      studentRoutes: row.session.studentRoutes
    },
    game: row.session.game,
    allowPaste: row.session.allowPaste,
    timeLimitS: row.session.timeLimitS,
    studentStarts: row.session.studentStarts
  };
}

/** The class checks of a homework, by code (sessions keep no creation time). The caller has checked the homework is the teacher's. */
export async function listClassChecks(homeworkId: string): Promise<ClassCheckSummary[]> {
  const rows = await getDb()
    .select({
      id: sessions.id,
      code: sessions.code,
      kind: sessions.kind,
      createdAt: sessions.createdAt,
      opensAt: sessions.opensAt,
      closesAt: sessions.closesAt,
      taskIds: sessions.taskIds
    })
    .from(sessions)
    .where(eq(sessions.checksSessionId, homeworkId))
    .orderBy(asc(sessions.code));
  const now = Date.now();
  return rows.map((row) => ({ id: row.id, code: row.code, open: isSessionOpen(row, now), taskCount: row.taskIds.length }));
}

/** One Check in a class check, for the homework's grade (lib/homework/grade.ts). */
export interface CheckAttemptRow {
  studentId: string;
  taskId: string;
  passed: boolean;
  createdAt: string;
}

/** Every Check that counts in every class check of a homework. */
export async function listCheckAttempts(homeworkId: string): Promise<CheckAttemptRow[]> {
  const rows = await getDb()
    .select({
      studentId: attempts.studentId,
      taskId: attempts.taskId,
      passed: attempts.passed,
      createdAt: attempts.createdAt
    })
    .from(attempts)
    .innerJoin(sessions, eq(attempts.sessionId, sessions.id))
    .where(and(eq(sessions.checksSessionId, homeworkId), isNull(attempts.voidedAt)));
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

/** Session tasks as the room lists them, in no particular order (`orderSessionTasks` restores it). */
async function joinedTasks(db: Database, ids: string[]): Promise<JoinedSessionTask[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: tasks.id,
      slug: tasks.slug,
      title: tasks.title,
      difficulty: tasks.difficulty,
      type: tasks.type,
      topicId: tasks.topicId,
      payload: tasks.payload
    })
    .from(tasks)
    .where(inArray(tasks.id, ids));
  return rows.map(({ payload, ...task }) => ({ ...task, fileDelivery: isFileDelivery(payload) }));
}

/** A session's routes as stored (lib/session/routes.ts): server-side only, never sent to the room whole. */
export interface SessionRoutes {
  routeTasks: RouteTaskIds;
  studentRoutes: StudentRoutes;
}

function routesOf(session: typeof sessions.$inferSelect): SessionRoutes {
  return {
    routeTasks: { support: session.supportTaskIds, extension: session.extensionTaskIds },
    studentRoutes: session.studentRoutes
  };
}

/** When this student's time began, if it has. */
function startOf(session: typeof sessions.$inferSelect, studentId: string): Date | null {
  const start = Object.hasOwn(session.studentStarts, studentId) ? session.studentStarts[studentId] : undefined;
  return start ? new Date(start) : null;
}

/**
 * What an open session holds for one student alone: their route tasks, in the
 * teacher's order, whether those come before the main tasks, and when their
 * time began. Which classmates are on which route never reaches a browser.
 */
export async function getStudentShare(
  sessionId: string,
  studentId: string
): Promise<{ tasks: JoinedSessionTask[]; first: boolean; startedAt: Date | null }> {
  const db = getDb();
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!row) return { tasks: [], first: false, startedAt: null };
  const { routeTasks, studentRoutes } = routesOf(row);
  const ids = [...routeTaskIdsFor(studentRoutes, routeTasks, studentId)];
  return {
    tasks: orderSessionTasks(ids, await joinedTasks(db, ids)),
    first: routeTasksFirst(routeOf(studentRoutes, studentId)),
    startedAt: startOf(row, studentId)
  };
}

/**
 * Starts this student's time unless it has started already, and says when it
 * began. One statement, so two tabs opened at once agree on the same moment.
 */
export async function startStudentTime(sessionId: string, studentId: string): Promise<Date> {
  const now = new Date();
  const [row] = await getDb()
    .update(sessions)
    .set({
      studentStarts: sql`jsonb_build_object(${studentId}::text, ${now.toISOString()}::text) || ${sessions.studentStarts}`
    })
    .where(eq(sessions.id, sessionId))
    .returning({ starts: sessions.studentStarts });
  return new Date(row?.starts[studentId] ?? now);
}

/**
 * Gives one student their whole time again: their clock starts anew with the
 * next task they open. For a computer that died, or a classmate who opened a
 * task under the wrong name.
 */
export async function restartStudentTime(sessionId: string, teacherId: string, studentId: string): Promise<boolean> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return false;
  await getDb()
    .update(sessions)
    .set({ studentStarts: sql`${sessions.studentStarts} - ${studentId}::text` })
    .where(eq(sessions.id, id));
  return true;
}

export async function getOpenSessionByCode(code: string): Promise<JoinedSession | null> {
  const db = getDb();
  const [row] = await db
    .select({ session: sessions, roster: classes.students })
    .from(sessions)
    .innerJoin(classes, eq(sessions.classId, classes.id))
    .where(and(eq(sessions.code, code.toUpperCase()), whereOpen()))
    .limit(1);
  if (!row) return null;

  const joined = await joinedTasks(db, [...row.session.taskIds, ...row.session.improvementTaskIds]);

  return {
    id: row.session.id,
    mode: row.session.mode,
    kind: row.session.kind,
    roster: row.roster,
    tasks: orderSessionTasks(row.session.taskIds, joined),
    improvementTasks: orderSessionTasks(row.session.improvementTaskIds, joined),
    hintsEnabled: row.session.hintsEnabled,
    timeLimitS: row.session.timeLimitS,
    assignment: { poolSize: row.session.poolSize, pools: row.session.pools, shuffle: row.session.shuffle },
    dueAt: row.session.dueAt?.toISOString() ?? null,
    game: row.session.game,
    allowPaste: row.session.allowPaste
  };
}

/** What an attempt is checked against: the open session's rules, if the task and the name belong to it. */
export interface AttemptContext {
  rules: SessionRules;
  /** The roster entry the attempt is for. */
  student: RosterStudent;
  timeLimitS: number | null;
  /** When this student's time began; null before their first task. */
  startedAt: Date | null;
}

/**
 * Everything an attempt submission must be checked against, in one query:
 * the session is open, the student is on the class roster, and the task is
 * theirs — one of their assigned main tasks, an improvement task, or a task of their route. A client can lie about all
 * three, so the API route re-derives this rather than trusting the request body.
 */
export async function getAttemptContext(
  sessionId: string,
  taskId: string,
  studentRef: string
): Promise<AttemptContext | null> {
  const [row] = await getDb()
    .select({ session: sessions, roster: classes.students })
    .from(sessions)
    .innerJoin(classes, eq(sessions.classId, classes.id))
    .where(and(eq(sessions.id, sessionId), whereOpen()))
    .limit(1);
  if (!row) return null;
  const { improvementTaskIds, kind, mode } = row.session;
  const student = findStudent(row.roster, studentRef);
  if (!student) return null;
  // Only the student's own tasks: with a pool, another student's task is not theirs to answer.
  const taskIds = assignTasks(row.session.taskIds, sessionId, seedKeyOf(student), {
    poolSize: row.session.poolSize,
    pools: row.session.pools,
    shuffle: false
  });
  const { routeTasks, studentRoutes } = routesOf(row.session);
  const routeTaskIds = routeTaskIdsFor(studentRoutes, routeTasks, student.id);
  if (!taskIds.includes(taskId) && !improvementTaskIds.includes(taskId) && !routeTaskIds.includes(taskId)) return null;
  return {
    rules: { kind, mode, taskIds, improvementTaskIds, routeTaskIds },
    student,
    timeLimitS: row.session.timeLimitS,
    startedAt: startOf(row.session, student.id)
  };
}

export interface OwnAttemptRow extends OwnAttempt {
  deviceId: string | null;
}

/** One student's attempts in one session, voided ones left out, oldest first — what the rules read. */
export async function listOwnAttempts(sessionId: string, studentId: string, db: Executor = getDb()): Promise<OwnAttemptRow[]> {
  const rows = await db
    .select({
      id: attempts.id,
      taskId: attempts.taskId,
      passed: attempts.passed,
      score: attempts.score,
      hintsUsed: attempts.hintsUsed,
      deviceId: attempts.deviceId,
      createdAt: attempts.createdAt
    })
    .from(attempts)
    .where(
      and(eq(attempts.sessionId, sessionId), eq(attempts.studentId, studentId), isNull(attempts.voidedAt))
    )
    .orderBy(asc(attempts.createdAt));
  return rows.map((row) => ({
    ...row,
    score: row.score === null ? null : Number(row.score),
    createdAt: row.createdAt.toISOString()
  }));
}

/**
 * Serializes attempts by one student on one task: two Checks sent at once (a
 * double click, two tabs) must not both count as the first. Held until the
 * surrounding transaction ends.
 */
export async function lockStudentTask(db: Executor, sessionId: string, studentId: string, taskId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`${sessionId}|${studentId}|${taskId}`}))`);
}

/** The teacher's own session row, for the actions below; null when it is not theirs. */
async function ownedSessionId(sessionId: string, teacherId: string): Promise<string | null> {
  if (!isUuid(sessionId)) return null;
  const [row] = await getDb()
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(classes, eq(sessions.classId, classes.id))
    .where(and(eq(sessions.id, sessionId), eq(classes.teacherId, teacherId)))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Closes a session: its code stops working and returns to the pool. A lesson
 * also closes by itself after a day (lib/session/lifetime.ts); homework only here.
 */
export async function closeSession(sessionId: string, teacherId: string): Promise<boolean> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return false;
  await getDb()
    .update(sessions)
    .set({ closesAt: new Date() })
    .where(and(eq(sessions.id, id), isNull(sessions.closesAt)));
  return true;
}

/**
 * Opens a closed lesson or class check again for another day: one made in
 * advance, or closed too early. Its own code comes back unless another open
 * session has taken it meanwhile — then it gets a new one. Null when the
 * session is not this teacher's or is homework.
 */
export async function reopenSession(sessionId: string, teacherId: string): Promise<{ code: string } | null> {
  const session = await getSessionForTeacher(sessionId, teacherId);
  if (!session || session.kind === 'homework') return null;
  if (session.open) return { code: session.code };
  let code = session.code;
  for (let attempt = 0; attempt < MAX_MINT_ATTEMPTS; attempt++) {
    await releaseCode(code);
    try {
      await getDb().update(sessions).set({ code, opensAt: new Date(), closesAt: null, studentStarts: {} }).where(eq(sessions.id, session.id));
      return { code };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      code = generateSessionCode();
    }
  }
  throw new Error('reopenSession: exhausted retries — no free code');
}

/** Switches the class race on or off. A lesson only: homework and class checks have none. */
export async function setSessionGame(sessionId: string, teacherId: string, game: boolean): Promise<boolean> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return false;
  await getDb()
    .update(sessions)
    .set({ game })
    .where(and(eq(sessions.id, id), eq(sessions.kind, 'lesson')));
  return true;
}

/** Allows or refuses pasting code into the editor (lib/task/paste-guard.ts), for any kind of session. Open rooms pick it up when they reload. */
export async function setSessionAllowPaste(sessionId: string, teacherId: string, allowPaste: boolean): Promise<boolean> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return false;
  await getDb().update(sessions).set({ allowPaste }).where(eq(sessions.id, id));
  return true;
}

/** Moves a homework's deadline. Late credit is computed when grades are read, so past attempts follow. */
export async function setSessionDueAt(sessionId: string, teacherId: string, dueAt: Date): Promise<boolean> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return false;
  await getDb()
    .update(sessions)
    .set({ dueAt })
    .where(and(eq(sessions.id, id), eq(sessions.kind, 'homework')));
  return true;
}

/**
 * Replaces a session's routes after it was created (lib/session/routes.ts):
 * the teacher sees in class who needs another route. The caller has already
 * cleaned them against the roster and the session's own tasks. Only an open
 * lesson or homework — a class check has no routes.
 */
export async function setSessionRoutes(
  sessionId: string,
  teacherId: string,
  routes: { supportTaskIds: string[]; extensionTaskIds: string[]; studentRoutes: StudentRoutes }
): Promise<boolean> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return false;
  const updated = await getDb()
    .update(sessions)
    .set(routes)
    .where(and(eq(sessions.id, id), ne(sessions.kind, 'check'), whereOpen()))
    .returning({ id: sessions.id });
  return updated.length > 0;
}

/**
 * A teacher's new routes for an open session, cleaned exactly as at creation
 * (lib/db/session-authoring.ts, `createSessionsForTeacher`) — published tasks
 * only, never a main or improvement task nor the other route's, and students on
 * this class's roster on a route that has tasks — then saved. The dashboard's
 * routes editor and the MCP `update_session_routes` tool both come here. False
 * when the session is not this teacher's, is closed, or is a class check.
 */
export async function saveSessionRoutes(
  sessionId: string,
  teacherId: string,
  routes: { supportTaskIds: string[]; extensionTaskIds: string[]; studentRoutes: unknown }
): Promise<boolean> {
  if (!isUuid(sessionId)) return false;
  const session = await getSessionForTeacher(sessionId, teacherId);
  if (!session || !session.open || session.kind === 'check') return false;
  const taken = new Set([...session.tasks, ...session.improvementTasks].map((task) => task.id));
  const supportTaskIds = (await filterToPublishedTaskIds(routes.supportTaskIds)).filter((taskId) => !taken.has(taskId));
  supportTaskIds.forEach((taskId) => taken.add(taskId));
  const extensionTaskIds = (await filterToPublishedTaskIds(routes.extensionTaskIds)).filter((taskId) => !taken.has(taskId));
  const studentRoutes = cleanStudentRoutes(routes.studentRoutes, new Set(session.roster.map((student) => student.id)), {
    support: supportTaskIds,
    extension: extensionTaskIds
  });
  return setSessionRoutes(sessionId, teacherId, { supportTaskIds, extensionTaskIds, studentRoutes });
}

/**
 * Cancels every attempt one device made under one student (docs/HOMEWORK.md,
 * section 2): someone else worked as this student. The attempts stay in the
 * table, marked, so the student card can still show what happened; they no
 * longer count, and the tries they used are free again.
 */
export async function voidDeviceAttempts(
  sessionId: string,
  teacherId: string,
  studentId: string,
  deviceId: string
): Promise<number | null> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return null;
  const rows = await getDb()
    .update(attempts)
    .set({ voidedAt: new Date() })
    .where(
      and(
        eq(attempts.sessionId, id),
        eq(attempts.studentId, studentId),
        eq(attempts.deviceId, deviceId),
        isNull(attempts.voidedAt)
      )
    )
    .returning({ id: attempts.id });
  return rows.length;
}

/**
 * Deletes a session from its class, with everything recorded in it: its
 * attempts and, for a homework, its class checks and theirs. The one place
 * attempts are ever removed rather than appended to — a teacher withdrawing a
 * whole assignment (one made by mistake, a test run, last term's), never a
 * way to edit one student's results. Returns the number of sessions removed,
 * or null when the session is not this teacher's.
 */
export async function deleteSession(sessionId: string, teacherId: string): Promise<number | null> {
  const id = await ownedSessionId(sessionId, teacherId);
  if (!id) return null;
  return getDb().transaction(async (tx) => {
    const checks = await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.checksSessionId, id));
    const ids = [id, ...checks.map((check) => check.id)];
    await tx.delete(attempts).where(inArray(attempts.sessionId, ids));
    // Checks first: they point at the homework.
    if (checks.length > 0) {
      await tx.delete(sessions).where(inArray(sessions.id, checks.map((check) => check.id)));
    }
    await tx.delete(sessions).where(eq(sessions.id, id));
    return ids.length;
  });
}
