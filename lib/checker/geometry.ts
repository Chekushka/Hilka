/**
 * Turtle comparison.
 *
 * Never compare command logs: right(90) and left(270) draw the same picture and
 * log differently, and failing a correct-but-different solution is exactly the
 * event that makes a reluctant student close the tab. Compare normalized
 * segment sets instead — round coordinates, order each segment's endpoints
 * canonically, drop zero-length segments, deduplicate, compare as sets.
 */
import type { Segment } from '@/lib/runner';
import type { ShapeNormalization } from './types';

const DEFAULT_TOLERANCE = 1;

/** Above this, `shapesMatch` tries equal directions only once. Far more than any task in the curriculum draws. */
const MANY_SEGMENTS = 1000;

function roundTo(value: number, tolerance: number): number {
  return Math.round(value / tolerance) * tolerance;
}

/**
 * A segment as a canonical string, so a set comparison is a string comparison.
 * Null for a zero-length one: a pen that moved nowhere is not a line.
 */
function key(x1: number, y1: number, x2: number, y2: number, tolerance: number): string | null {
  const ax = roundTo(x1, tolerance);
  const ay = roundTo(y1, tolerance);
  const bx = roundTo(x2, tolerance);
  const by = roundTo(y2, tolerance);
  if (ax === bx && ay === by) return null;
  const forward = ax < bx || (ax === bx && ay <= by);
  return forward ? `${ax},${ay}|${bx},${by}` : `${bx},${by}|${ax},${ay}`;
}

export function normalizeSegments(segments: Segment[], tolerance = DEFAULT_TOLERANCE): string[] {
  const seen = new Set<string>();
  for (const s of segments) {
    const k = key(s.x1, s.y1, s.x2, s.y2, tolerance);
    if (k !== null) seen.add(k);
  }
  return [...seen].sort();
}

export function segmentLength(s: Segment): number {
  return Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
}

export function totalLength(segments: Segment[]): number {
  return segments.reduce((sum, s) => sum + segmentLength(s), 0);
}

/** [minX, minY, maxX, maxY]; a zero box for an empty drawing. */
export function boundingBox(segments: Segment[]): [number, number, number, number] {
  if (segments.length === 0) {
    return [0, 0, 0, 0];
  }
  // A loop, not Math.min(...xs): spreading a very long drawing overflows the stack.
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of segments) {
    minX = Math.min(minX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2);
    maxX = Math.max(maxX, s.x1, s.x2);
    maxY = Math.max(maxY, s.y1, s.y2);
  }
  return [minX, minY, maxX, maxY];
}

/** Shifts a drawing so its bounding box starts at the origin. */
function translateToOrigin(segments: Segment[]): Segment[] {
  const [minX, minY] = boundingBox(segments);
  return segments.map((s) => ({ ...s, x1: s.x1 - minX, y1: s.y1 - minY, x2: s.x2 - minX, y2: s.y2 - minY }));
}

/**
 * Is the drawing closed — does every endpoint meet another endpoint? True for a
 * square or a triangle, false for a line or an unfinished shape.
 */
export function isClosed(segments: Segment[], tolerance = DEFAULT_TOLERANCE): boolean {
  if (segments.length === 0) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const s of segments) {
    for (const [x, y] of [[s.x1, s.y1], [s.x2, s.y2]]) {
      const at = `${roundTo(x, tolerance)},${roundTo(y, tolerance)}`;
      counts.set(at, (counts.get(at) ?? 0) + 1);
    }
  }
  return [...counts.values()].every((count) => count % 2 === 0);
}

export interface ShapeCompareOptions {
  tolerance?: number;
  normalize?: ShapeNormalization[];
}

/**
 * True when the student's drawing matches the reference.
 *
 * 'translate' forgives a different starting position, 'rotate' a different
 * starting heading, 'scale' a different size. Rotation is searched rather than
 * derived: every angle that could align one of the student's segments with the
 * reference's first segment is tried; a derived-angle shortcut would fail on
 * shapes with symmetry. A wrong angle is dropped at the first segment the
 * reference does not have, and a very long drawing tries each direction once —
 * a program may leave thousands of segments (lib/runner/limits.ts), and trying
 * every one of them in full kept the page busy for minutes.
 */
export function shapesMatch(
  student: Segment[],
  reference: Segment[],
  options: ShapeCompareOptions = {}
): boolean {
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const allow = new Set(options.normalize ?? []);
  const target = new Set(
    normalizeSegments(allow.has('translate') ? translateToOrigin(reference) : reference, tolerance)
  );

  let scale = 1;
  if (allow.has('scale')) {
    const studentLength = totalLength(student);
    const referenceLength = totalLength(reference);
    if (studentLength === 0) {
      return target.size === 0;
    }
    scale = referenceLength / studentLength;
  }

  let angles: number[] = [0];
  if (allow.has('rotate') && reference.length > 0) {
    const referenceAngle = Math.atan2(
      reference[0].y2 - reference[0].y1,
      reference[0].x2 - reference[0].x1
    );
    for (const s of student) {
      const studentAngle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
      // Both directions, because a segment's endpoints carry no direction once
      // normalized: a side drawn backwards is the same side.
      angles.push(referenceAngle - studentAngle, referenceAngle - studentAngle + Math.PI);
    }
  }

  if (student.length > MANY_SEGMENTS) {
    angles = [...new Map(angles.map((angle) => [Math.round(angle * 1e9), angle])).values()];
  }

  return angles.some((angle) => matchesTurned(student, angle, scale, allow.has('translate'), target, tolerance));
}

/**
 * Whether a drawing, turned and scaled (and moved to the origin), normalizes to
 * exactly `target`. Works on bare numbers and gives up at the first segment
 * that is not in `target`, because it runs once per direction tried.
 */
function matchesTurned(
  segments: Segment[],
  angle: number,
  scale: number,
  toOrigin: boolean,
  target: Set<string>,
  tolerance: number
): boolean {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const moveX = (x: number, y: number) => (x * cos - y * sin) * scale;
  const moveY = (x: number, y: number) => (x * sin + y * cos) * scale;
  let minX = 0;
  let minY = 0;
  if (toOrigin && segments.length > 0) {
    minX = minY = Infinity;
    for (const s of segments) {
      minX = Math.min(minX, moveX(s.x1, s.y1), moveX(s.x2, s.y2));
      minY = Math.min(minY, moveY(s.x1, s.y1), moveY(s.x2, s.y2));
    }
  }
  const seen = new Set<string>();
  for (const s of segments) {
    const k = key(
      moveX(s.x1, s.y1) - minX,
      moveY(s.x1, s.y1) - minY,
      moveX(s.x2, s.y2) - minX,
      moveY(s.x2, s.y2) - minY,
      tolerance
    );
    if (k === null) continue;
    if (!target.has(k)) return false;
    seen.add(k);
  }
  return seen.size === target.size;
}

/** Every required segment is present somewhere in the student's drawing. */
export function shapeContains(
  student: Segment[],
  required: Segment[],
  tolerance = DEFAULT_TOLERANCE
): boolean {
  const present = new Set(normalizeSegments(student, tolerance));
  return normalizeSegments(required, tolerance).every((k) => present.has(k));
}
