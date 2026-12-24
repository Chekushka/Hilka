import { Client } from 'pg';
import { expect, test, type Page } from '@playwright/test';

/**
 * A lesson closes itself a day after it was opened, homework never does
 * (lib/session/lifetime.ts). No test can wait a day, so this one moves the
 * session's own dates back in the database the site under test uses.
 */

const TEACHER_EMAIL = 'demo-teacher@hilka.dev';

async function query(text: string, values: unknown[]) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

const age = (id: string, hours: number) =>
  query(
    `update sessions set created_at = created_at - make_interval(hours => $2), opens_at = opens_at - make_interval(hours => $2) where id = $1`,
    [id, hours]
  );

async function loginAsTeacher(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered — is the browser job unset from Vercel?');
  await page.goto(href);
}

/** On the origin the login landed on: its cookie is scoped there (AI_CONTEXT.md, Gotchas). */
const open = (page: Page, path: string) => page.goto(new URL(path, page.url()).toString());

async function post(page: Page, path: string, body: unknown) {
  return page.evaluate(
    async ([p, b]) => {
      const response = await fetch(p, { method: 'POST', body: b });
      return { status: response.status, body: await response.json() };
    },
    [path, JSON.stringify(body)] as const
  );
}

async function createClassAndTask(page: Page) {
  const klass = await post(page, '/api/classes', {
    title: `E2E доба ${Date.now()}`,
    students: [{ name: 'Олена' }, { name: 'Ігор' }]
  });
  const [task] = await query(`select id from tasks where status = 'published' and type = 'quiz' order by slug limit 1`, []);
  return { classId: klass.body.id as string, taskId: task.id as string };
}

const settings = { mode: 'graded', timeLimitS: null, hintsEnabled: true, shuffle: false };

test('a lesson closes itself after a day, and the teacher can open it again', async ({ page }) => {
  await loginAsTeacher(page);
  const { classId, taskId } = await createClassAndTask(page);
  const { body: lesson } = await post(page, '/api/sessions', { ...settings, classId, taskIds: [taskId] });
  const student = async (code: string) => (await open(page, `/s/${code}`))?.status();

  await age(lesson.id, 23);
  expect(await student(lesson.code)).toBe(200);
  await open(page, `/dashboard/sessions/${lesson.id}`);
  await expect(page.getByTestId('auto-close')).toContainText('Закриється саме');

  await age(lesson.id, 2);
  expect(await student(lesson.code)).toBe(404);
  await expect(page.getByText('Олена')).toHaveCount(0);
  const [{ students }] = await query('select students from classes where id = $1', [classId]);
  const late = await post(page, '/api/attempts', {
    sessionId: lesson.id,
    studentId: students[0].id,
    taskId,
    taskVersion: 1,
    submittedAnswer: { choiceIndices: [0] },
    passed: true,
    hintsUsed: 0,
    durationMs: 1
  });
  expect(late.status).toBe(403);

  await open(page, `/dashboard/sessions/${lesson.id}`);
  await expect(page.getByText('Завершене')).toBeVisible();
  await page.getByRole('button', { name: 'Відкрити знову на добу' }).click();
  await expect(page.getByTestId('auto-close')).toBeVisible();
  expect(await student(lesson.code)).toBe(200);

  // And for one more day only.
  await age(lesson.id, 25);
  expect(await student(lesson.code)).toBe(404);
});

test('a code whose lesson is over can be taken, and the old lesson comes back with a new one', async ({ page }) => {
  await loginAsTeacher(page);
  const { classId, taskId } = await createClassAndTask(page);
  const make = async () => (await post(page, '/api/sessions', { ...settings, classId, taskIds: [taskId] })).body;
  const [old, holder] = [await make(), await make()];
  await query('update sessions set closes_at = now() where id = $1', [old.id]);
  await query('update sessions set code = $2 where id = $1', [holder.id, old.code]);

  await open(page, `/dashboard/sessions/${old.id}`);
  await page.getByRole('button', { name: 'Відкрити знову на добу' }).click();
  await expect(page.getByTestId('auto-close')).toBeVisible();
  const [{ code }] = await query('select code from sessions where id = $1', [old.id]);
  expect(code).not.toBe(old.code);

  // The holder's day is over but nobody closed it: its code is free for the old lesson again.
  await query('update sessions set closes_at = now(), code = $2 where id = $1', [old.id, old.code]);
  await age(holder.id, 25);
  await page.reload();
  await page.getByRole('button', { name: 'Відкрити знову на добу' }).click();
  await expect(page.getByTestId('auto-close')).toBeVisible();
  const rows = await query('select id, code, closes_at from sessions where id = any($1)', [[old.id, holder.id]]);
  expect(rows.find((row) => row.id === old.id).code).toBe(old.code);
  expect(rows.find((row) => row.id === holder.id).closes_at.getTime()).toBeLessThan(Date.now());
});

test('homework stays open for as long as the teacher leaves it', async ({ page }) => {
  await loginAsTeacher(page);
  const { classId, taskId } = await createClassAndTask(page);
  const { body: homework } = await post(page, '/api/sessions', {
    ...settings,
    kind: 'homework',
    classId,
    taskIds: [taskId],
    dueAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
  });
  await age(homework.id, 24 * 10);
  expect((await open(page, `/s/${homework.code}`))?.status()).toBe(200);
  await open(page, `/dashboard/sessions/${homework.id}`);
  await expect(page.getByRole('button', { name: 'Закрити заняття' })).toBeVisible();
  await expect(page.getByTestId('auto-close')).toHaveCount(0);
});
