import { expect, test, type Page } from '@playwright/test';
import { confirmHandIn } from './hand-in';

/**
 * A bad connection never costs a student their work: a handed-in answer is
 * kept and sent again until it is stored — once — and a task or the Python
 * engine that did not load says so and can be loaded again.
 * Each test builds its own session, so nothing here touches the demo one.
 */

const TEACHER_EMAIL = 'demo-teacher@hilka.dev';
const QUIZ = 'Навіщо потрібна функція print()';
const QUIZ_RIGHT = 'Виводить текст або значення на екран';
const SQUARE = 'Квадрат';

/** A new session of the demo class with these tasks; leaves the page logged in as the teacher. */
async function newSession(page: Page, titles: string[], mode: 'practice' | 'graded'): Promise<{ id: string; code: string }> {
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered — is the browser job unset from Vercel?');
  await page.goto(href);
  await page.getByRole('link', { name: 'Нове заняття' }).click();
  await page.locator('#class').selectOption({ label: 'Демонстраційний клас' });
  await page.getByLabel('Режим').selectOption(mode);
  for (const title of titles) {
    await page.locator('#taskSearch').fill(title);
    await page.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) }).getByRole('checkbox').check();
  }
  await page.getByRole('button', { name: 'Створити заняття' }).click();
  await expect(page.getByText('Заняття створено. Код для учнів:')).toBeVisible({ timeout: 10_000 });
  const code = ((await page.locator('p.font-mono.text-2xl').textContent()) ?? '').trim();
  const url = (await page.getByRole('link', { name: 'Переглянути заняття' }).getAttribute('href')) ?? '';
  return { code, id: url.split('/').pop() ?? '' };
}

async function join(page: Page, code: string, name: string) {
  await page.goto(`/s/${code}`);
  await page.getByRole('button', { name }).click();
  await expect(page.getByRole('heading', { name: 'Завдання заняття' })).toBeVisible();
}

const row = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^${title.replace(/[()]/g, '\\$&')}`) });

/** The student's own stored attempts, straight from the server. */
async function storedAttempts(page: Page, code: string): Promise<{ id: string; passed: boolean }[]> {
  return page.evaluate(async (sessionCode) => {
    const student = sessionStorage.getItem(`hilka:session:${sessionCode}:name`);
    const response = await fetch(`/api/sessions/${sessionCode}/me?student=${student}`);
    return (await response.json()).attempts;
  }, code);
}

async function handInQuiz(page: Page) {
  await row(page, QUIZ).click();
  await page.getByText(QUIZ_RIGHT, { exact: true }).click();
  await page.getByRole('button', { name: 'Здати' }).click();
  await confirmHandIn(page);
}

/** Graded: the task locks once its only Check has a verdict, and says it is handed in. */
const lockedScreen = (page: Page) => page.getByRole('heading', { name: 'Завдання здано' });

test('an answer handed in offline survives a reload and is stored once the server is back', async ({ page }) => {
  const { code } = await newSession(page, [QUIZ], 'graded');
  await join(page, code, 'Соломія');

  await page.route('**/api/attempts', (route) => route.abort());
  await handInQuiz(page);
  const status = page.getByTestId('save-status');
  await expect(status).toContainText('Відповідь ще не збережена');
  // The server is the judge, so there is no verdict yet: the answer waits, and cannot be changed or sent twice.
  await expect(page.getByTestId('answer-waiting')).toContainText('Відповідь здано');
  await expect(page.getByRole('radio').first()).toBeDisabled();
  await expect(page.getByTestId('workspace-checks-left')).toHaveText('Спроб: 0');
  // On a phone too, the way back to the other tasks is not covered by the notice.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 780 });
  await page.getByRole('button', { name: /До списку завдань/ }).click();
  await expect(row(page, QUIZ)).toContainText('Чекає на перевірку');
  await page.setViewportSize(desktop);

  // Still offline after a reload: the answer is kept, and its only Check stays used.
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Завдання заняття' })).toBeVisible();
  await expect(row(page, QUIZ)).toContainText('Чекає на перевірку');
  await expect(page.getByTestId('checks-left-total')).toHaveText('Залишилось спроб: 0');
  await expect(status).toBeVisible();
  expect(await storedAttempts(page, code)).toHaveLength(0);

  await page.unroute('**/api/attempts');
  await page.getByRole('button', { name: 'Зберегти зараз' }).click();
  await expect(status).toBeHidden();
  await expect(row(page, QUIZ)).toContainText('Виконано');
  await expect(page.getByTestId('session-results')).toContainText('Учитель уже бачить');
  expect(await storedAttempts(page, code)).toMatchObject([{ passed: true }]);
});

test('an answer whose confirmation was lost is not stored twice', async ({ page }) => {
  const { code } = await newSession(page, [QUIZ], 'graded');
  await join(page, code, 'Соломія');

  // The server stores the first one, but its answer never arrives.
  let posts = 0;
  await page.route('**/api/attempts', async (route) => {
    posts += 1;
    if (posts > 1) return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    return route.abort();
  });
  const again = page.waitForResponse((response) => response.url().endsWith('/api/attempts'));
  await handInQuiz(page);
  // Sent again by itself, without the student doing anything.
  expect((await again).status()).toBe(200);
  await expect(lockedScreen(page)).toBeVisible();
  await expect(page.getByTestId('save-status')).toBeHidden();
  expect(await storedAttempts(page, code)).toHaveLength(1);
});

test('a task that did not load says so and loads again; one left while loading is not stuck', async ({ page }) => {
  const { code } = await newSession(page, [QUIZ, SQUARE], 'practice');
  await join(page, code, 'Соломія');

  await page.route(/\/api\/sessions\/[^/]+\/tasks\//, (route) => route.abort());
  await row(page, QUIZ).click();
  await expect(page.getByTestId('task-load-failed')).toContainText('Завдання не завантажилось');
  await page.unroute(/\/api\/sessions\/[^/]+\/tasks\//);
  await page.getByRole('button', { name: 'Спробувати ще' }).click();
  await expect(page.getByText(QUIZ_RIGHT, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '← До списку завдань', exact: true }).click();

  // A slow answer: opened, left, opened again before it came.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/sessions\/[^/]+\/tasks\//, async (route) => {
    await held;
    await route.continue();
  });
  await row(page, SQUARE).click();
  await expect(page.getByText('Готую завдання…')).toBeVisible();
  await page.getByRole('button', { name: '← До списку завдань', exact: true }).click();
  await row(page, SQUARE).click();
  release();
  await expect(page.getByRole('heading', { name: SQUARE, exact: true })).toBeVisible();
});

test('Python that did not load says so and loads again', async ({ page }) => {
  await page.context().route('**/runner/skulpt*.js', (route) => route.abort());
  const { code } = await newSession(page, [SQUARE], 'practice');
  await join(page, code, 'Соломія');
  await row(page, SQUARE).click();
  await expect(page.getByTestId('engine-failed')).toContainText('Python не завантажився', { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Запустити' })).toBeDisabled();

  await page.context().unroute('**/runner/skulpt*.js');
  await page.getByRole('button', { name: 'Завантажити ще раз' }).click();
  await expect(page.getByRole('button', { name: 'Запустити' })).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByTestId('engine-failed')).toBeHidden();
});
