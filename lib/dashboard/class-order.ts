/**
 * The order of a teacher's classes on the dashboard and in the session
 * builder. Pure.
 *
 * Class titles are free text a teacher types ("7-А", "8 Б", "10-В"), so names
 * are compared the Ukrainian way with numbers as numbers: "9-А" before "10-А".
 */

export type ClassSort = 'grade' | 'name' | 'recent';

export const CLASS_SORTS: readonly ClassSort[] = ['name', 'grade', 'recent'];
/** Titles usually start with the grade ("7-А"), so by name is grade by grade too. */
export const DEFAULT_CLASS_SORT: ClassSort = 'name';

/** The teacher's chosen order, remembered in the browser — a preference, nothing about students. */
export const CLASS_SORT_COOKIE_NAME = 'hilka_class_sort';
export const CLASS_SORT_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;

export function parseClassSort(value: string | undefined | null): ClassSort {
  return CLASS_SORTS.find((sort) => sort === value) ?? DEFAULT_CLASS_SORT;
}

export interface OrderableClass {
  id: string;
  title: string;
  grade: number | null;
  /** ISO time of the class's newest session; null or absent for a class with none. */
  lastActivityAt?: string | null;
}

const collator = new Intl.Collator('uk', { numeric: true, sensitivity: 'base' });

export function compareClassTitles(a: string, b: string): number {
  return collator.compare(a.trim(), b.trim());
}

function byTitle(a: OrderableClass, b: OrderableClass): number {
  return compareClassTitles(a.title, b.title) || a.id.localeCompare(b.id);
}

/** A class with no grade goes after those with one. */
function byGrade(a: OrderableClass, b: OrderableClass): number {
  if (a.grade === b.grade) return 0;
  if (a.grade === null) return 1;
  if (b.grade === null) return -1;
  return a.grade - b.grade;
}

/** Newest session first; a class with none goes last. ISO strings in UTC compare as times. */
function byRecent(a: OrderableClass, b: OrderableClass): number {
  const left = a.lastActivityAt ?? null;
  const right = b.lastActivityAt ?? null;
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? 1 : -1;
}

/** A sorted copy; ties fall back to the title, then the id, so the order never jumps between visits. */
export function sortClasses<T extends OrderableClass>(classes: readonly T[], sort: ClassSort): T[] {
  const primary = sort === 'grade' ? byGrade : sort === 'recent' ? byRecent : null;
  return [...classes].sort((a, b) => (primary ? primary(a, b) : 0) || byTitle(a, b));
}

/**
 * Sessions the overview shows of each class, newest first, before «all
 * sessions». Not "open ones first": sessions are rarely closed by hand, so
 * nearly all of them read as open.
 */
export const OVERVIEW_SESSION_LIMIT = 3;
