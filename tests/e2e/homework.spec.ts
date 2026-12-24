import { expect, test, type Browser, type Page } from '@playwright/test';
import { confirmHandIn } from './hand-in';

/**
 * Homework (docs/HOMEWORK.md): built in the session builder with a deadline
 * and an improvement task; a student who fails a first Check gets two fixes at
 * 70%, then the improvement task appears; everything survives a reload; the
 * server refuses a Check the rules do not allow; and a second device under the
 * same name is shown to the student and to the teacher, who can cancel what it
 * did. Quiz tasks throughout, so nothing waits for the Python engine.
 */

const TEACHER_EMAIL = 'demo-teacher@hilka.dev';
const MAIN = 'Навіщо потрібна функція print()';
const MAIN_RIGHT = 'Виводить текст або значення на екран';
const MAIN_WRONG = 'Зчитує число від користувача';
const IMPROVEMENT = "Правильне ім'я змінної";
const IMPROVEMENT_RIGHT = 'x1';

/** A task's row in the room's list: its title, then its status. */
const taskRow = (page: Page, title: string) =>
  page.getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });

/** The roster id the room stored when a name was picked on this page. */
const pickedStudentId = (page: Page, code: string) =>
  page.evaluate((sessionCode) => sessionStorage.getItem(`hilka:session:${sessionCode.toUpperCase()}:name`), code);

async function loginAsTeacher(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered — is the browser job unset from Vercel?');
  await page.goto(href);
}

/** Builds a homework through the real form; returns its code and the session page's URL. */
async function buildHomework(
  page: Page,
  main: string[] = [MAIN],
  improvement: string[] = [IMPROVEMENT],
  classTitle = 'Демонстраційний клас'
): Promise<{ code: string; sessionUrl: string }> {
  await loginAsTeacher(page);
  await page.getByRole('link', { name: 'Нове заняття' }).click();
  await page.locator('#class').selectOption({ label: classTitle });
  await page.getByLabel('Режим').selectOption('homework');
  // Three days out by default; the rules are spelled out for the teacher.
  await expect(page.getByLabel('Здати до')).not.toHaveValue('');
  await expect(page.getByTestId('homework-rules')).toContainText('70%');

  for (const title of [...main, ...improvement]) {
    await page.locator('#taskSearch').fill(title);
    await page.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) }).getByRole('checkbox').check();
  }
  for (const title of improvement) {
    await page.getByRole('button', { name: `Завдання для покращення оцінки: ${title}` }).click();
  }
  // Programs go in with insertText, which a session refusing pastes refuses too (AI_CONTEXT.md, Gotchas).
  await page.getByTestId('builder-allow-paste').check();
  await page.getByRole('button', { name: 'Створити заняття' }).click();
  await expect(page.getByText('Заняття створено. Код для учнів:')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/^Здати до:/)).toBeVisible();
  const code = ((await page.locator('p.font-mono.text-2xl').textContent()) ?? '').trim();
  const sessionUrl = (await page.getByRole('link', { name: 'Переглянути заняття' }).getAttribute('href')) ?? '';
  return { code, sessionUrl };
}

/**
 * The response to the next attempt the room posts. The room shows a result
 * without waiting for it, so a spec that closes a student's browser and then
 * reads the stored attempts waits for this first (AI_CONTEXT.md, Gotchas).
 */
function attemptStored(page: Page) {
  return page.waitForResponse(
    (response) => response.url().endsWith('/api/attempts') && response.request().method() === 'POST'
  );
}

async function joinAs(browser: Browser, code: string, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/s/${code.toLowerCase()}`);
  await expect(page.getByTestId('device-notice')).toBeVisible();
  await expect(page.getByTestId('homework-deadline')).toContainText('Здати до');
  await page.getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Завдання заняття' })).toBeVisible();
  return page;
}

async function answer(page: Page, option: string) {
  await page.getByLabel(option, { exact: true }).check();
  await page.getByRole('button', { name: 'Здати' }).click();
  await confirmHandIn(page);
}

test('a failed first Check can be fixed twice for 70%, then the improvement task appears and the state survives a reload', async ({
  browser,
  page
}) => {
  const { code } = await buildHomework(page);
  const student = await joinAs(browser, code, 'Олена');

  // Nothing lost yet: no improvement task.
  await expect(student.getByRole('heading', { name: 'Завдання для покращення оцінки' })).toHaveCount(0);

  await taskRow(student, MAIN).click();
  await expect(student.getByText(/Зараховується перша спроба/)).toBeVisible();
  await answer(student, MAIN_WRONG);
  await expect(student.getByTestId('fixes-left')).toContainText('залишилось спроб — 2');

  // The pass is kept to be replayed below: the server must refuse it a second time.
  const passing = student.waitForRequest((request) => request.url().endsWith('/api/attempts'));
  await answer(student, MAIN_RIGHT);
  const passingBody = (await passing).postData() ?? '';
  await expect(student.getByRole('heading', { name: 'Готово!' })).toBeVisible();
  await student.getByRole('button', { name: '← До списку завдань' }).first().click();

  await expect(taskRow(student, MAIN)).toContainText(
    'Виправлено · 70%'
  );
  await expect(student.getByRole('heading', { name: 'Завдання для покращення оцінки' })).toBeVisible();

  // Survives a reload: the room reads the attempts back from the server.
  await student.reload();
  await expect(student.getByRole('heading', { name: 'Завдання для покращення оцінки' })).toBeVisible();
  await taskRow(student, IMPROVEMENT).click();
  await expect(student.getByText(/зараховується лише перша спроба/)).toBeVisible();
  await answer(student, IMPROVEMENT_RIGHT);
  await expect(student.getByRole('heading', { name: 'Готово!' })).toBeVisible();

  // Reopening a counted task shows it as counted, not a fresh task.
  await student.getByRole('button', { name: '← До списку завдань' }).first().click();
  await taskRow(student, MAIN).click();
  await expect(student.getByRole('heading', { name: 'Зараховано' })).toBeVisible();
  await expect(student.getByText('Зараховано після виправлення — на 70%.')).toBeVisible();

  // The server refuses a Check the rules do not allow, whatever the room shows. A new one,
  // without the stored attempt's id: the same attempt sent again is answered as stored.
  const another = { ...JSON.parse(passingBody), id: undefined };
  const refused = await student.evaluate(
    (body) =>
      fetch('/api/attempts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then(
        (response) => response.status
      ),
    JSON.stringify(another)
  );
  expect(refused).toBe(409);
  await student.context().close();
});

test('a second device under the same name is shown to the student and the teacher, who can cancel what it did', async ({
  browser,
  page
}) => {
  const { code, sessionUrl } = await buildHomework(page);

  // Someone else opens Тарас first and fails his first Check.
  const intruder = await joinAs(browser, code, 'Тарас');
  await taskRow(intruder, MAIN).click();
  await answer(intruder, MAIN_WRONG);
  await expect(intruder.getByTestId('fixes-left')).toBeVisible();
  await intruder.context().close();

  // The real Тарас, on his own device, is told — calmly — and sees the used try.
  const taras = await joinAs(browser, code, 'Тарас');
  await expect(taras.getByTestId('used-elsewhere')).toBeVisible();
  const mainButton = taskRow(taras, MAIN);
  await expect(mainButton).toContainText('Можна виправити: ще 2');

  // He makes one Check of his own, so both devices have worked under his name.
  await mainButton.click();
  await answer(taras, MAIN_WRONG);
  await expect(taras.getByTestId('fixes-left')).toContainText('залишилось спроб — 1');

  // The teacher sees two devices, and cancels the first one's attempts on the card.
  // In-page, not page.goto: the teacher's cookie lives on the origin the login landed on
  // (AI_CONTEXT.md, Gotchas, `request.url`).
  await page.evaluate((url) => window.location.assign(url), sessionUrl);
  await expect(page.getByTestId('homework-due')).toBeVisible();
  const row = page.locator('tr', { has: page.getByRole('link', { name: /Тарас/ }) });
  await expect(row.getByTestId('devices-many')).toHaveText('2');
  await row.getByRole('link', { name: /Тарас/ }).click();
  await expect(page.getByTestId('student-devices')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Скасувати спроби пристрою 1' }).click();
  await expect(page.getByText('скасовано', { exact: true })).toBeVisible();

  // Тарас's own Check is now his first; the cancelled one no longer counts.
  await taras.reload();
  await expect(
    taskRow(taras, MAIN)
  ).toContainText('Можна виправити: ще 2');
  await taras.context().close();
});

test('a deadline moved into the past tells students their work now counts for 70%, and marks it late for the teacher', async ({
  browser,
  page
}) => {
  const { code, sessionUrl } = await buildHomework(page);
  await page.evaluate((url) => window.location.assign(url), sessionUrl);
  await expect(page.getByTestId('homework-due')).toBeVisible();

  // Yesterday, on the browser's own clock: less than two days late.
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const local = `${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}T${pad(yesterday.getHours())}:${pad(yesterday.getMinutes())}`;
  await page.getByLabel('Термін здачі').fill(local);
  await page.getByRole('button', { name: 'Змінити термін' }).click();
  await expect(page.getByTestId('homework-due')).toContainText('тому');

  const student = await joinAs(browser, code, 'Соломія');
  await expect(student.getByTestId('homework-late')).toContainText('70%');
  await taskRow(student, MAIN).click();
  const recorded = attemptStored(student);
  await answer(student, MAIN_RIGHT);
  await expect(student.getByRole('heading', { name: 'Готово!' })).toBeVisible();
  expect((await recorded).status()).toBe(201);
  await student.context().close();

  await page.reload();
  const row = page.locator('tr', { has: page.getByRole('link', { name: /Соломія/ }) });
  await expect(row).toContainText('після терміну: 1');
});

test('a graded lesson keeps a task locked to its first Check across a reload', async ({ browser, page }) => {
  await loginAsTeacher(page);
  await page.getByRole('link', { name: 'Нове заняття' }).click();
  await page.locator('#class').selectOption({ label: 'Демонстраційний клас' });
  await page.getByLabel('Режим').selectOption('graded');
  await page.locator('#taskSearch').fill(MAIN);
  await page.getByRole('listitem').filter({ has: page.getByText(MAIN, { exact: true }) }).getByRole('checkbox').check();
  // Programs go in with insertText, which a session refusing pastes refuses too (AI_CONTEXT.md, Gotchas).
  await page.getByTestId('builder-allow-paste').check();
  await page.getByRole('button', { name: 'Створити заняття' }).click();
  await expect(page.getByText('Заняття створено. Код для учнів:')).toBeVisible({ timeout: 10_000 });
  const code = ((await page.locator('p.font-mono.text-2xl').textContent()) ?? '').trim();

  const student = await (await browser.newContext()).newPage();
  await student.goto(`/s/${code.toLowerCase()}`);
  await student.getByRole('button', { name: 'Олена', exact: true }).click();
  await taskRow(student, MAIN).click();
  await answer(student, MAIN_WRONG);
  await expect(student.getByRole('heading', { name: 'Завдання здано' })).toBeVisible();

  // Before, a reload forgot the lock and handed back a fresh task.
  await student.reload();
  await taskRow(student, MAIN).click();
  await expect(student.getByRole('heading', { name: 'Завдання здано' })).toBeVisible();
  await expect(student.getByRole('button', { name: 'Здати' })).toHaveCount(0);
  await student.context().close();
});

test('a class check that the student fails lowers that homework task to 70%; one they skip changes nothing', async ({
  browser,
  page
}) => {
  const { code, sessionUrl } = await buildHomework(page);

  // At home, Олена and Соломія both pass the main task on the first Check.
  for (const name of ['Олена', 'Соломія']) {
    const student = await joinAs(browser, code, name);
    await taskRow(student, MAIN).click();
    const recorded = attemptStored(student);
    await answer(student, MAIN_RIGHT);
    await expect(student.getByRole('heading', { name: 'Готово!' })).toBeVisible();
    expect((await recorded).status()).toBe(201);
    await student.context().close();
  }

  // One easy task, solved in full: 100%, held at 9 by the high-band rule.
  await page.evaluate((url) => window.location.assign(url), sessionUrl);
  const row = (name: string) => page.locator('tr', { has: page.getByRole('link', { name: new RegExp(name) }) });
  await expect(row('Олена').locator('td').last()).toContainText('9');

  // The teacher creates a class check of it.
  const panel = page.getByTestId('class-check');
  await expect(panel.getByLabel(MAIN)).toBeChecked();
  await panel.getByRole('button', { name: 'Створити перевірку' }).click();
  const checkCode = ((await panel.getByTestId('check-code').textContent()) ?? '').trim();
  expect(checkCode).toMatch(/^[A-Z2-9]{6}$/);

  // In class, Олена fails it; Соломія is absent.
  const inClass = await (await browser.newContext()).newPage();
  await inClass.goto(`/s/${checkCode.toLowerCase()}`);
  await expect(inClass.getByTestId('check-notice')).toContainText('70%');
  await inClass.getByRole('button', { name: 'Олена', exact: true }).click();
  await taskRow(inClass, MAIN).click();
  await answer(inClass, MAIN_WRONG);
  await expect(inClass.getByRole('heading', { name: 'Завдання здано' })).toBeVisible();
  await inClass.context().close();

  // Олена's task drops to 70% → 8; Соломія keeps her 9.
  await page.reload();
  await expect(row('Олена')).toContainText('перевірка: ✓ 0 з 1');
  await expect(row('Олена').locator('td').last()).toContainText('8');
  await expect(row('Соломія').locator('td').last()).toContainText('9');
  await expect(row('Соломія')).not.toContainText('перевірка');

  // The card says why; the check's own page has no grade and points back here.
  await row('Олена').getByRole('link', { name: /Олена/ }).click();
  await expect(page.getByTestId('check-result')).toContainText('зараховано на 70%');
  await page.getByRole('link', { name: /^← / }).first().click();
  await page.getByTestId('class-check').getByRole('link', { name: new RegExp(checkCode) }).click();
  await expect(page.getByTestId('check-of')).toBeVisible();
  await expect(page.getByText('Орієнтовна оцінка')).toHaveCount(0);
});

const SIGN = "Додатне, від'ємне чи нуль";
const SIGN_SOLUTION = `n = int(input())
if n > 0:
    print("додатне")
elif n < 0:
    print("від'ємне")
else:
    print("нуль")
`;

async function openSign(page: Page) {
  await taskRow(page, SIGN).click();
  await expect(page.getByRole('button', { name: 'Здати' })).toBeEnabled({ timeout: 30_000 });
}

async function typeProgram(page: Page, code: string) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(code);
}

/** A real paste event, the way a browser delivers Ctrl+V — the editor records it as one. */
async function pasteProgram(page: Page, code: string) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.locator('.cm-content').evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, code);
  await expect(page.locator('.cm-content')).toContainText('elif n < 0:');
}

/**
 * A passed Check, and its attempt stored. The room shows «Готово!» without
 * waiting for `POST /api/attempts`, so a spec that closes the browser right
 * after could cancel the request — and lose the attempt it then asserts on.
 */
async function checkAndPass(page: Page, { graded = false }: { graded?: boolean } = {}) {
  const recorded = attemptStored(page);
  await page.getByRole('button', { name: 'Здати' }).click();
  if (graded) await confirmHandIn(page);
  await expect(page.getByRole('heading', { name: 'Готово!' })).toBeVisible({ timeout: 20_000 });
  expect((await recorded).status()).toBe(201);
}

test('facts for the teacher: a whole paste, a renamed copy, a construct not taught yet, and a forged pass caught by the re-check', async ({
  browser,
  page
}) => {
  // A class of its own: four students, so each fact has someone to belong to.
  await loginAsTeacher(page);
  const classTitle = `Факти ${Date.now()}`;
  const created = await page.evaluate(
    (title) =>
      fetch('/api/classes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, students: ['Олена', 'Тарас', 'Соломія', 'Ігор'].map((name) => ({ name })) })
      }).then((response) => response.status),
    classTitle
  );
  expect(created).toBe(201);
  const { code, sessionUrl } = await buildHomework(page, [SIGN], [], classTitle);

  // Олена pastes the whole program at once.
  const olena = await joinAs(browser, code, 'Олена');
  await openSign(olena);
  await pasteProgram(olena, SIGN_SOLUTION);
  const firstCheck = olena.waitForRequest((request) => request.url().endsWith('/api/attempts'));
  await checkAndPass(olena, { graded: true });
  const { sessionId, taskId, taskVersion } = JSON.parse((await firstCheck).postData() ?? '{}');
  await olena.context().close();

  // Тарас types the same program with other names.
  const taras = await joinAs(browser, code, 'Тарас');
  await openSign(taras);
  await typeProgram(taras, SIGN_SOLUTION.replace(/\bn\b/g, 'number'));
  await checkAndPass(taras, { graded: true });
  await taras.context().close();

  // Соломія solves it with a function — no lesson so far has shown `def`.
  const solomiia = await joinAs(browser, code, 'Соломія');
  await openSign(solomiia);
  await typeProgram(
    solomiia,
    `def sign(n):
    if n > 0:
        return "додатне"
    if n < 0:
        return "від'ємне"
    return "нуль"
print(sign(int(input())))
`
  );
  await checkAndPass(solomiia, { graded: true });
  await solomiia.context().close();

  // Ігор never solves it, but posts a "pass" for a program that does not pass — what devtools would do.
  const igor = await (await browser.newContext()).newPage();
  await igor.goto(`/s/${code.toLowerCase()}`);
  await igor.getByRole('button', { name: 'Ігор', exact: true }).click();
  const igorId = await pickedStudentId(igor, code);
  const forged = await igor.evaluate(
    (body) =>
      fetch('/api/attempts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then(
        (response) => response.status
      ),
    JSON.stringify({
      sessionId,
      studentId: igorId,
      taskId,
      taskVersion,
      submittedAnswer: { code: 'print("додатне")' },
      passed: true,
      hintsUsed: 0,
      durationMs: 1000
    })
  );
  expect(forged).toBe(201);
  await igor.context().close();

  await page.evaluate((url) => window.location.assign(url), sessionUrl);
  const row = (name: string) => page.locator('tr', { has: page.getByRole('link', { name: new RegExp(name) }) });
  await expect(row('Олена').getByTestId('facts')).toContainText('вставка');
  await expect(row('Олена').getByTestId('facts')).toContainText('схожий код');
  await expect(row('Тарас').getByTestId('facts')).toContainText('схожий код');
  await expect(row('Соломія').getByTestId('facts')).toContainText('не з уроків');
  await expect(row('Соломія').getByTestId('facts')).not.toContainText('схожий код');
  await expect(page.getByTestId('similar-code')).toContainText('Олена, Тарас');

  // The re-check runs every passed answer again in this browser and finds the forged one.
  await page.getByRole('button', { name: 'Перевірити ще раз' }).click();
  const result = page.getByTestId('recheck-result');
  await expect(result).toBeVisible({ timeout: 60_000 });
  await expect(result).toContainText('Не проходять перевірку: 1 з 4');
  await expect(result).toContainText('Ігор');
  await expect(result).not.toContainText('Олена');
  // The finding opens that student's card, at the attempt.
  await result.getByRole('link', { name: /Ігор/ }).click();
  await expect(page.getByRole('heading', { name: 'Ігор' })).toBeVisible();
  await page.goBack();

  // The cards say what was observed, in plain words.
  await row('Соломія').getByRole('link', { name: /Соломія/ }).click();
  await expect(page.getByTestId('student-facts')).toContainText('def');
  await page.getByRole('link', { name: /^← / }).first().click();
  await row('Олена').getByRole('link', { name: /Олена/ }).click();
  await expect(page.getByTestId('student-facts')).toContainText('вставлено 7 рядків за раз');
});

const RANGE = 'Скільки разів виконається цикл';
const INT_DIV = 'Цілочисельне ділення';

test('a pool gives each student their own tasks in their own order, and the server holds them to it', async ({
  browser,
  page
}) => {
  await loginAsTeacher(page);
  await page.getByRole('link', { name: 'Нове заняття' }).click();
  await page.locator('#class').selectOption({ label: 'Демонстраційний клас' });
  await page.getByLabel('Режим').selectOption('graded');
  for (const title of [MAIN, RANGE, INT_DIV]) {
    await page.locator('#taskSearch').fill(title);
    await page.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) }).getByRole('checkbox').check();
  }
  await page.getByLabel('Перемішати порядок завдань').check();
  await page.getByLabel('Скільки завдань дістається кожному учню').fill('2');
  await expect(page.getByTestId('pool-note')).toHaveText('Кожен учень отримає 2 з 3 завдань — свій набір, завжди той самий.');
  // Programs go in with insertText, which a session refusing pastes refuses too (AI_CONTEXT.md, Gotchas).
  await page.getByTestId('builder-allow-paste').check();
  await page.getByRole('button', { name: 'Створити заняття' }).click();
  await expect(page.getByText('Заняття створено. Код для учнів:')).toBeVisible({ timeout: 10_000 });
  const code = ((await page.locator('p.font-mono.text-2xl').textContent()) ?? '').trim();
  const sessionUrl = (await page.getByRole('link', { name: 'Переглянути заняття' }).getAttribute('href')) ?? '';

  const student = await (await browser.newContext()).newPage();
  await student.goto(`/s/${code.toLowerCase()}`);
  await student.getByRole('button', { name: 'Олена', exact: true }).click();
  const taskButtons = student.locator('button[data-task-id]');
  await expect(taskButtons).toHaveCount(2);
  const mine = await taskButtons.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-task-id')));

  // The same two, in the same order, after a reload.
  await student.reload();
  await expect(taskButtons).toHaveCount(2);
  expect(await taskButtons.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-task-id')))).toEqual(mine);

  // The teacher's page knows the third task; the server refuses it for Олена.
  await page.evaluate((url) => window.location.assign(url), sessionUrl);
  await expect(page.locator('li[data-task-id]')).toHaveCount(3);
  const all = await page
    .locator('li[data-task-id]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-task-id')));
  expect(all).toHaveLength(3);
  const notMine = all.find((taskId) => !mine.includes(taskId))!;
  const sessionId = sessionUrl.split('/').pop();
  const olenaId = (await pickedStudentId(student, code))!;
  const statuses = await student.evaluate(
    async ({ sessionCode, taskId, sessionId, olenaId }) => {
      const task = await fetch(`/api/sessions/${sessionCode}/tasks/${taskId}?student=${olenaId}`);
      const attempt = await fetch('/api/attempts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          studentId: olenaId,
          taskId,
          taskVersion: 1,
          submittedAnswer: { choiceIndices: [0] },
          passed: true,
          hintsUsed: 0,
          durationMs: 1000
        })
      });
      return [task.status, attempt.status];
    },
    { sessionCode: code, taskId: notMine, sessionId, olenaId }
  );
  expect(statuses).toEqual([404, 403]);
  await student.context().close();

  // On the class table, Олена has two tasks, and the third is marked as not hers.
  const row = page.locator('tr', { has: page.getByRole('link', { name: /Олена/ }) });
  await expect(row).toContainText('0 з 2');
  await expect(row.getByRole('img', { name: /не призначено цьому учневі/ })).toHaveCount(1);
});

const AREA = 'Площа прямокутника';
const PERIMETER = 'Периметр прямокутника';

test('pools by task type give each student their share of each type', async ({ browser, page }) => {
  await loginAsTeacher(page);
  await page.getByRole('link', { name: 'Нове заняття' }).click();
  await page.locator('#class').selectOption({ label: 'Демонстраційний клас' });
  await page.getByLabel('Режим').selectOption('graded');
  for (const title of [MAIN, RANGE, INT_DIV, AREA, PERIMETER]) {
    await page.locator('#taskSearch').fill(title);
    await page.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) }).getByRole('checkbox').check();
  }
  await page.getByTestId('builder-pool-by-type').check();
  await expect(page.getByLabel('Скільки завдань дістається кожному учню')).toHaveCount(0);
  await page.getByTestId('pool-type-quiz').fill('1');
  await page.getByTestId('pool-type-code').fill('1');
  await expect(page.getByTestId('pool-type-note-quiz')).toHaveText('Кожен учень отримає 1 з 3 — свій набір, завжди той самий.');
  await expect(page.getByTestId('pool-type-note-code')).toHaveText('Кожен учень отримає 1 з 2 — свій набір, завжди той самий.');
  await page.getByRole('button', { name: 'Створити заняття' }).click();
  await expect(page.getByText('Заняття створено. Код для учнів:')).toBeVisible({ timeout: 10_000 });
  const code = ((await page.locator('p.font-mono.text-2xl').textContent()) ?? '').trim();
  const sessionUrl = (await page.getByRole('link', { name: 'Переглянути заняття' }).getAttribute('href')) ?? '';

  // The teacher's page lists all five; which of them are code tasks.
  await page.evaluate((url) => window.location.assign(url), sessionUrl);
  await expect(page.locator('li[data-task-id]')).toHaveCount(5);
  const idOf = async (title: string) =>
    (await page.locator('li[data-task-id]').filter({ hasText: title }).first().getAttribute('data-task-id'))!;
  const codeIds = [await idOf(AREA), await idOf(PERIMETER)];

  for (const name of ['Олена', 'Тарас']) {
    const student = await (await browser.newContext()).newPage();
    await student.goto(`/s/${code.toLowerCase()}`);
    await student.getByRole('button', { name, exact: true }).click();
    const taskButtons = student.locator('button[data-task-id]');
    await expect(taskButtons).toHaveCount(2);
    const mine = await taskButtons.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-task-id')));
    expect(mine.filter((id) => codeIds.includes(id!))).toHaveLength(1);
    await student.context().close();
  }

  // On the class table, each student has two tasks, and three are marked as not theirs.
  const row = page.locator('tr', { has: page.getByRole('link', { name: /Олена/ }) });
  await expect(row).toContainText('0 з 2');
  await expect(row.getByRole('img', { name: /не призначено цьому учневі/ })).toHaveCount(3);
});

const DISCOUNT = 'Ціна зі знижкою (свій відсоток)';
const POLYGON = 'Заповни пропуски: свій многокутник';

test('fix and fill tasks give each student their own variant, checked against the reference’s own output', async ({
  browser,
  page
}) => {
  await loginAsTeacher(page);
  await page.getByRole('link', { name: 'Нове заняття' }).click();
  await page.locator('#class').selectOption({ label: 'Демонстраційний клас' });
  for (const title of [DISCOUNT, POLYGON]) {
    await page.locator('#taskSearch').fill(title);
    const item = page.getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) });
    await expect(item).toContainText('свій варіант кожному');
    await item.getByRole('checkbox').check();
  }
  await expect(page.getByTestId('variant-count')).toContainText('Індивідуальні варіанти: 2 з 2');
  // Programs go in with insertText, which a session refusing pastes refuses too (AI_CONTEXT.md, Gotchas).
  await page.getByTestId('builder-allow-paste').check();
  await page.getByRole('button', { name: 'Створити заняття' }).click();
  await expect(page.getByText('Заняття створено. Код для учнів:')).toBeVisible({ timeout: 10_000 });
  const code = ((await page.locator('p.font-mono.text-2xl').textContent()) ?? '').trim();

  const student = await (await browser.newContext()).newPage();
  await student.goto(`/s/${code.toLowerCase()}`);
  await student.getByRole('button', { name: 'Олена', exact: true }).click();

  // The fix task: her own percentage, in the prompt and in the broken program.
  await taskRow(student, DISCOUNT).click();
  const prompt = (await student.getByText(/зі знижкою \d+%/).first().textContent()) ?? '';
  const percent = /зі знижкою (\d+)%/.exec(prompt)![1];
  await expect(student.locator('.cm-content')).toContainText(`discount = price * ${percent}`);
  await expect(student.getByRole('button', { name: 'Здати' })).toBeEnabled({ timeout: 30_000 });

  // A wrong fix fails; the right one — for her percentage — passes.
  await typeProgram(student, `price = float(input())\ndiscount = price * ${percent} / 10\nprint(price - discount)\n`);
  await student.getByRole('button', { name: 'Здати' }).click();
  await expect(student.getByRole('heading', { name: 'Ще не те' })).toBeVisible({ timeout: 20_000 });
  await typeProgram(student, `price = float(input())\ndiscount = price * ${percent} / 100\nprint(price - discount)\n`);
  await checkAndPass(student);

  // The fill task: her own number of sides.
  await student.getByRole('button', { name: '← До списку завдань' }).first().click();
  await taskRow(student, POLYGON).click();
  const sides = Number(/правильний (\d+)-кутник/.exec((await student.getByText(/-кутник/).first().textContent()) ?? '')![1]);
  expect([5, 6, 8]).toContain(sides);
  await expect(student.getByRole('button', { name: 'Здати' })).toBeEnabled({ timeout: 30_000 });
  await student.getByLabel('Пропуск 1').fill(String(sides));
  await student.getByLabel('Пропуск 2').fill(String(360 / sides));
  await checkAndPass(student);

  // Same student, same variant, after a reload.
  await student.reload();
  await student.getByRole('button', { name: /^Ціна зі знижкою/ }).click();
  await expect(student.getByText(new RegExp(`зі знижкою ${percent}%`)).first()).toBeVisible();
  await student.context().close();
});
