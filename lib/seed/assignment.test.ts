import { describe, expect, it } from 'vitest';
import { assignTasks, hasPool, type AssignmentRule } from './assignment';

const TASKS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const NAMES = ['Олена', 'Тарас', 'Соломія', 'Ігор', 'Марко', 'Яна', 'Богдан', 'Ліза', 'Максим', 'Софія'];

describe('assignTasks', () => {
  it('leaves the teacher’s list as is with no pool and no shuffle', () => {
    expect(assignTasks(TASKS, 's1', 'Олена', { poolSize: null, shuffle: false, pools: [] })).toEqual(TASKS);
    expect(assignTasks(TASKS, 's1', 'Олена', { poolSize: 8, shuffle: false, pools: [] })).toEqual(TASKS);
    expect(assignTasks(TASKS, 's1', 'Олена', { poolSize: 20, shuffle: false, pools: [] })).toEqual(TASKS);
  });

  it('gives the same student the same tasks in the same order every time', () => {
    const rule = { poolSize: 5, shuffle: true, pools: [] };
    const first = assignTasks(TASKS, 's1', 'Олена', rule);
    for (let i = 0; i < 5; i += 1) expect(assignTasks(TASKS, 's1', 'Олена', rule)).toEqual(first);
  });

  it('gives each student K of the tasks, in the teacher’s order, and not everyone the same K', () => {
    const pools = NAMES.map((name) => assignTasks(TASKS, 's1', name, { poolSize: 5, shuffle: false, pools: [] }));
    for (const pool of pools) {
      expect(pool).toHaveLength(5);
      expect(new Set(pool).size).toBe(5);
      expect(pool).toEqual(TASKS.filter((task) => pool.includes(task)));
    }
    expect(new Set(pools.map((pool) => pool.join())).size).toBeGreaterThan(1);
  });

  it('shuffles each student’s order, the same tasks either way', () => {
    const orders = NAMES.map((name) => assignTasks(TASKS, 's1', name, { poolSize: null, shuffle: true, pools: [] }));
    for (const order of orders) expect([...order].sort()).toEqual(TASKS);
    expect(new Set(orders.map((order) => order.join())).size).toBeGreaterThan(1);
  });

  it('draws differently in another session', () => {
    const rule = { poolSize: 3, shuffle: true, pools: [] };
    const here = NAMES.map((name) => assignTasks(TASKS, 's1', name, rule).join());
    const there = NAMES.map((name) => assignTasks(TASKS, 's2', name, rule).join());
    expect(here).not.toEqual(there);
  });

  it('does not change which tasks a student gets when shuffle is switched on', () => {
    const plain = assignTasks(TASKS, 's1', 'Тарас', { poolSize: 4, shuffle: false, pools: [] });
    const mixed = assignTasks(TASKS, 's1', 'Тарас', { poolSize: 4, shuffle: true, pools: [] });
    expect([...mixed].sort()).toEqual([...plain].sort());
  });

  describe('separate pools', () => {
    // Eight quiz tasks q1..q8, three code tasks c1..c3, and one parsons task in no pool.
    const QUIZ = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8'];
    const CODE = ['c1', 'c2', 'c3'];
    const ALL = ['q1', 'c1', 'q2', 'q3', 'p1', 'c2', 'q4', 'q5', 'q6', 'c3', 'q7', 'q8'];
    const rule: AssignmentRule = {
      poolSize: null,
      pools: [
        { key: 'quiz', size: 5, taskIds: QUIZ },
        { key: 'code', size: 1, taskIds: CODE }
      ],
      shuffle: false
    };

    it('gives each student K of each pool, every task outside a pool, in the teacher’s order', () => {
      for (const name of NAMES) {
        const own = assignTasks(ALL, 's1', name, rule);
        expect(own.filter((id) => QUIZ.includes(id))).toHaveLength(5);
        expect(own.filter((id) => CODE.includes(id))).toHaveLength(1);
        expect(own).toContain('p1');
        expect(own).toEqual(ALL.filter((id) => own.includes(id)));
      }
    });

    it('gives the same student the same tasks every time, and not everyone the same', () => {
      const first = assignTasks(ALL, 's1', 'Олена', { ...rule, shuffle: true });
      for (let i = 0; i < 5; i += 1) expect(assignTasks(ALL, 's1', 'Олена', { ...rule, shuffle: true })).toEqual(first);
      const sets = NAMES.map((name) => assignTasks(ALL, 's1', name, rule).join());
      expect(new Set(sets).size).toBeGreaterThan(1);
    });

    it('draws each pool on its own: one pool’s draw does not move when another pool changes', () => {
      const wider: AssignmentRule = { ...rule, pools: [rule.pools[0], { key: 'code', size: 2, taskIds: CODE }] };
      for (const name of NAMES) {
        const quizHere = assignTasks(ALL, 's1', name, rule).filter((id) => QUIZ.includes(id));
        const quizThere = assignTasks(ALL, 's1', name, wider).filter((id) => QUIZ.includes(id));
        expect(quizThere).toEqual(quizHere);
      }
    });

    it('ignores the common pool size once separate pools are given, and a pool as large as its tasks', () => {
      const whole: AssignmentRule = { poolSize: 2, pools: [{ key: 'code', size: 3, taskIds: CODE }], shuffle: false };
      expect(assignTasks(ALL, 's1', 'Тарас', whole)).toEqual(ALL);
      expect(hasPool(whole, ALL)).toBe(false);
      expect(hasPool(rule, ALL)).toBe(true);
      expect(hasPool({ poolSize: 3, pools: [], shuffle: false }, ALL)).toBe(true);
      expect(hasPool({ poolSize: null, pools: [], shuffle: true }, ALL)).toBe(false);
    });

    it('leaves a common pool’s draw as it was before separate pools existed', () => {
      // Pinned from the code before separate pools: sessions made with a common pool keep every student's tasks.
      const common: AssignmentRule = { poolSize: 5, pools: [], shuffle: true };
      expect(assignTasks(TASKS, 's1', 'Олена', common)).toEqual(['c', 'h', 'a', 'g', 'f']);
      expect(assignTasks(TASKS, 's1', 'Тарас', common)).toEqual(['g', 'd', 'e', 'h', 'b']);
      expect(assignTasks(TASKS, 's1', 'Яна', common)).toEqual(['f', 'b', 'c', 'd', 'e']);
    });
  });
});
