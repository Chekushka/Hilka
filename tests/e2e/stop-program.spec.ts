import { expect, test, type Page } from '@playwright/test';

/** Stopping a program by hand, and what the workspace says about one that had to be stopped. */

const TURTLE_TASK = '/practice/g7-29-turtle/g7-turtle-square';

async function typeProgram(page: Page, code: string) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(code);
}

const runButton = (page: Page) => page.getByRole('button', { name: 'Запустити' });
const stopButton = (page: Page) => page.getByRole('button', { name: 'Зупинити' });
const checkButton = (page: Page) => page.getByRole('button', { name: 'Здати' });

test.beforeEach(async ({ page }) => {
  await page.goto(TURTLE_TASK);
  await expect(checkButton(page)).toBeEnabled({ timeout: 30_000 });
});

test('a program waiting for an answer can be stopped, and the next one runs', async ({ page }) => {
  await typeProgram(page, 'print("Привіт")\nname = input("Як тебе звати? ")\nprint(name)');
  await runButton(page).click();
  await expect(page.getByLabel('Відповідь для input()')).toBeVisible({ timeout: 20_000 });
  await stopButton(page).click();

  await expect(page.getByRole('heading', { name: 'Програму зупинено' })).toBeVisible();
  await expect(page.getByLabel('Відповідь для input()')).toHaveCount(0);
  // What it had printed stays, and there is nothing to hand in again.
  await expect(page.locator('pre').filter({ hasText: 'Привіт' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Спробувати ще' })).toHaveCount(0);

  await typeProgram(page, 'print("Другий запуск")');
  await runButton(page).click();
  await expect(page.locator('pre').filter({ hasText: 'Другий запуск' })).toBeVisible({ timeout: 20_000 });
  await expect(runButton(page)).toBeEnabled();
});

test('a Check can be stopped, and nothing is judged', async ({ page }) => {
  await typeProgram(page, 'while True:\n    pass');
  await checkButton(page).click();
  await stopButton(page).click();
  await expect(page.getByRole('heading', { name: 'Програму зупинено' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ще не те' })).toHaveCount(0);
  await expect(checkButton(page)).toBeEnabled();
});

test('a short program never shows the stop button', async ({ page }) => {
  await page.evaluate(() => {
    const seen = { stop: false };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    new MutationObserver(() => {
      if (document.body.innerText.includes('Зупинити')) seen.stop = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await typeProgram(page, 'print("швидко")');
  await runButton(page).dblclick();
  await expect(page.locator('pre').filter({ hasText: 'швидко' })).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => (window as unknown as { __seen: { stop: boolean } }).__seen.stop)).toBe(false);
});

test('a program that freezes the engine is ended and explained', async ({ page }) => {
  await typeProgram(page, 'print("рахую")\nx = 10 ** 100000000\nprint(x)');
  await runButton(page).click();
  await expect(page.getByRole('heading', { name: 'Програма не завершилася' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('застрягла на одній дії')).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: 'рахую' })).toBeVisible();
  await expect(runButton(page)).toBeEnabled();
});

test('endless printing and endless drawing are stopped, and the page stays usable', async ({ page }) => {
  await typeProgram(page, 'while True:\n    print("ой")');
  await runButton(page).click();
  await expect(page.getByRole('heading', { name: 'Програма надрукувала забагато' })).toBeVisible({ timeout: 20_000 });

  await typeProgram(page, 'import turtle\nwhile True:\n    turtle.forward(10)\n    turtle.right(7)');
  await runButton(page).click();
  await expect(page.getByRole('heading', { name: 'Черепашка намалювала забагато' })).toBeVisible({ timeout: 20_000 });

  await typeProgram(page, 'import turtle\nfor i in range(4):\n    turtle.forward(100)\n    turtle.right(90)');
  await checkButton(page).click();
  await expect(page.getByRole('heading', { name: 'Готово!' })).toBeVisible({ timeout: 20_000 });
});
