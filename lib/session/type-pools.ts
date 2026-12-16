/**
 * Separate pools by task type (lib/seed/assignment.ts): the teacher asks for
 * "15 of the quiz tasks and 3 of the code tasks", and the session stores one
 * pool per named type with the tasks of that type it holds — so a later edit
 * of a task's type never moves anyone's draw. Pure.
 */
import type { TaskPool } from '@/lib/seed';
import { TASK_TYPES, type TaskType } from '@/lib/task/types';

/**
 * The pools for `taskIds`, in a fixed type order. A type with no task here, or
 * no fewer tasks than its size, is no pool: everyone gets all of it.
 */
export function poolsByTaskType(
  taskIds: readonly string[],
  typeOf: ReadonlyMap<string, TaskType>,
  sizes: Partial<Record<TaskType, number>>
): TaskPool[] {
  return TASK_TYPES.flatMap((type) => {
    const size = sizes[type];
    if (size === undefined) return [];
    const members = taskIds.filter((id) => typeOf.get(id) === type);
    return size < members.length ? [{ key: type, size, taskIds: members }] : [];
  });
}
