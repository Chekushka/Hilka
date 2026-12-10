/**
 * What a request to create a session must carry — the session builder's form
 * (POST /api/sessions) and the MCP `create_session` tool (app/api/mcp) both.
 * Pure: the shape check only. What the database must confirm (the classes
 * are the caller's, the tasks are published, the students are on the roster)
 * is lib/db/session-authoring.ts's `createSessionsForTeacher`.
 */
import type { SessionMode } from './types';

/** More classes than any teacher has; a bound on the work one request can ask for. */
export const MAX_CLASSES_PER_REQUEST = 20;

export interface CreateSessionRequest {
  /** Every class to create the session for, the first one leading. */
  classIds: string[];
  mode: SessionMode;
  kind: 'lesson' | 'homework';
  taskIds: string[];
  timeLimitS: number | null;
  hintsEnabled: boolean;
  shuffle: boolean;
  /** Each student gets this many of the tasks (lib/seed/assignment.ts); null for all. */
  poolSize: number | null;
  /** Homework: ISO deadline, required. */
  dueAt: string | null;
  /** Homework: tasks offered once a point is lost. */
  improvementTaskIds: string[];
  /** Routes (lib/session/routes.ts): extra tasks for the support and extension routes, and who is on which. */
  supportTaskIds: string[];
  extensionTaskIds: string[];
  studentRoutes: unknown;
  /** The class race (lib/game/race.ts); ignored for homework. */
  game: boolean;
  /** Pasting code into the editor is allowed (lib/task/paste-guard.ts); off unless sent as true. */
  allowPaste: boolean;
}

const isIdList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string');

const optionalIdList = (value: unknown): string[] | null => (value === undefined ? [] : isIdList(value) ? value : null);

/**
 * The request in its one canonical form, or null when it is malformed. Older
 * builder clients send `classId` instead of `classIds` and no `kind` (a lesson).
 */
export function parseCreateSessionRequest(body: unknown): CreateSessionRequest | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as Record<string, unknown>;

  const classIds = isIdList(b.classIds)
    ? b.classIds
    : typeof b.classId === 'string' && b.classId.length > 0
      ? [b.classId]
      : null;
  if (!classIds || classIds.length === 0 || classIds.length > MAX_CLASSES_PER_REQUEST) return null;
  if (classIds.some((id) => id.length === 0)) return null;

  if (b.mode !== 'practice' && b.mode !== 'graded') return null;
  if (b.kind !== undefined && b.kind !== 'lesson' && b.kind !== 'homework') return null;
  if (!isIdList(b.taskIds)) return null;
  if (!(b.timeLimitS === null || (typeof b.timeLimitS === 'number' && b.timeLimitS > 0))) return null;
  if (typeof b.hintsEnabled !== 'boolean' || typeof b.shuffle !== 'boolean') return null;
  if (
    !(
      b.poolSize === undefined ||
      b.poolSize === null ||
      (typeof b.poolSize === 'number' && Number.isInteger(b.poolSize) && b.poolSize > 0)
    )
  ) {
    return null;
  }
  if (
    !(b.dueAt === undefined || b.dueAt === null || (typeof b.dueAt === 'string' && !Number.isNaN(Date.parse(b.dueAt))))
  ) {
    return null;
  }
  const improvementTaskIds = optionalIdList(b.improvementTaskIds);
  const supportTaskIds = optionalIdList(b.supportTaskIds);
  const extensionTaskIds = optionalIdList(b.extensionTaskIds);
  if (!improvementTaskIds || !supportTaskIds || !extensionTaskIds) return null;
  if (!(b.studentRoutes === undefined || (typeof b.studentRoutes === 'object' && b.studentRoutes !== null))) return null;
  if (!(b.game === undefined || typeof b.game === 'boolean')) return null;
  if (!(b.allowPaste === undefined || typeof b.allowPaste === 'boolean')) return null;

  return {
    classIds: [...new Set(classIds)],
    mode: b.mode,
    kind: b.kind ?? 'lesson',
    taskIds: b.taskIds,
    timeLimitS: b.timeLimitS,
    hintsEnabled: b.hintsEnabled,
    shuffle: b.shuffle,
    poolSize: (b.poolSize as number | null | undefined) ?? null,
    dueAt: (b.dueAt as string | null | undefined) ?? null,
    improvementTaskIds,
    supportTaskIds,
    extensionTaskIds,
    studentRoutes: b.studentRoutes ?? {},
    game: b.game === true,
    allowPaste: b.allowPaste === true
  };
}
