/**
 * Parsons payload → the draggable pool, and the canonical correct ordering.
 *
 * Nothing here executes: `payload.lines` is already stored in the correct
 * order, so that order — rather than a run of a reference solution — is what
 * the publish gate in app/api/tasks/[id]/publish/route.ts checks against
 * (CLAUDE.md rule 5's counterpart for a task type with no code to run).
 */
import type { Submission } from '@/lib/checker';
import type { ParsonsPayload } from './types';

export interface ParsonsPoolItem {
  /** Position in `payload.lines` for a real line; `lines.length + i` for `distractors[i]` — two disjoint ranges, so a distractor can never collide with a real line's index. */
  poolIndex: number;
  text: string;
  indent: number;
  isDistractor: boolean;
}

/** Every line and distractor, addressable by a single `poolIndex`. */
export function parsonsPool(payload: ParsonsPayload): ParsonsPoolItem[] {
  const lines = payload.lines.map((line, index) => ({
    poolIndex: index,
    text: line.text,
    indent: line.indent,
    isDistractor: false
  }));
  const distractors = (payload.distractors ?? []).map((text, index) => ({
    poolIndex: payload.lines.length + index,
    text,
    indent: 0,
    isDistractor: true
  }));
  return [...lines, ...distractors];
}

/** The only ordering that should ever pass — `payload.lines` in its own order, no distractors. */
export function parsonsCanonicalSubmission(payload: ParsonsPayload): Submission {
  return {
    orderedLines: payload.lines.map((line, index) => ({ index, indent: line.indent }))
  };
}

/** A line as the student meets it: an id with no meaning, its text, and its indent where that is shown. */
export interface ParsonsBankItem {
  /** Position in the bank (`parsonsBank`), not in the program. */
  bankIndex: number;
  text: string;
  /** Always 0 in `'chosen'` mode, where the indent is part of the answer. */
  indent: number;
}

/** The pool sorted by what the student can see, so neither its order nor its numbers say where a line belongs. */
function sortedPool(payload: ParsonsPayload): ParsonsPoolItem[] {
  const seen = parsonsPool(payload).map((item) => (payload.indentMode === 'chosen' ? { ...item, indent: 0 } : item));
  // By code unit, not by locale: the server and every browser must agree. The sort is stable.
  return seen.sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : a.indent - b.indent));
}

/** The lines and distractors a student picks from, numbered in an order that gives nothing away. */
export function parsonsBank(payload: ParsonsPayload): ParsonsBankItem[] {
  return sortedPool(payload).map(({ text, indent }, bankIndex) => ({ bankIndex, text, indent }));
}

/**
 * The payload a session sends: the bank itself in place of the program's own
 * lines, distractors mixed in. `parsonsBank` of it is the same bank, so the
 * view numbers the lines alike wherever its task came from.
 */
export function parsonsStudentPayload(payload: ParsonsPayload): ParsonsPayload {
  return {
    type: 'parsons',
    prompt: payload.prompt,
    lines: parsonsBank(payload).map(({ text, indent }) => ({ text, indent })),
    indentMode: payload.indentMode
  };
}

/**
 * An answer given in bank numbers, in the author's own. Null when it names a
 * line that is not there, or one twice.
 *
 * Lines that look the same to the student are the same line: whichever copy
 * they took first gets the first place, so swapping two equal lines is never
 * a mistake.
 */
export function fromBankOrder(
  payload: ParsonsPayload,
  answer: readonly { index: number; indent: number }[]
): { index: number; indent: number }[] | null {
  const bank = sortedPool(payload);
  if (new Set(answer.map((line) => line.index)).size !== answer.length) return null;
  const taken = new Set<ParsonsPoolItem>();
  const lines: { index: number; indent: number }[] = [];
  for (const { index, indent } of answer) {
    const line = bank[index];
    if (!line) return null;
    const first = bank.find((item) => !taken.has(item) && item.text === line.text && item.indent === line.indent) ?? line;
    taken.add(first);
    lines.push({ index: first.poolIndex, indent });
  }
  return lines;
}
