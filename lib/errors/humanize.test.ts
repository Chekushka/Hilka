import { describe, expect, it } from 'vitest';
import { humanize, humanizeStop } from './humanize';
import { unmatchedErrors } from './unmatched';
import type { PyError, StopReason } from '@/lib/runner';
import { runInNode } from '@/lib/runner/node';

/**
 * Every message string below was recorded by running the mistake through
 * Skulpt, not remembered from CPython. Skulpt's wording differs, and a rule
 * written against CPython text would never fire.
 */
function err(type: string, message: string, line: number | null = 1): PyError {
  return { type, message, line, col: 0 };
}

describe('rule #1 — arithmetic on input()', () => {
  const message = "cannot concatenate 'str' and 'int' objects";

  it('explains that input() gives text', () => {
    const result = humanize(err('TypeError', message, 2), 'age = input()\nprint(age + 1)');
    expect(result.ruleId).toBe('input-arithmetic');
    expect(result.explanation).toContain('input() завжди дає текст');
    expect(result.hint).toContain('int(input())');
  });

  it('falls to the general type message when no input() is involved', () => {
    const result = humanize(err('TypeError', message), 'print("вік: " + 12)');
    expect(result.ruleId).toBe('concatenate-types');
    expect(result.explanation).toContain('текст');
  });

  it('never mentions the raw Skulpt wording', () => {
    const result = humanize(err('TypeError', message, 2), 'age = input()\nprint(age + 1)');
    const shown = `${result.title} ${result.explanation} ${result.hint ?? ''}`;
    expect(shown).not.toContain('concatenate');
    expect(shown).not.toContain('TypeError');
  });
});

describe('syntax errors, which Skulpt reports identically', () => {
  // Skulpt says "bad input" for all of these, so the rules read the source.
  const bad = (line: number) => err('SyntaxError', 'bad input', line);

  it('recognizes a missing colon', () => {
    const result = humanize(bad(1), 'for i in range(3)\n    print(i)');
    expect(result.ruleId).toBe('syntax-missing-colon');
    expect(result.title).toContain('двокрапки');
  });

  it('recognizes a line that should be indented', () => {
    const result = humanize(bad(2), 'for i in range(3):\nprint(i)');
    expect(result.ruleId).toBe('syntax-missing-indent');
    expect(result.hint).toContain('чотири пробіли');
  });

  it('recognizes an indent with nothing above it', () => {
    const result = humanize(bad(2), 'x = 1\n    y = 2');
    expect(result.ruleId).toBe('syntax-unexpected-indent');
  });

  it('recognizes an unclosed bracket', () => {
    const result = humanize(err('SyntaxError', 'EOF in multi-line statement', 2), 'print("a"');
    expect(result.ruleId).toBe('syntax-unclosed');
    expect(result.title).toContain('дужка');
  });

  it('recognizes an unclosed quote', () => {
    const result = humanize(bad(1), 'print("hello)');
    expect(result.ruleId).toBe('syntax-unclosed');
    expect(result.title).toContain('лапки');
  });

  it('still says something calm when it cannot tell which mistake it was', () => {
    const result = humanize(bad(1), '5 = x');
    expect(result.ruleId).toBe('syntax-generic');
    expect(result.title).not.toContain('Помилка');
  });
});

describe('the rest of the starter set', () => {
  it('explains an input() with nothing to read', () => {
    // Headless runs consume a queued stdin; reading past the end raises this
    // before any arithmetic on the value can fail, so it needs its own rule.
    const result = humanize(err('EOFError', 'EOF when reading a line'), 'a = input()\nb = input()');
    expect(result.ruleId).toBe('input-without-value');
    expect(result.hint).toContain('input()');
  });

  it('names the unknown name', () => {
    const result = humanize(err('NameError', "name 'pront' is not defined"), 'pront("привіт")');
    expect(result.title).toContain('pront');
    expect(result.ruleId).toBe('name-not-defined');
  });

  it('explains an index that does not exist', () => {
    const result = humanize(err('IndexError', 'list index out of range', 2), 'xs = [1, 2]\nprint(xs[5])');
    expect(result.hint).toContain('0');
  });

  it('explains division by zero without blame', () => {
    const result = humanize(err('ZeroDivisionError', 'integer division or modulo by zero'), 'print(1 / 0)');
    expect(result.title).toContain('нуль');
  });

  it('explains int() of something that is not a number', () => {
    const result = humanize(
      err('ValueError', "invalid literal for int() with base 10: 'привіт'"),
      'print(int("привіт"))'
    );
    expect(result.ruleId).toBe('int-of-text');
    expect(result.hint).toContain('try');
  });

  it('catches a mistyped turtle command', () => {
    const result = humanize(
      err('AttributeError', "module 'turtle' has no attribute 'forwrd'", 2),
      'import turtle\nturtle.forwrd(100)'
    );
    expect(result.title).toContain('forwrd');
  });

  it('translates type names into words a student knows', () => {
    const result = humanize(err('AttributeError', "'int' object has no attribute 'append'", 2), 'x = 5\nx.append(1)');
    expect(result.title).toContain('ціле число');
  });

  it('names a missing module and lists what exists', () => {
    const result = humanize(err('ImportError', 'No module named numpy'), 'import numpy');
    expect(result.explanation).toContain('turtle');
  });
});

describe('what the student is shown', () => {
  it('includes their own failing line', () => {
    const result = humanize(err('NameError', "name 'x' is not defined", 2), 'y = 1\nprint(x)');
    expect(result.sourceLine).toBe('print(x)');
    expect(result.line).toBe(2);
  });

  it('clamps a line Skulpt reports past the end of the program', () => {
    // An unclosed bracket is only detected at end of file.
    const result = humanize(err('SyntaxError', 'EOF in multi-line statement', 2), 'print("a"');
    expect(result.line).toBe(1);
    expect(result.sourceLine).toBe('print("a"');
  });

  it('phrases a timeout as not finishing, not as an error', () => {
    expect(humanizeStop('time').title).toContain('не завершилася');
    const reasons: StopReason[] = ['time', 'frozen', 'output', 'drawing', 'user'];
    for (const reason of reasons) {
      const result = humanizeStop(reason);
      expect(`${result.title} ${result.explanation} ${result.hint ?? ''}`.toLowerCase()).not.toContain('помилк');
    }
  });

  it('falls back calmly and records the unmatched error for the rule base', () => {
    const before = unmatchedErrors().length;
    const result = humanize(err('InternalError', 'something nobody has seen'), 'f()');
    expect(result.ruleId).toBe('fallback');
    expect(result.explanation).not.toContain('something');
    expect(unmatchedErrors().length).toBe(before + 1);
  });
});

/**
 * The mistake itself, run through the real engine: a rule whose pattern does
 * not match Skulpt's wording fails here, not in class.
 */
describe('mistakes run through Skulpt', () => {
  const cases: [ruleId: string, code: string][] = [
    ['input-arithmetic', 'x = input()\nprint(x + 1)'],
    ['input-math', 'x = input()\nprint(x - 1)'],
    ['input-math', 'x = input()\nprint(x / 2)'],
    ['input-math', 'x = input()\nprint(x * 1.5)'],
    ['input-math', 'x = input()\nprint(x ** 2)'],
    ['input-math', 'total = 0\ntotal += input()'],
    ['input-math', 'n = input()\nfor i in range(n):\n    print(i)'],
    ['input-comparison', 'x = input()\nif x > 5:\n    print(x)'],
    ['variable-before-value', 'x = 1\ndef f():\n    x = x + 1\nf()'],
    ['syntax-foreign-character', 'х = 5\nprint(5)'],
    ['syntax-foreign-character', 'print(“привіт”)'],
    ['syntax-uneven-indent', 'if True:\n    x = 1\n  y = 2'],
    ['multiply-by-fraction', 'print("а" * 1.5)'],
    ['argument-count', 'def f(a):\n    pass\nf()'],
    ['argument-count', 'def f(a):\n    pass\nf(1, 2)'],
    ['argument-count', 'x = []\nx.append(1, 2)'],
    ['argument-count', 'len()'],
    ['unexpected-keyword', 'print("a", ends="")'],
    ['unsupported-operands', 'print("a" - "b")'],
    ['unsupported-operands', 'x = None\nprint(x + 1)'],
    ['compare-types', 'print("a" < 1)'],
    ['number-expected', 'print(abs("a"))'],
    ['number-expected', 'print(-"a")'],
    ['number-expected', 'print(round("a"))'],
    ['whole-number-expected', 'for i in range(2.5):\n    pass'],
    ['whole-number-expected', 'for i in range("5"):\n    pass'],
    ['list-plus-other', 'x = [1] + 2'],
    ['not-indexable', 'x = 5\nprint(x[0])'],
    ['not-changeable', 's = "ab"\ns[0] = "c"'],
    ['not-changeable', 's = (1, 2)\ns[0] = 3'],
    ['index-not-integer', 'x = [1]\nprint(x["a"])'],
    ['not-iterable', 'for i in 5:\n    pass'],
    ['convert-other', 'int([1])'],
    ['convert-other', 'float(None)'],
    ['join-not-text', 'print(",".join([1, 2]))'],
    ['text-expected', 'print(1 in "abc")'],
    ['unhashable', 'd = {[1]: 2}'],
    ['unpack-count', 'a, b = 1, 2, 3'],
    ['unpack-count', 'a, b = input().split()'],
    ['not-found-in', '[1].remove(2)'],
    ['not-found-in', '"abc".index("z")'],
    ['empty-sequence', 'max([])'],
    ['math-domain', 'import math\nmath.sqrt(-1)'],
    ['endless-recursion', 'def f(n):\n    return n * f(n - 1)\nprint(f(5))'],
    ['too-many-decimals', 'print("{:.200f}".format(1.5))'],
    ['too-big', 'print("a".rjust(10 ** 10))'],
    ['too-big', 'import math\nprint(math.exp(1000))'],
    ['no-files', 'open("a.txt")'],
    ['assert-failed', 'assert 1 == 2'],
    ['exit-called', 'exit()'],
    ['raised-by-program', 'raise ValueError("стоп")'],
    ['raised-by-program', 'x = 1\nif x:\n    raise Exception("стоп")'],
    // Still explained by their own cause, not by the wider rules above.
    ['concatenate-types', 'x = "a" + None'],
    ['int-of-text', 'int("")'],
    ['module-attribute', 'import math\nmath.sqr(4)'],
    ['divide-by-zero', 'print(5 % 0)'],
    ['syntax-missing-colon', 'if 1 == 1\n    print("так")'],
    ['syntax-generic', 'x = = 5']
  ];

  it.each(cases)('%s: %j', async (ruleId, code) => {
    const { pyError } = await runInNode(code, ['7']);
    expect(pyError).not.toBeNull();
    const result = humanize(pyError!, code);
    expect(result.ruleId).toBe(ruleId);
    const shown = `${result.title} ${result.explanation} ${result.hint ?? ''}`;
    expect(shown).not.toMatch(/undefined|NoneType|TypeError|ValueError(?!,)|RangeError|\$rw\$/);
    expect(shown.toLowerCase()).not.toContain('помилк');
  });

  it('points at def only for a function the program defines', async () => {
    const own = 'def f(a):\n    pass\nf()';
    const builtin = 'len()';
    const hintFor = async (code: string) => humanize((await runInNode(code)).pyError!, code).hint;
    expect(await hintFor(own)).toContain('def');
    expect(await hintFor(builtin)).not.toContain('def');
    expect(await hintFor(builtin)).toContain('len');
  });
});
