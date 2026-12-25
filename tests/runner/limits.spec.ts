import { expect, test, type Page } from '@playwright/test';
import { MAX_DRAWING_MARKS, MAX_STDOUT_CHARS } from '@/lib/runner/limits';
import type { RunResult } from '@/lib/runner';

/**
 * A program can hang, flood or be stopped, and the runner still answers: with
 * the reason, with what the program had printed, and ready for the next run.
 */

async function run(page: Page, code: string, timeoutMs = 5000): Promise<RunResult> {
  return page.evaluate(
    ([source, limit]) =>
      window.__runner__!.run(source as string, { mode: 'headless', timeoutMs: limit as number }),
    [code, timeoutMs] as const
  );
}

async function expectStillWorks(page: Page) {
  const next = await run(page, 'print("далі")');
  expect(next.stopReason).toBeNull();
  expect(next.timedOut).toBe(false);
  expect(next.stdout).toBe('далі\n');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/runner');
  await page.waitForFunction(() => window.__runner__ !== undefined);
});

// Each is one step inside the engine, so its own time limit never gets a turn.
const FREEZING: [name: string, code: string][] = [
  ['a string of impossible length', 's = "a" * 10 ** 10'],
  ['a power with a hundred million digits', 'x = 10 ** 100000000'],
  ['a list of a billion numbers', 'x = list(range(10 ** 9))'],
  ['a circle of endless steps with the pen up', 'import turtle\nturtle.penup()\nturtle.circle(50, 10 ** 12)']
];

for (const [name, step] of FREEZING) {
  test(`${name} is ended from outside, keeping what was printed`, async ({ page }) => {
    const result = await run(page, `print("початок")\n${step}\nprint("кінець")`, 500);
    expect(result.timedOut).toBe(true);
    expect(result.stopReason).toBe('frozen');
    expect(result.stdout).toBe('початок\n');
    await expectStillWorks(page);
  });
}

test('an endless loop is stopped by the program’s own limit', async ({ page }) => {
  const result = await run(page, 'print("раз")\nwhile True:\n    pass', 500);
  expect(result.stopReason).toBe('time');
  expect(result.stdout).toBe('раз\n');
  await expectStillWorks(page);
});

test('a sleep far past the limit is a program that did not finish, not a frozen one', async ({ page }) => {
  const result = await run(page, 'import time\nprint("чекаю")\ntime.sleep(600)', 500);
  expect(result.stopReason).toBe('time');
  expect(result.stdout).toBe('чекаю\n');
  await expectStillWorks(page);
});

test('time spent answering input() does not wake the watchdog', async ({ page }) => {
  // Longer than the limit, the grace and the ping together.
  const result = await page.evaluate(() =>
    window.__runner__!.runInteractive('a = input()\nb = input()\nprint(a + b)', ['сло', 'во'], 4000)
  );
  expect(result.stopReason).toBeNull();
  expect(result.stdout).toBe('слово\n');
});

test('output has a limit, and the start of it is kept', async ({ page }) => {
  const result = await run(page, 'n = 0\nwhile True:\n    n = n + 1\n    print(n)');
  expect(result.stopReason).toBe('output');
  expect(result.timedOut).toBe(true);
  expect(result.stdout).toHaveLength(MAX_STDOUT_CHARS);
  expect(result.stdout.startsWith('1\n2\n3\n')).toBe(true);
  // Long before the time limit.
  expect(result.elapsedMs).toBeLessThan(4000);
  await expectStillWorks(page);
});

test('one enormous print is cut to the limit', async ({ page }) => {
  const result = await run(page, 'print("а" * 5000000)');
  expect(result.stopReason).toBe('output');
  expect(result.stdout).toHaveLength(MAX_STDOUT_CHARS);
});

test('an except in the program does not get around the output limit', async ({ page }) => {
  const result = await run(page, 'while True:\n    try:\n        print("ой")\n    except:\n        pass');
  expect(result.stopReason).toBe('output');
  expect(result.elapsedMs).toBeLessThan(4000);
});

test('ten thousand printed lines are not too many', async ({ page }) => {
  const result = await run(page, 'for i in range(10000):\n    print(i)');
  expect(result.stopReason).toBeNull();
  expect(result.stdout.split('\n')).toHaveLength(10_001);
});

test('drawing has a limit, and what was drawn is kept', async ({ page }) => {
  const result = await run(
    page,
    'import turtle\nwhile True:\n    turtle.forward(10)\n    turtle.dot(3)\n    turtle.right(1)'
  );
  expect(result.stopReason).toBe('drawing');
  expect(result.drawing.length + result.dots.length).toBe(MAX_DRAWING_MARKS);
  expect(result.elapsedMs).toBeLessThan(4000);
  await expectStillWorks(page);
});

test('cancel ends a program waiting in input()', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const running = window.__runner__!.runInteractive('print("привіт")\nname = input()\nprint(name)', ['пізно'], 1500);
    await new Promise((resolve) => setTimeout(resolve, 500));
    window.__runner__!.cancel();
    return running;
  });
  expect(result.stopReason).toBe('user');
  expect(result.stdout).toBe('привіт\n');
  expect(result.error).toBeNull();

  // The answer to the cancelled question arrives later and must not reach the next program's input().
  const next = await page.evaluate(() =>
    window.__runner__!.runInteractive('print(input())', ['моя відповідь'], 2000)
  );
  expect(next.stdout).toBe('моя відповідь\n');
});

test('a huge variable is left out instead of being copied to the page', async ({ page }) => {
  const result = await run(page, 'big = list(range(200000))\nsmall = [1, 2]');
  expect(result.error).toBeNull();
  expect(result.vars).toEqual({ small: [1, 2] });
});
