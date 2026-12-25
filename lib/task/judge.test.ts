import { describe, expect, it } from 'vitest';
import { isAnswerTask, judgeAnswer, withoutAnswer } from './judge';
import { parsonsBank } from './parsons';
import type { CodeTask, ParsonsTask, PredictTask, QuizTask } from './types';

const base = {
  id: 'id',
  slug: 'slug',
  topicId: 'topic',
  title: 'Title',
  hints: ['hint'],
  difficulty: 1 as const,
  gradeTags: [7],
  version: 3,
  status: 'published' as const
};

const quiz: QuizTask = {
  ...base,
  type: 'quiz',
  payload: { type: 'quiz', prompt: 'p', options: ['a', 'b', 'c'], multiple: false },
  checks: [{ kind: 'choice_equals', indices: [1], message: 'Not that one.' }]
};

const predict: PredictTask = {
  ...base,
  type: 'predict',
  payload: { type: 'predict', prompt: 'p', code: 'print(2 + 3 * 4)', answerMode: 'text' },
  checks: [{ kind: 'text_equals', value: '14', normalize: 'trim' }],
  reference: { code: 'print(2 + 3 * 4)', computedAt: '2026-01-01', artifacts: { stdout: '14\n' } }
};

const parsons: ParsonsTask = {
  ...base,
  type: 'parsons',
  payload: {
    type: 'parsons',
    prompt: 'p',
    lines: [
      { text: 'import turtle', indent: 0 },
      { text: 'for i in range(2):', indent: 0 },
      { text: 'turtle.forward(100)', indent: 1 },
      { text: 'turtle.right(90)', indent: 1 },
      { text: 'turtle.forward(100)', indent: 1 }
    ],
    distractors: ['turtle.right(120)'],
    indentMode: 'given'
  },
  checks: [{ kind: 'order_equals', lines: [0, 1, 2, 3, 4] }]
};

const chosen: ParsonsTask = {
  ...parsons,
  payload: { ...parsons.payload, indentMode: 'chosen' },
  checks: [{ kind: 'order_equals', lines: [0, 1, 2, 3, 4], checkIndent: true, indents: [0, 0, 1, 1, 1] }]
};

/** The student's answer in bank numbers: each line by its text, the first free copy of it. */
function assemble(task: ParsonsTask, texts: string[], indents: number[], lastCopyFirst = false) {
  const bank = parsonsBank(task.payload);
  if (lastCopyFirst) bank.reverse();
  const used = new Set<number>();
  return {
    orderedLines: texts.map((text, i) => {
      const item = bank.find((candidate) => candidate.text === text && !used.has(candidate.bankIndex));
      if (!item) throw new Error(text);
      used.add(item.bankIndex);
      return { index: item.bankIndex, indent: indents[i] };
    })
  };
}
const RIGHT = parsons.payload.lines.map((line) => line.text);
const INDENTS = parsons.payload.lines.map((line) => line.indent);

describe('judgeAnswer', () => {
  it('judges a quiz and says why it did not pass', () => {
    expect(judgeAnswer(quiz, { choiceIndices: [1] })?.verdict).toEqual({ passed: true, messages: [] });
    expect(judgeAnswer(quiz, { choiceIndices: [0] })?.verdict).toEqual({ passed: false, messages: ['Not that one.'] });
  });

  it('judges a prediction, typed or chosen', () => {
    expect(judgeAnswer(predict, { text: ' 14 ' })?.verdict.passed).toBe(true);
    expect(judgeAnswer(predict, { text: '20' })?.verdict.passed).toBe(false);
    const choice: PredictTask = {
      ...predict,
      payload: { ...predict.payload, answerMode: 'choice', options: ['20', '14'] },
      checks: [{ kind: 'choice_equals', indices: [1] }]
    };
    expect(judgeAnswer(choice, { choiceIndices: [1] })?.verdict.passed).toBe(true);
    expect(judgeAnswer(choice, { text: '14' })).toBeNull();
  });

  it('reads a parsons answer in bank numbers and stores it in the author’s', () => {
    const judged = judgeAnswer(parsons, assemble(parsons, RIGHT, INDENTS));
    expect(judged?.verdict.passed).toBe(true);
    expect(judged?.answer.orderedLines?.map((line) => line.index)).toEqual([0, 1, 2, 3, 4]);
    expect(judgeAnswer(parsons, assemble(parsons, [...RIGHT].reverse(), INDENTS))?.verdict.passed).toBe(false);
    // What anyone would try who knows only the author's numbering.
    expect(judgeAnswer(parsons, { orderedLines: INDENTS.map((indent, index) => ({ index, indent })) })?.verdict.passed).toBe(false);
  });

  it('never counts two equal lines as swapped', () => {
    expect(judgeAnswer(parsons, assemble(parsons, RIGHT, INDENTS, true))?.verdict.passed).toBe(true);
    expect(judgeAnswer(chosen, assemble(chosen, RIGHT, INDENTS, true))?.verdict.passed).toBe(true);
  });

  it('still judges the indents a student sets', () => {
    expect(judgeAnswer(chosen, assemble(chosen, RIGHT, [0, 0, 1, 0, 1]))?.verdict.passed).toBe(false);
  });

  it.each([
    [quiz, {}],
    [quiz, { choiceIndices: 5 }],
    [quiz, { choiceIndices: ['1'] }],
    [predict, { text: 14 }],
    [parsons, { orderedLines: [null] }],
    [parsons, { orderedLines: [{ index: 99, indent: 0 }] }],
    [parsons, { orderedLines: [{ index: 0, indent: 0 }, { index: 0, indent: 0 }] }]
  ])('refuses what no view could send (%#)', (task, answer) => {
    expect(judgeAnswer(task, answer)).toBeNull();
  });
});

describe('withoutAnswer', () => {
  it('leaves a quiz and a prediction with nothing that says what is right', () => {
    expect(withoutAnswer(quiz)).toEqual({ ...quiz, checks: [] });
    const sent = withoutAnswer(predict);
    expect(JSON.stringify(sent)).not.toContain('14');
    expect(sent.type === 'predict' && sent.payload).toEqual(predict.payload);
  });

  it.each([parsons, chosen])('sends a parsons program in an order that says nothing ($payload.indentMode)', (task) => {
    const sent = withoutAnswer(task);
    if (sent.type !== 'parsons') throw new Error('type');
    expect(sent.checks).toEqual([]);
    expect(sent.payload.distractors).toBeUndefined();
    const texts = sent.payload.lines.map((line) => line.text);
    expect(texts).toEqual([...texts].sort());
    // The view numbers what it was sent exactly as the server numbers the original.
    expect(parsonsBank(sent.payload)).toEqual(parsonsBank(task.payload));
  });

  it('keeps the indent only where the student is shown it', () => {
    const indents = (task: ParsonsTask) => {
      const sent = withoutAnswer(task);
      return sent.type === 'parsons' ? sent.payload.lines.map((line) => line.indent) : [];
    };
    expect(indents(parsons)).toContain(1);
    expect(indents(chosen).every((indent) => indent === 0)).toBe(true);
  });

  it('leaves the types the browser judges as they are', () => {
    const code: CodeTask = {
      ...base,
      type: 'code',
      payload: { type: 'code', surface: 'console', prompt: 'p', starter: '' },
      checks: [{ kind: 'stdout_equals', value: '1' }],
      reference: { code: 'print(1)' }
    };
    expect(isAnswerTask(code)).toBe(false);
    expect(withoutAnswer(code)).toBe(code);
  });
});
