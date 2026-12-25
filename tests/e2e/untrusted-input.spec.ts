import { expect, test, type Page } from '@playwright/test';

/**
 * What the public and the teacher's routes do with input no screen sends: a
 * forged attempt cannot hide from the re-check, and a bad id, an oversized
 * body or a taken slug gets a plain refusal, never a 500.
 */

const TEACHER_EMAIL = 'demo-teacher@hilka.dev';
const QUIZ = 'Навіщо потрібна функція print()';
const SQUARE = 'Квадрат';
const NOBODY = '00000000-0000-4000-8000-000000000000';

async function loginAsTeacher(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered — is the browser job unset from Vercel?');
  await page.goto(href);
}

/**
 * Opens a path on the origin the login landed on: its cookie is scoped there,
 * not to the config's base address (AI_CONTEXT.md, Gotchas).
 */
const open = (page: Page, path: string) => page.goto(new URL(path, page.url()).toString());

/** One request from the page itself, so it carries the page's cookies. */
async function call(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ([m, p, b]) => {
      const response = await fetch(p as string, { method: m as string, ...(b === undefined ? {} : { body: b as string }) });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    [method, path, body === undefined ? undefined : JSON.stringify(body)]
  );
}

test('a forged attempt cannot hide from the re-check, and one it cannot check is named', async ({ page }) => {
  await loginAsTeacher(page);
  const stamp = Date.now();
  const klass = await call(page, 'POST', '/api/classes', {
    title: `E2E підробка ${stamp}`,
    students: [{ name: 'Олена' }, { name: 'Ігор' }]
  });
  const task = async (title: string) => {
    await open(page, '/s/DEMO01');
    await page.getByRole('button', { name: 'Олена' }).click();
    const row = page.locator('button[data-task-id]', { has: page.getByText(title, { exact: true }) });
    const id = await row.getAttribute('data-task-id');
    await page.evaluate(() => sessionStorage.clear());
    return id;
  };
  const [quizId, squareId] = [await task(QUIZ), await task(SQUARE)];
  const session = await call(page, 'POST', '/api/sessions', {
    classId: klass.body.id,
    mode: 'graded',
    taskIds: [quizId, squareId],
    timeLimitS: null,
    hintsEnabled: true,
    shuffle: false
  });
  expect(session.status).toBe(201);

  await open(page, `/s/${session.body.code}`);
  const roster: Record<string, string> = {};
  for (const name of ['Олена', 'Ігор']) {
    await page.getByRole('button', { name }).click();
    roster[name] = (await page.evaluate((code) => sessionStorage.getItem(`hilka:session:${code}:name`), session.body.code)) ?? '';
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
  }
  const forged = { sessionId: session.body.id, passed: true, hintsUsed: 0, durationMs: 1.5 };
  // The server judges a quiz itself (tests/e2e/server-judge.spec.ts), and cannot judge a version that does not exist.
  const invented = { ...forged, studentId: roster['Олена'], taskId: quizId, taskVersion: 999, submittedAnswer: { choiceIndices: [99] } };
  expect((await call(page, 'POST', '/api/attempts', invented)).status).toBe(409);
  // A program's verdict is still the browser's. Such a version used to keep the attempt out of the re-check for good.
  const wrong = { ...forged, studentId: roster['Олена'], taskId: squareId, taskVersion: 999, submittedAnswer: { code: 'print(1)' } };
  expect((await call(page, 'POST', '/api/attempts', wrong)).status).toBe(201);
  const empty = { ...forged, studentId: roster['Ігор'], taskId: squareId, taskVersion: 1, submittedAnswer: {} };
  expect((await call(page, 'POST', '/api/attempts', empty)).status).toBe(201);

  await open(page, `/dashboard/sessions/${session.body.id}`);
  await page.getByRole('button', { name: 'Перевірити ще раз' }).click();
  const result = page.getByTestId('recheck-result');
  await expect(result).toContainText('Не проходять перевірку: 1 з 1', { timeout: 30_000 });
  await expect(result.getByRole('link', { name: /Олена/ })).toBeVisible();
  const skipped = page.getByTestId('recheck-skipped');
  await expect(skipped).toContainText('Не вдалося перевірити: 1');
  await skipped.getByRole('link', { name: /Ігор/ }).click();
  await expect(page.getByRole('heading', { name: 'Ігор' })).toBeVisible();
});

test('an attempt that cannot be one is refused, whatever is wrong with it', async ({ page }) => {
  await page.goto('/');
  const attempt = {
    sessionId: NOBODY,
    studentId: 'nobody',
    taskId: NOBODY,
    taskVersion: 1,
    submittedAnswer: {},
    passed: true,
    hintsUsed: 0,
    durationMs: 1
  };
  const post = async (body: unknown) => (await call(page, 'POST', '/api/attempts', body)).status;
  expect(await post(attempt)).toBe(403);
  expect(await post({ ...attempt, sessionId: 'abc' })).toBe(400);
  expect(await post({ ...attempt, taskId: 'abc' })).toBe(400);
  expect(await post({ ...attempt, submittedAnswer: { code: 'x'.repeat(300_000) } })).toBe(413);
  expect((await call(page, 'POST', '/api/errors/unmatched', { type: 'a', message: 'x'.repeat(20_000), at: 1 })).status).toBe(413);
  // Not a date at all: used to be a 500.
  expect((await call(page, 'POST', '/api/errors/unmatched', { type: 'E2E', message: 'far future', at: 1e99 })).status).toBe(201);
});

test('a refused login link says so instead of claiming it was sent', async ({ page }) => {
  let status = 429;
  await page.route('**/api/auth/request-link', (route) => route.fulfill({ status, json: { error: 'refused' } }));
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  const submit = page.getByRole('button', { name: 'Надіслати посилання' });
  await submit.click();
  await expect(page.getByText('Забагато запитів із цієї мережі')).toBeVisible();
  status = 500;
  await submit.click();
  await expect(page.getByText('Не вдалося надіслати запит')).toBeVisible();
});

test('an id that names nothing is not found, and a taken slug is said to be taken', async ({ page }) => {
  await loginAsTeacher(page);
  for (const path of ['/dashboard/sessions/abc', '/dashboard/sessions/abc/students/x', '/show/abc', '/tasks/abc', '/tasks/abc/preview']) {
    expect((await open(page, path))?.status(), path).toBe(404);
  }
  const status = async (method: string, path: string, body?: unknown) => (await call(page, method, path, body)).status;
  expect(await status('GET', '/api/tasks/abc')).toBe(404);
  expect(await status('PUT', '/api/tasks/abc/tags', { tags: [] })).toBe(404);
  expect(await status('GET', '/api/dashboard/sessions/abc/export')).toBe(404);
  expect(await status('PATCH', '/api/dashboard/sessions/abc', { action: 'close' })).toBe(404);
  const sessionOf = { classId: 'abc', mode: 'practice', taskIds: ['abc'], timeLimitS: null, hintsEnabled: true, shuffle: false };
  expect(await status('POST', '/api/sessions', sessionOf)).toBe(400);

  const exported = await call(page, 'GET', '/api/tasks/export');
  const topicSlug = exported.body.topics[0].slug;
  const draft = {
    slug: `e2e-taken-${Date.now()}`,
    topicSlug,
    title: 'Зайнятий slug',
    payload: { type: 'quiz', prompt: 'Так?', options: ['так', 'ні'], multiple: false },
    checks: [{ kind: 'choice_equals', indices: [0] }]
  };
  expect(await status('POST', '/api/tasks', draft)).toBe(201);
  expect(await status('POST', '/api/tasks', draft)).toBe(409);
});
