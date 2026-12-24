/**
 * Task authoring writes — draft create/edit and the publish gate. Distinct
 * from lib/db/tasks.ts, which is the student-facing read side (published
 * rows only). A teacher route handler is the only caller (CLAUDE.md rule 4).
 *
 * A task can be freely edited while `status = 'draft'`. A published task is
 * never edited in place: a revision is opened (`tasks.revision`), edited and
 * published through the same gate, and only then copied into the live
 * columns (lib/task/revision.ts). Students read the live columns alone, so
 * an open revision is as invisible to them as a draft.
 *
 * `version` starts at 0 — a fresh draft has never been published — and
 * `publishTask` increments it, so a task's first publish lands on version 1,
 * matching content/seed-tasks/ (imported already published, at version 1
 * with no draft history). Each published revision adds one more.
 */
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Check } from '@/lib/checker';
import { normalizeTags, type TaskTag } from '@/lib/task/tags';
import type { Reference, RunCase, TaskPayload, TaskRevision, TaskStatus, TaskType } from '@/lib/task/types';
import { isUuid } from '@/lib/uuid';
import { getDb } from './client';
import { tasks, topics } from './schema';
import type { TaskRow } from './task-mapping';

export interface DraftTaskInput {
  slug: string;
  topicId: string;
  title: string;
  payload: TaskPayload;
  checks: Check[];
  /**
   * `code`/`fix` only. `undefined` leaves an existing value untouched on
   * update (the usual `Partial` meaning); `null` or `[]` explicitly clears
   * it to a single implicit no-stdin case, matching `tasks.cases`'s own
   * nullable column rather than the student-facing `Task.cases?: RunCase[]`
   * (lib/task/types.ts), which only ever needs "absent".
   */
  cases?: RunCase[] | null;
  hints: string[];
  difficulty: number;
  gradeTags: number[];
  /** lib/task/tags.ts. Absent on a draft edit: tags have their own route (`setTaskTags`). */
  tags?: TaskTag[];
}

/** True for a Postgres unique-violation — the slug is already taken. Drizzle wraps the driver's error as its `cause`. */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  return code === '23505' || isUniqueViolation(cause);
}

export async function createDraftTask(input: DraftTaskInput): Promise<{ id: string }> {
  const [row] = await getDb()
    .insert(tasks)
    .values({
      slug: input.slug,
      topicId: input.topicId,
      type: input.payload.type,
      title: input.title,
      payload: input.payload,
      checks: input.checks,
      cases: input.cases?.length ? input.cases : null,
      hints: input.hints,
      difficulty: input.difficulty,
      gradeTags: input.gradeTags,
      tags: normalizeTags(input.tags),
      version: 0,
      status: 'draft'
    })
    .returning({ id: tasks.id });
  return row;
}

export async function getTaskForAuthoring(id: string): Promise<TaskRow | null> {
  if (!isUuid(id)) return null;
  const [row] = await getDb().select().from(tasks).where(eq(tasks.id, id)).limit(1);
  return row ?? null;
}

export interface TaskListRow {
  id: string;
  slug: string;
  title: string;
  status: TaskStatus;
  version: number;
  topicSlug: string;
  topicTitle: string;
  type: TaskType;
  difficulty: number;
  gradeTags: number[];
  tags: TaskTag[];
  /** A published task with a revision open (lib/task/revision.ts) — unpublished changes waiting. */
  hasRevision: boolean;
}

/** Every task, draft and published, for the authoring list — never filtered by status like the student-facing queries. */
export async function listTasksForAuthoring(): Promise<TaskListRow[]> {
  const rows = await getDb()
    .select({
      id: tasks.id,
      slug: tasks.slug,
      title: tasks.title,
      status: tasks.status,
      version: tasks.version,
      topicSlug: topics.slug,
      topicTitle: topics.title,
      type: tasks.type,
      difficulty: tasks.difficulty,
      gradeTags: tasks.gradeTags,
      tags: tasks.tags,
      hasRevision: sql<boolean>`${tasks.revision} is not null`
    })
    .from(tasks)
    .innerJoin(topics, eq(tasks.topicId, topics.id))
    .orderBy(asc(topics.order), asc(tasks.slug));
  return rows.map((row) => ({ ...row, tags: normalizeTags(row.tags) }));
}

/** `null` when the task does not exist or is no longer a draft — a published task is not editable here. */
export async function updateDraftTask(
  id: string,
  input: Partial<Omit<DraftTaskInput, 'slug' | 'topicId'>>
): Promise<TaskRow | null> {
  const [row] = await getDb()
    .update(tasks)
    // `type` is a separate column, derived from `payload.type` — kept in sync
    // here rather than left to whatever the row already had.
    .set(input.payload ? { ...input, type: input.payload.type } : input)
    .where(and(eq(tasks.id, id), eq(tasks.status, 'draft')))
    .returning();
  return row ?? null;
}

/**
 * The publish gate itself lives in the route handler, which evaluates the
 * reference run before calling this — this function only ever performs a
 * publish that has already been decided. `null` means the task was not a
 * draft anymore (already published, or concurrently published elsewhere),
 * which the route handler reports rather than silently overwriting.
 */
export async function publishTask(id: string, reference: Reference | null): Promise<TaskRow | null> {
  const [row] = await getDb()
    .update(tasks)
    .set({ reference, status: 'published', version: sql`${tasks.version} + 1` })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'draft')))
    .returning();
  return row ?? null;
}

/**
 * Opens a revision of a published task, starting from `revision` (the live
 * fields, lib/task/revision.ts's `revisionFromRow`). `null` when the task is
 * not published or already has one open — the caller re-reads and reports.
 */
export async function startRevision(id: string, revision: TaskRevision): Promise<TaskRow | null> {
  const [row] = await getDb()
    .update(tasks)
    .set({ revision })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'published'), isNull(tasks.revision)))
    .returning();
  return row ?? null;
}

/**
 * Replaces an open revision with `next`, only if it still equals `expected`
 * (what the caller read and patched) — a save never lands on a revision that
 * changed, was published or was discarded in between. `null` when it did.
 */
export async function updateRevision(
  id: string,
  expected: TaskRevision,
  next: TaskRevision
): Promise<TaskRow | null> {
  const [row] = await getDb()
    .update(tasks)
    .set({ revision: next })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'published'), eq(tasks.revision, expected)))
    .returning();
  return row ?? null;
}

/** Drops an open revision; the live version is untouched. `false` when there was none. */
export async function discardRevision(id: string): Promise<boolean> {
  const rows = await getDb()
    .update(tasks)
    .set({ revision: null })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'published'), isNotNull(tasks.revision)))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

/**
 * Makes a revision the live version: its fields replace the columns, the
 * reference is the one the gate just accepted, the version goes up by one
 * and the revision closes. Like `publishTask`, the decision is the route
 * handler's; the write is guarded on the revision being exactly the one that
 * was judged, so a save racing the publish is reported (`null`), never
 * published unchecked.
 */
export async function publishRevision(
  id: string,
  revision: TaskRevision,
  reference: Reference | null
): Promise<TaskRow | null> {
  const [row] = await getDb()
    .update(tasks)
    .set({
      title: revision.title,
      payload: revision.payload,
      type: revision.payload.type,
      checks: revision.checks,
      cases: revision.cases && revision.cases.length > 0 ? revision.cases : null,
      hints: revision.hints,
      difficulty: revision.difficulty,
      gradeTags: revision.gradeTags,
      reference,
      revision: null,
      version: sql`${tasks.version} + 1`
    })
    .where(and(eq(tasks.id, id), eq(tasks.status, 'published'), eq(tasks.revision, revision)))
    .returning();
  return row ?? null;
}

/**
 * Sets a task's tags, whatever its status. Tags say what kind of work a task
 * is, for choosing it — nothing a student answers depends on them — so a
 * published task takes the change at once, with no new version. `false` when
 * the task does not exist.
 */
export async function setTaskTags(id: string, tags: TaskTag[]): Promise<boolean> {
  if (!isUuid(id)) return false;
  const rows = await getDb()
    .update(tasks)
    .set({ tags: normalizeTags(tags) })
    .where(eq(tasks.id, id))
    .returning({ id: tasks.id });
  return rows.length > 0;
}
