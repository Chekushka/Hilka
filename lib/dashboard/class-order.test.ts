import { describe, expect, it } from 'vitest';
import { compareClassTitles, parseClassSort, sortClasses, type OrderableClass } from './class-order';

function klass(id: string, title: string, grade: number | null, lastActivityAt: string | null = null): OrderableClass {
  return { id, title, grade, lastActivityAt };
}

const titles = (list: OrderableClass[]) => list.map((entry) => entry.title);

describe('parseClassSort', () => {
  it('keeps a known order and falls back to by name for anything else', () => {
    expect(parseClassSort('name')).toBe('name');
    expect(parseClassSort('recent')).toBe('recent');
    expect(parseClassSort('grade')).toBe('grade');
    expect(parseClassSort('nonsense')).toBe('name');
    expect(parseClassSort(undefined)).toBe('name');
    expect(parseClassSort(null)).toBe('name');
  });
});

describe('compareClassTitles', () => {
  it('reads numbers as numbers and letters in the Ukrainian alphabet', () => {
    const sorted = ['10-А', '9-Б', '9-А', '7-Є', '7-Д', '7-Ж'].sort(compareClassTitles);
    expect(sorted).toEqual(['7-Д', '7-Є', '7-Ж', '9-А', '9-Б', '10-А']);
  });

  it('ignores case and surrounding spaces', () => {
    expect(compareClassTitles(' 8-а', '8-А')).toBe(0);
  });
});

describe('sortClasses', () => {
  const classes = [
    klass('1', '8-Б', 8, '2026-11-02T09:00:00.000Z'),
    klass('2', 'Гурток', null, '2026-12-01T09:00:00.000Z'),
    klass('3', '7-А', 7, null),
    klass('4', '8-А', 8, '2026-11-20T09:00:00.000Z'),
    klass('5', 'Вибірковий 9', 9, '2026-10-01T09:00:00.000Z'),
    klass('6', '7-Б', 7, '2026-11-20T09:00:00.000Z')
  ];

  it('by grade: grade by grade, titles within one, no grade last', () => {
    expect(titles(sortClasses(classes, 'grade'))).toEqual(['7-А', '7-Б', '8-А', '8-Б', 'Вибірковий 9', 'Гурток']);
  });

  it('by name: titles only', () => {
    expect(titles(sortClasses(classes, 'name'))).toEqual(['7-А', '7-Б', '8-А', '8-Б', 'Вибірковий 9', 'Гурток']);
    expect(titles(sortClasses([klass('a', 'Б', 7), klass('b', 'А', 9)], 'name'))).toEqual(['А', 'Б']);
  });

  it('by recent: newest session first, a tie by title, a class without sessions last', () => {
    expect(titles(sortClasses(classes, 'recent'))).toEqual(['Гурток', '7-Б', '8-А', '8-Б', 'Вибірковий 9', '7-А']);
  });

  it('two classes with the same title keep one order', () => {
    const twins = [klass('b', '7-А', 7), klass('a', '7-А', 7)];
    expect(sortClasses(twins, 'name').map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(sortClasses([...twins].reverse(), 'name').map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('leaves the input as it was', () => {
    const copy = [...classes];
    sortClasses(classes, 'recent');
    expect(classes).toEqual(copy);
  });
});
