/**
 * Judging the answers that need no Python: `quiz`, `predict` and `parsons`.
 * In a session the server does it (`POST /api/attempts`), so the correct
 * answer never reaches the student's browser and a claimed pass counts for
 * nothing (docs/AI_CONTEXT.md, "Cheating and Trust"). In practice, where
 * nothing is graded, the browser runs the same function itself.
 *
 * Pure: the evaluator is the same `lib/checker/` everywhere.
 */
import { evaluateChecks, type Submission } from '@/lib/checker';
import { fromBankOrder, parsonsStudentPayload } from './parsons';
import type { ParsonsTask, PredictTask, QuizTask, Task } from './types';

/** The task types the server can judge: nothing runs, the checks read the answer alone. */
export type AnswerTask = QuizTask | PredictTask | ParsonsTask;

export function isAnswerTask(task: Task): task is AnswerTask {
  return task.type === 'quiz' || task.type === 'predict' || task.type === 'parsons';
}

/** What a student is told about an answer: never the checks themselves, which hold the right one. */
export interface Verdict {
  passed: boolean;
  /** One line per failed check. Empty after a pass. */
  messages: string[];
}

export interface JudgedAnswer {
  verdict: Verdict;
  /** The answer in the author's own index space — what is stored, and what the teacher's screens read. */
  answer: Submission;
}

const isIndex = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The untrusted answer as this task's own submission, or null when no view could have sent it. */
function readAnswer(task: AnswerTask, answer: Record<string, unknown>): Submission | null {
  if (task.type === 'parsons') {
    const lines = answer.orderedLines;
    if (!Array.isArray(lines)) return null;
    if (!lines.every((line) => isRecord(line) && isIndex(line.index) && isIndex(line.indent))) return null;
    const orderedLines = fromBankOrder(
      task.payload,
      lines.map(({ index, indent }) => ({ index, indent }))
    );
    return orderedLines && { orderedLines };
  }
  if (task.type === 'predict' && task.payload.answerMode === 'text') {
    return typeof answer.text === 'string' ? { text: answer.text } : null;
  }
  const chosen = answer.choiceIndices;
  return Array.isArray(chosen) && chosen.every(isIndex) ? { choiceIndices: chosen } : null;
}

/** Null when `answer` is not an answer to this task at all. */
export function judgeAnswer(task: AnswerTask, answer: Record<string, unknown>): JudgedAnswer | null {
  const submission = readAnswer(task, answer);
  if (!submission) return null;
  const report = evaluateChecks(task.checks, { submission });
  return {
    verdict: {
      passed: report.passed,
      messages: report.results.filter((result) => !result.passed).map((result) => result.message)
    },
    answer: submission
  };
}

/**
 * The task as a student in a session may see it: no checks, no reference
 * output, and a parsons program's lines in an order that says nothing. The
 * other types are judged in the browser and keep what that takes.
 */
export function withoutAnswer(task: Task): Task {
  switch (task.type) {
    case 'quiz':
      return { ...task, checks: [] };
    case 'predict':
      // The program is on the student's screen anyway; its computed output is the answer.
      return { ...task, checks: [], reference: { code: task.payload.code } };
    case 'parsons':
      return { ...task, checks: [], payload: parsonsStudentPayload(task.payload) };
    default:
      return task;
  }
}
