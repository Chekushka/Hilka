/**
 * The database schema, as specified in docs/AI_CONTEXT.md.
 *
 * Two things here are load-bearing and easy to erode:
 * `classes.students` is a plain list of display names, each with a random id
 * and nothing else, and must never become a students table — the
 * no-registration constraint depends on it staying trivial — and `attempts` is append-only, so a retry is a new row and "best
 * attempt" is a query. (`attempts.voided_at` is the one exception, below.)
 *
 * Deviation from the doc, deliberate: `tasks.slug`. Task content lives in
 * git as JSON (content/seed-tasks/) and is imported into the database, so it
 * needs a stable human-readable key that survives a re-import into a fresh
 * database. `topics` already has one for the same reason. Rows are still
 * identified by uuid everywhere else, foreign keys included.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  bigint,
  char,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from 'drizzle-orm/pg-core';
import type { Check } from '@/lib/checker';
import type { LessonKind } from '@/lib/lessons/types';
import type { RosterStudent } from '@/lib/classes/roster';
import type { PracticeProgress } from '@/lib/practice/progress';
import type { StudentRoutes } from '@/lib/session/routes';
import type { SessionKind } from '@/lib/session/types';
import type { ParamSpec, TaskPool } from '@/lib/seed';
import type { TaskTag } from '@/lib/task/tags';
import type { Reference, RunCase, TaskPayload, TaskRevision, TaskStatus, TaskType } from '@/lib/task/types';

export const topics = pgTable('topics', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  title: text('title').notNull(),
  order: integer('order').notNull(),
  gradeTags: integer('grade_tags').array().notNull().default([]),
  curriculumRef: text('curriculum_ref'),
  theoryMd: text('theory_md')
});

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    topicId: uuid('topic_id')
      .notNull()
      .references(() => topics.id),
    type: text('type').$type<TaskType>().notNull(),
    title: text('title').notNull(),
    payload: jsonb('payload').$type<TaskPayload>().notNull(),
    checks: jsonb('checks').$type<Check[]>().notNull(),
    // Input-driven tasks only: one run per case. Null means a single run with
    // no stdin.
    cases: jsonb('cases').$type<RunCase[]>(),
    // { code, computedAt, artifacts } — artifacts are derived by executing the
    // author's reference solution on publish, never hand-written.
    reference: jsonb('reference').$type<Reference>(),
    hints: jsonb('hints').$type<string[]>().notNull().default([]),
    params: jsonb('params').$type<ParamSpec>(),
    difficulty: smallint('difficulty').notNull(),
    gradeTags: integer('grade_tags').array().notNull().default([]),
    // What kind of work the task is (lib/task/tags.ts): 'retype', 'easy-start',
    // 'challenge'. Metadata for choosing tasks, not content — editable on a
    // published task without a version bump, since no answer depends on it.
    tags: text('tags').array().$type<TaskTag[]>().notNull().default([]),
    // Bumped on publish, never on save: that is what makes it safe to edit a
    // task while a class is working on it.
    version: integer('version').notNull().default(1),
    // A published task's pending next version (lib/task/types.ts's
    // TaskRevision): edited and gated like a draft, invisible to students,
    // copied into the columns above on publish. Null when none is open, and
    // always null on a draft, which is edited in place.
    revision: jsonb('revision').$type<TaskRevision>(),
    status: text('status').$type<TaskStatus>().notNull().default('draft')
  },
  (table) => [index('tasks_topic_idx').on(table.topicId, table.difficulty)]
);

/**
 * The unit of content (docs/AI_CONTEXT.md, "Course Structure"): an
 * explanation plus ordered tasks. `slug` is the content key, same reason as
 * `tasks.slug`. Task ids are ordered arrays rather than a join table, like
 * `sessions.task_ids`: order is the point, and a task may sit in more than
 * one lesson. No foreign key can guard an array, so the seed validates every
 * reference before writing (lib/lessons/content.ts), and readers skip ids
 * that are not published.
 */
export const lessons = pgTable(
  'lessons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    grade: smallint('grade').notNull(),
    order: integer('order').notNull(),
    kind: text('kind').$type<LessonKind>().notNull(),
    title: text('title').notNull(),
    curriculumRef: text('curriculum_ref'),
    explanationMd: text('explanation_md').notNull().default(''),
    coreTaskIds: uuid('core_task_ids').array().notNull().default([]),
    additionalTaskIds: uuid('additional_task_ids').array().notNull().default([])
  },
  // Not unique: the seed upserts by slug, so reordering two lessons would
  // collide mid-import. lib/lessons/content.ts rejects duplicate order instead.
  (table) => [index('lessons_grade_order_idx').on(table.grade, table.order)]
);

export const teachers = pgTable('teachers', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  role: text('role').$type<'teacher' | 'admin'>().notNull().default('teacher'),
  /**
   * `pending` — asked for access at /signup, cannot log in yet; `active` —
   * approved (or added) by the superuser; `disabled` — access withdrawn,
   * classes and sessions kept. Only `active` gets a login link, and a
   * logged-in teacher who stops being active is logged out on the next
   * request (lib/auth/current-teacher.ts). Rows that existed before sign-up
   * are `active`.
   */
  status: text('status').$type<TeacherStatus>().notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export type TeacherStatus = 'pending' | 'active' | 'disabled';

/**
 * Magic-link login tokens (docs/AI_CONTEXT.md, "Teacher Auth"). Stored
 * hashed, never raw — a database leak must not hand out a working login
 * link — and single-use via `usedAt`. No session table alongside this: the
 * logged-in state itself lives in a signed cookie, not the database.
 */
export const teacherLoginTokens = pgTable('teacher_login_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  teacherId: uuid('teacher_id')
    .notNull()
    .references(() => teachers.id),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

/**
 * A teacher's personal access tokens for the MCP endpoint (app/api/mcp,
 * lib/auth/api-tokens.ts): an assistant acting as the teacher, with no
 * browser and so no cookie. Stored hashed, like the login tokens; the raw
 * value is shown once when minted. `prefix` is the token's first characters,
 * kept so the teacher can tell tokens apart in the list. A revoked token stays
 * as a row (`revoked_at`) so the list can say when it was revoked.
 */
export const teacherApiTokens = pgTable(
  'teacher_api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teacherId: uuid('teacher_id')
      .notNull()
      .references(() => teachers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true })
  },
  (table) => [index('teacher_api_tokens_teacher_idx').on(table.teacherId)]
);

export const classes = pgTable('classes', {
  id: uuid('id').primaryKey().defaultRandom(),
  teacherId: uuid('teacher_id')
    .notNull()
    .references(() => teachers.id),
  title: text('title').notNull(),
  // Display names the teacher typed, each with a random id (lib/classes/roster.ts).
  // Not accounts, nothing else. Attempts key on the id, so a rename is one
  // field here and never touches results.
  students: jsonb('students').$type<RosterStudent[]>().notNull().default([]),
  // 7, 8 or 9, or null when the teacher did not say: the session builder
  // starts its task bank on this grade.
  grade: smallint('grade')
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id),
    code: char('code', { length: 6 }).notNull(),
    mode: text('mode').$type<'practice' | 'graded'>().notNull(),
    // 'homework' is remote work over several days (docs/HOMEWORK.md): a
    // deadline, late credit, fixes and improvement tasks. Always graded.
    kind: text('kind').$type<SessionKind>().notNull().default('lesson'),
    taskIds: uuid('task_ids').array().notNull().default([]),
    // Homework only: tasks offered once a student has lost points, which can
    // recover lost points and never more (lib/homework/).
    improvementTaskIds: uuid('improvement_task_ids').array().notNull().default([]),
    // Routes (lib/session/routes.ts): extra tasks for the students the teacher
    // put on each route in this session — never graded, never limited. A
    // support route's tasks come before the main ones, an extension route's
    // after. The route belongs to the session, never to the roster: it says
    // what work someone was given today, not what kind of student they are.
    supportTaskIds: uuid('support_task_ids').array().notNull().default([]),
    extensionTaskIds: uuid('extension_task_ids').array().notNull().default([]),
    // { [roster id]: 'support' | 'extension' }; a student not in it has no route.
    studentRoutes: jsonb('student_routes').$type<StudentRoutes>().notNull().default({}),
    timeLimitS: integer('time_limit_s'),
    // { [roster id]: ISO time } — when each student's time began (lib/session/time-limit.ts):
    // set once, as the server first hands them a task. Kept only when there is a limit.
    studentStarts: jsonb('student_starts').$type<Record<string, string>>().notNull().default({}),
    hintsEnabled: boolean('hints_enabled').notNull().default(true),
    shuffle: boolean('shuffle').notNull().default(false),
    // Each student gets this many of `task_ids`, chosen per student (lib/seed/assignment.ts); null for all.
    poolSize: integer('pool_size'),
    // Separate pools, each drawn on its own (lib/seed/assignment.ts): the builder makes one per
    // task type — "15 of the quiz tasks, 3 of the code tasks". When any is set, `pool_size` is null.
    pools: jsonb('task_pools').$type<TaskPool[]>().notNull().default([]),
    // The class race (lib/game/race.ts): points for solved tasks, a leaderboard on the
    // projector and in the room. Lessons only; never part of a grade.
    game: boolean('game').notNull().default(false),
    // Off: the code editor refuses text pasted or dropped from outside it
    // (lib/task/paste-guard.ts), so code has to be typed. Off by default —
    // sessions made before the column too — and the teacher can allow it.
    allowPaste: boolean('allow_paste').notNull().default(false),
    // When the teacher last opened it again after it had closed; null if never.
    // A lesson closes itself a day after this, or after `created_at` (lib/session/lifetime.ts).
    opensAt: timestamp('opens_at', { withTimezone: true }),
    closesAt: timestamp('closes_at', { withTimezone: true }),
    // Homework only. Work after it is still accepted, for less credit.
    dueAt: timestamp('due_at', { withTimezone: true }),
    // A class check only: the homework it checks. Its results confirm or
    // lower that homework's credit (lib/homework/grade.ts), never a grade of their own.
    checksSessionId: uuid('checks_session_id').references((): AnyPgColumn => sessions.id),
    // Orders a class's sessions on the dashboard, newest first. Sessions made
    // before this column read as made when it was added.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    // Codes are recycled: a code is unique only among sessions that are still
    // open, so today's ABC123 can be reused next month.
    uniqueIndex('sessions_open_code_idx')
      .on(table.code)
      .where(sql`${table.closesAt} is null`)
  ]
);

export const progressCodes = pgTable('progress_codes', {
  // Human-readable alphabet, no 0/O/1/I/l. A bearer credential for someone
  // else's practice progress, which is why entry is rate-limited.
  code: char('code', { length: 8 }).primaryKey(),
  state: jsonb('state').$type<PracticeProgress>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  // Exists so abandoned rows can be pruned later. Nothing prunes them yet.
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow()
});

export const attempts = pgTable(
  'attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id),
    // The roster entry's id (classes.students): what every lookup keys on.
    studentId: text('student_id').notNull(),
    // The name as it was when the attempt was made, never rewritten. Screens
    // show the roster's current name, and this one for a student no longer on it.
    studentName: text('student_name').notNull(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id),
    // An attempt records the version it was made against, never just the id.
    taskVersion: integer('task_version').notNull(),
    seed: bigint('seed', { mode: 'bigint' }),
    submittedAnswer: jsonb('submitted_answer').$type<Record<string, unknown>>(),
    passed: boolean('passed').notNull(),
    score: numeric('score'),
    hintsUsed: integer('hints_used').notNull().default(0),
    durationMs: integer('duration_ms'),
    // { pasted, edits, tooFast } — the teacher sees a flag and decides. The
    // system never accuses anyone.
    flags: jsonb('flags').$type<Record<string, unknown>>(),
    // A random id from a cookie, one per browser (docs/HOMEWORK.md, section 2):
    // shows the teacher how many devices worked under a name. Not a fingerprint.
    deviceId: text('device_id'),
    // The one field of an attempt that ever changes: a teacher cancels the
    // attempts one device made under a student's name (someone else worked as
    // them). A voided attempt counts for nothing and frees the try it used.
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index('attempts_session_student_idx').on(table.sessionId, table.studentId)]
);

/**
 * `lib/errors/`'s highest-value growth signal: a `PyError` no rule matched,
 * so the humanizer fell back to its calm generic message instead of a real
 * explanation (docs/AI_CONTEXT.md, "Error Humanization"). No student, session
 * or task reference on purpose — this is telemetry to grow the rule base
 * from, not an attempt record, and CLAUDE.md rule 8 rules out anything that
 * could identify who hit it.
 */
export const unmatchedErrors = pgTable('unmatched_errors', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Skulpt's exception type name and its own message text — see PyError.
  type: text('type').notNull(),
  message: text('message').notNull(),
  // The client's Date.now() when lib/errors/ first saw it.
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});
