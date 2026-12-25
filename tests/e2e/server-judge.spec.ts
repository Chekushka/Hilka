import { Client } from 'pg';
import { expect, test, type Page } from '@playwright/test';
import { confirmHandIn } from './hand-in';

/**
 * In a session the server judges quiz, predict and parsons answers
 * (lib/task/judge.ts) and keeps the time limit (lib/session/time-limit.ts):
 * nothing sent to the browser says what is right, a claimed pass counts for
 * nothing, and neither a new tab nor a request made by hand buys more time.
 */

const TEACHER_EMAIL = 'demo-teacher@hilka.dev';
const LIMIT_S = 600;
const SOLOMIIA = 'Соломія';

async function query(text: string, values: unknown[]) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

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

async function loginAsTeacher(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered — is the browser job unset from Vercel?');
  await page.goto(href);
}

const open = (page: Page, path: string) => page.goto(new URL(path, page.url()).toString());

interface Lesson {
  id: string;
  code: string;
  studentId: string;
}

/** A class of one and a session with these tasks; the page stays logged in as its teacher. */
async function newLesson(page: Page, taskIds: string[], settings: Record<string, unknown> = {}): Promise<Lesson> {
  await loginAsTeacher(page);
  const klass = await call(page, 'POST', '/api/classes', { title: `E2E суддя ${Date.now()}`, students: [{ name: SOLOMIIA }] });
  const session = await call(page, 'POST', '/api/sessions', {
    classId: klass.body.id,
    mode: 'graded',
    taskIds,
    timeLimitS: null,
    hintsEnabled: true,
    shuffle: false,
    ...settings
  });
  expect(session.status).toBe(201);
  const [{ students }] = await query('select students from classes where id = $1', [klass.body.id]);
  return { id: session.body.id, code: session.body.code, studentId: students[0].id };
}

const published = async (slug: string) =>
  (await query(`select id, title, version, payload, checks from tasks where slug = $1 and status = 'published'`, [slug]))[0];

const QUIZ = 'g7-quiz-variable-names';
const PREDICT = 'g7-predict-arithmetic';
const PARSONS = 'g7-parsons-triangle';

const attemptAt = (lesson: Lesson, task: { id: string; version: number }, submittedAnswer: unknown) => ({
  sessionId: lesson.id,
  studentId: lesson.studentId,
  taskId: task.id,
  taskVersion: task.version,
  submittedAnswer,
  hintsUsed: 0,
  durationMs: 1000
});

async function pickName(page: Page, code: string) {
  await open(page, `/s/${code}`);
  await page.getByRole('button', { name: SOLOMIIA }).click();
}

test('the browser is never told the answer, and a claimed pass counts for nothing', async ({ page }) => {
  const [quiz, predict, parsons] = [await published(QUIZ), await published(PREDICT), await published(PARSONS)];
  const lesson = await newLesson(page, [quiz.id, predict.id, parsons.id]);
  const taskOf = async (id: string) =>
    (await call(page, 'GET', `/api/sessions/${lesson.code}/tasks/${id}?student=${lesson.studentId}`)).body;

  for (const task of [quiz, predict, parsons]) {
    const sent = await taskOf(task.id);
    expect(sent.task.checks).toEqual([]);
    expect(JSON.stringify(sent)).not.toContain('_equals');
    expect(sent.criteria.length).toBeGreaterThan(0);
  }
  expect((await taskOf(predict.id)).task.reference).toEqual({ code: predict.payload.code });
  const lines = (await taskOf(parsons.id)).task.payload.lines.map((line: { text: string }) => line.text);
  expect(lines).toEqual([...lines].sort());
  expect(lines).toHaveLength(parsons.payload.lines.length + parsons.payload.distractors.length);

  // Made by hand, the way devtools would: a wrong option, claimed as passed.
  const right = quiz.checks[0].indices[0];
  const forged = { ...attemptAt(lesson, quiz, { choiceIndices: [right === 0 ? 1 : 0] }), passed: true, score: 1 };
  const judged = await call(page, 'POST', '/api/attempts', forged);
  expect(judged.status).toBe(201);
  expect(judged.body.verdict.passed).toBe(false);
  // The author's own order, which anyone could guess at if lines kept their numbers.
  const inOrder = parsons.payload.lines.map((line: { indent: number }, index: number) => ({ index, indent: line.indent }));
  expect((await call(page, 'POST', '/api/attempts', { ...attemptAt(lesson, parsons, { orderedLines: inOrder }), passed: true })).status).toBe(400);
  expect((await call(page, 'POST', '/api/attempts', attemptAt(lesson, parsons, { orderedLines: inOrder }))).body.verdict.passed).toBe(false);
  // Not an answer at all: a refusal, never a 500 the browser would repeat for ever.
  expect((await call(page, 'POST', '/api/attempts', attemptAt(lesson, predict, { text: 14 }))).status).toBe(400);

  const rows = await query('select passed from attempts where session_id = $1', [lesson.id]);
  expect(rows).toEqual([{ passed: false }, { passed: false }]);
});

test('an answer to a version that was replaced uses no try, and the new version opens', async ({ page }) => {
  const source = await published(QUIZ);
  const title = `E2E оновлене ${Date.now()}`;
  const [{ id }] = await query(
    `insert into tasks select (jsonb_populate_record(t, jsonb_build_object('id', gen_random_uuid(), 'slug', $2::text, 'title', $3::text))).*
     from tasks t where id = $1 returning id`,
    [source.id, `e2e-changed-${Date.now()}`, title]
  );
  try {
    const lesson = await newLesson(page, [id]);
    await pickName(page, lesson.code);
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await page.getByLabel('x1', { exact: true }).check();
    await query('update tasks set version = version + 1 where id = $1', [id]);
    await page.getByRole('button', { name: 'Здати' }).click();
    await confirmHandIn(page);

    await expect(page.getByTestId('task-changed')).toContainText('Спробу не використано');
    await expect(page.getByTestId('workspace-checks-left')).toHaveText('Спроб: 1');
    await page.getByLabel('x1', { exact: true }).check();
    await page.getByRole('button', { name: 'Здати' }).click();
    await confirmHandIn(page);
    await expect(page.getByText('Зараховано з першої спроби.')).toBeVisible();
  } finally {
    await query(`update tasks set status = 'archived' where id = $1`, [id]);
  }
});

test('the server keeps the time: another browser gets no more of it, and only the teacher gives it again', async ({
  browser,
  page
}) => {
  const [quiz, predict] = [await published(QUIZ), await published(PREDICT)];
  const lesson = await newLesson(page, [quiz.id, predict.id], { timeLimitS: LIMIT_S });
  const origin = page.url();
  const join = async () => {
    const student = await (await browser.newContext()).newPage();
    await student.goto(new URL(`/s/${lesson.code}`, origin).toString());
    await student.getByRole('button', { name: SOLOMIIA }).click();
    return student;
  };
  const began = (secondsAgo: number) =>
    query(`update sessions set student_starts = jsonb_build_object($2::text, $3::text) where id = $1`, [
      lesson.id,
      lesson.studentId,
      new Date(Date.now() - secondsAgo * 1000).toISOString()
    ]);

  // Picking a name starts nothing; the first task does.
  const student = await join();
  await expect(student.getByTestId('time-not-started')).toContainText('10 хв');
  expect((await query('select student_starts from sessions where id = $1', [lesson.id]))[0].student_starts).toEqual({});
  await student.getByRole('button', { name: new RegExp(`^${quiz.title}`) }).click();
  await expect(student.getByText(/Залишилось: (10:00|9:5\d)/)).toBeVisible();

  // Five minutes in, on another computer: five minutes left, not ten.
  await began(300);
  const second = await join();
  await expect(second.getByText(/Залишилось: (5:00|4:5\d)/)).toBeVisible();
  await second.context().close();

  // Over, whatever the open page still shows.
  await began(LIMIT_S + 120);
  const taskPath = `/api/sessions/${lesson.code}/tasks/${quiz.id}?student=${lesson.studentId}`;
  expect(await call(student, 'GET', taskPath)).toMatchObject({ status: 403, body: { error: 'time_up' } });
  const right = { choiceIndices: quiz.checks[0].indices };
  expect(await call(student, 'POST', '/api/attempts', attemptAt(lesson, quiz, right))).toMatchObject({
    status: 409,
    body: { error: 'time_up' }
  });
  await student.reload();
  await expect(student.getByRole('heading', { name: 'Час вийшов' })).toBeVisible();

  // Handed in on time and kept back by the connection: taken, and marked for the teacher.
  const kept = { ...attemptAt(lesson, quiz, right), waitedMs: 150_000 };
  expect((await call(student, 'POST', '/api/attempts', kept)).status).toBe(201);
  await open(page, `/dashboard/sessions/${lesson.id}/students/${lesson.studentId}`);
  await expect(page.getByTestId('attempt-arrived-late')).toContainText('на 2 хв');

  await expect(page.getByTestId('student-time')).toContainText('Час вийшов');
  page.on('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Дати час спочатку' }).click();
  await expect(page.getByTestId('student-time')).toHaveCount(0);
  await student.reload();
  await expect(student.getByTestId('time-not-started')).toBeVisible();
  await student.getByRole('button', { name: new RegExp(`^${predict.title.replace('?', '\\?')}`) }).click();
  await expect(student.getByText(/Залишилось: (10:00|9:5\d)/)).toBeVisible();
  await student.context().close();
});

test('Enter in a graded prediction asks before it hands in', async ({ page }) => {
  const predict = await published(PREDICT);
  const lesson = await newLesson(page, [predict.id]);
  await pickName(page, lesson.code);
  await page.getByRole('button', { name: new RegExp(`^${predict.title.replace('?', '\\?')}`) }).click();
  await page.getByLabel('Що виведе ця програма?').fill('14');
  await page.getByLabel('Що виведе ця програма?').press('Enter');
  await confirmHandIn(page);
  await expect(page.getByText('Зараховано з першої спроби.')).toBeVisible();
});
