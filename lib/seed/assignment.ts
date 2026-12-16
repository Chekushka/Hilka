/**
 * Which of a session's tasks a student gets, and in what order
 * (docs/HOMEWORK.md, section 5, "A task pool per student" and "Shuffle").
 * With a pool size K, each student gets K of the teacher's tasks, chosen by a
 * seeded RNG — neighbours can still help each other learn, but cannot hand
 * over a complete set. With separate pools (the builder makes one per task
 * type: "15 of the 20 quiz tasks, 3 of the 6 code tasks"), each pool is drawn
 * on its own, and a task in no pool goes to everyone. With shuffle, each student meets their tasks in their
 * own order. Both are derived from the session and the student's seed key
 * (lib/classes/roster.ts, `seedKeyOf`), like a variant's seed: the same student always gets the same tasks in the same
 * order, on any device, and the teacher's report reproduces it.
 *
 * Pure, and shared by the room, `POST /api/attempts` and the dashboard, so the
 * three can never disagree about who was given what.
 */
import { createRng, deriveSeed, type Rng } from './prng';

/** Some of the session's tasks, of which each student gets `size`. */
export interface TaskPool {
  /** Names the pool and seeds its draw, so pools never draw alike: the task type, in sessions. */
  key: string;
  size: number;
  taskIds: string[];
}

export interface AssignmentRule {
  /** How many tasks each student gets; null (or at least the task count) for all of them. Unused with `pools`. */
  poolSize: number | null;
  /** Separate pools; when any is given, they replace `poolSize`. Empty for none. */
  pools: readonly TaskPool[];
  shuffle: boolean;
}

/** Whether some student may be given fewer than all of `taskIds`. */
export function hasPool(rule: AssignmentRule, taskIds: readonly string[]): boolean {
  if (rule.pools.length > 0) {
    return rule.pools.some((pool) => pool.size < pool.taskIds.filter((id) => taskIds.includes(id)).length);
  }
  return rule.poolSize !== null && rule.poolSize > 0 && rule.poolSize < taskIds.length;
}

// Not task ids, so they never collide with a variant's seed for a real task.
const POOL_KEY = '\u0001pool';
const ORDER_KEY = '\u0001order';

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The student's task ids, in the order they meet them. Without a pool or shuffle, the teacher's list as is. */
export function assignTasks(
  taskIds: readonly string[],
  sessionId: string,
  seedKey: string,
  rule: AssignmentRule
): string[] {
  let assigned = [...taskIds];
  if (rule.pools.length > 0) {
    const dropped = new Set<string>();
    for (const pool of rule.pools) {
      const members = pool.taskIds.filter((id) => taskIds.includes(id));
      if (pool.size >= members.length) continue;
      const rng = createRng(deriveSeed(sessionId, seedKey, `${POOL_KEY}\u0001${pool.key}`));
      const chosen = new Set(shuffled(members, rng).slice(0, Math.max(0, pool.size)));
      members.filter((id) => !chosen.has(id)).forEach((id) => dropped.add(id));
    }
    assigned = taskIds.filter((taskId) => !dropped.has(taskId));
  } else if (rule.poolSize !== null && rule.poolSize > 0 && rule.poolSize < taskIds.length) {
    const chosen = new Set(
      shuffled(taskIds, createRng(deriveSeed(sessionId, seedKey, POOL_KEY))).slice(0, rule.poolSize)
    );
    // Kept in the teacher's order: the pool decides which, not when.
    assigned = taskIds.filter((taskId) => chosen.has(taskId));
  }
  if (rule.shuffle) {
    assigned = shuffled(assigned, createRng(deriveSeed(sessionId, seedKey, ORDER_KEY)));
  }
  return assigned;
}
