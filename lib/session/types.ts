/**
 * The session join contract: what the join screen and the session runner see,
 * and what the session builder (components/authoring/SessionBuilderForm.tsx)
 * produces.
 */

import type { RosterStudent } from '@/lib/classes/roster';
import type { AssignmentRule } from '@/lib/seed';
import type { Criterion } from '@/lib/task/criteria';
import type { Task, TaskType } from '@/lib/task/types';

export type SessionMode = 'practice' | 'graded';

/**
 * A lesson in class, homework over several days, or a class check of a
 * homework — a short graded session in class that confirms the homework was
 * the student's own (docs/HOMEWORK.md, section 4a).
 */
export type SessionKind = 'lesson' | 'homework' | 'check';

export interface SessionTaskSummary {
  id: string;
  slug: string;
  title: string;
  /** 1..5 — weighs the task in a graded session's suggested grade (lib/grading/). */
  difficulty: number;
}

/** A session task as the student's room sees it: enough to apply the file-delivery sequencing rule (lib/task/prerequisite.ts). */
export interface JoinedSessionTask extends SessionTaskSummary {
  type: TaskType;
  topicId: string;
  fileDelivery: boolean;
}

/** What a student sees after entering a valid, still-open session code. */
export interface JoinedSession {
  id: string;
  mode: SessionMode;
  kind: SessionKind;
  roster: RosterStudent[];
  tasks: JoinedSessionTask[];
  /** Homework only: offered once a point is lost (lib/homework/rules.ts). */
  improvementTasks: JoinedSessionTask[];
  hintsEnabled: boolean;
  timeLimitS: number | null;
  /** Which of `tasks` each student gets, and in what order (lib/seed/assignment.ts). */
  assignment: AssignmentRule;
  /** Homework only, ISO. Late work is still accepted, for less (lib/homework/rules.ts, `lateCredit`). */
  dueAt: string | null;
  /** The class race is on (lib/game/race.ts): the room shows the leaderboard card. */
  game: boolean;
  /** Pasting code into the editor is allowed; when not, it is refused (lib/task/paste-guard.ts). */
  allowPaste: boolean;
}

/** One of the student's own attempts, as the room reads them back (`GET /api/sessions/[code]/me`). */
export interface OwnAttempt {
  id: string;
  taskId: string;
  passed: boolean;
  score: number | null;
  hintsUsed: number;
  createdAt: string;
}

/** What the room restores on entry, on any device, any day. */
export interface OwnSessionState {
  /** Not voided, oldest first. */
  attempts: OwnAttempt[];
  /** Someone worked under this name from another browser (lib/homework/devices.ts). */
  usedElsewhere: boolean;
  /**
   * This student's route tasks (lib/session/routes.ts), in the teacher's order;
   * empty without a route. Sent per student, so no browser learns another's route.
   */
  routeTasks: JoinedSessionTask[];
  /** Whether the route tasks come before the main ones (a support route). */
  routeTasksFirst: boolean;
  /** Whole seconds left of the session's time limit; null without one, or before the student's first task (lib/session/time-limit.ts). */
  timeLeftS: number | null;
}

/** One task as the room gets it (`GET /api/sessions/[code]/tasks/[taskId]`). */
export interface SessionTaskPayload {
  /** Without the answer where the server is the judge (lib/task/judge.ts, `withoutAnswer`). */
  task: Task;
  /** What it is judged on (lib/task/criteria.ts), read from the checks before they were left out. */
  criteria: Criterion[];
  /** As in `OwnSessionState`; opening the first task is what starts the clock. */
  timeLeftS: number | null;
}

/** What the workspace reports once a Check completes, for the attempts table. */
export interface AttemptInput {
  /**
   * A uuid minted by the browser, the stored row's id: sending the same attempt
   * again stores it once (lib/session/outbox.ts). Absent from a page loaded
   * before it existed; the database mints one then.
   */
  id?: string;
  sessionId: string;
  /** The roster entry's id (lib/classes/roster.ts). */
  studentId: string;
  taskId: string;
  taskVersion: number;
  submittedAnswer: Record<string, unknown>;
  /** The browser's own verdict. Absent where the server is the judge (lib/task/judge.ts). */
  passed?: boolean;
  /** 0..1, see AttemptOutcome.score. */
  score?: number;
  hintsUsed: number;
  durationMs: number;
  /** Paste and edit counts (lib/task/activity.ts); kept for homework only. Untrusted, parsed by the route. */
  activity?: unknown;
  /** How long the answer waited in the browser before this send (lib/session/time-limit.ts, `arrivalOf`). */
  waitedMs?: number;
}
