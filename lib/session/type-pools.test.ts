import { describe, expect, it } from 'vitest';
import type { TaskType } from '@/lib/task/types';
import { poolsByTaskType } from './type-pools';

const types = new Map<string, TaskType>([
  ['q1', 'quiz'],
  ['c1', 'code'],
  ['q2', 'quiz'],
  ['q3', 'quiz'],
  ['c2', 'code'],
  ['p1', 'parsons']
]);
const ids = [...types.keys()];

describe('poolsByTaskType', () => {
  it('makes one pool per named type, with that type’s tasks in the teacher’s order', () => {
    expect(poolsByTaskType(ids, types, { code: 1, quiz: 2 })).toEqual([
      { key: 'quiz', size: 2, taskIds: ['q1', 'q2', 'q3'] },
      { key: 'code', size: 1, taskIds: ['c1', 'c2'] }
    ]);
  });

  it('makes no pool for a type with no fewer tasks than its size, or with none at all', () => {
    expect(poolsByTaskType(ids, types, { quiz: 3, parsons: 1, fix: 2 })).toEqual([]);
  });

  it('leaves out a task whose type is unknown', () => {
    expect(poolsByTaskType([...ids, 'gone'], types, { quiz: 1 })).toEqual([{ key: 'quiz', size: 1, taskIds: ['q1', 'q2', 'q3'] }]);
  });
});
