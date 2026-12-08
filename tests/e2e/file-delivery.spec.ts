import { expect, test, type Page } from '@playwright/test';
import { openDemoSessionFromDashboard } from './demo-session';

/**
 * A file-delivery `code` task inside a session (docs/TASK_SCHEMA.md, "File
 * Delivery"): download the generated starter, "edit it in IDLE" (here: edit
 * the bytes), upload it back, and get the same Check flow an inline task
 * gets. Seeded by content/seed-tasks/grade8-code-idle-hello.json.
 */

const DEMO_CODE = 'demo01';
const TASK_TITLE = 'Перша програма в IDLE';

async function openFileTask(page: Page, name: string) {
  await page.goto(`/s/${DEMO_CODE}`);
  await page.getByRole('button', { name }).click();
  await page.getByRole('button', { name: TASK_TITLE }).click();
  await expect(page.getByRole('button', { name: /Завантажити файл hello_idle\.py/ })).toBeVisible({ timeout: 30_000 });
}

test('downloaded starter carries the header; an edited upload is checked', async ({ page }) => {
  await openFileTask(page, 'Олена');

  // Nothing to run until a file arrives.
  await expect(page.getByRole('button', { name: 'Здати' })).toBeDisabled();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Завантажити файл/ }).click()
  ]);
  expect(download.suggestedFilename()).toBe('hello_idle.py');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const starter = Buffer.concat(chunks).toString('utf8');
  expect(starter).toMatch(/^# .*\n# hilka-task: \S+\n# hilka-version: 1\n/);
  expect(starter).toContain('# Твій код — нижче цього рядка');

  // What IDLE on Windows might plausibly hand back: BOM and CRLF.
  const edited = `﻿${starter}print("Привіт, IDLE!")\n`.replace(/\n/g, '\r\n');
  const input = page.locator('input[type="file"]');

  await input.setInputFiles({ name: 'hello_idle.py', mimeType: 'text/x-python', buffer: Buffer.from(edited, 'utf8') });
  await expect(page.getByText('Отримано файл hello_idle.py')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Здати' })).toBeEnabled({ timeout: 30_000 });

  const [attemptResponse] = await Promise.all([
    page.waitForResponse((response) => response.url().includes('/api/attempts') && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Здати' }).click()
  ]);
  expect(attemptResponse.status()).toBe(201);
  const body = attemptResponse.request().postDataJSON() as { submittedAnswer: { code: string } };
  // Stored verbatim as normalized: no BOM, no CR.
  expect(body.submittedAnswer.code).not.toMatch(/[﻿\r]/);
  expect(body.submittedAnswer.code).toContain('print("Привіт, IDLE!")');
  await expect(page.getByRole('heading', { name: 'Готово!' })).toBeVisible({ timeout: 20_000 });
});

test('a renamed document is rejected with an instruction, not a verdict', async ({ page }) => {
  await openFileTask(page, 'Олена');
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  await page.locator('input[type="file"]').setInputFiles({ name: 'hello_idle.py', mimeType: 'text/x-python', buffer: zip });
  await expect(page.getByRole('alert').filter({ hasText: /./ })).toContainText('Збережи код в IDLE');
  await expect(page.getByRole('button', { name: 'Здати' })).toBeDisabled();
});

test('a wrong extension is rejected before anything else', async ({ page }) => {
  await openFileTask(page, 'Олена');
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'hello_idle.txt', mimeType: 'text/plain', buffer: Buffer.from('print(1)\n') });
  await expect(page.getByRole('alert').filter({ hasText: /./ })).toContainText('.py');
});

test('valid Python Hilka cannot run is FILE_UNSUPPORTED, named, with a replacement', async ({ page }) => {
  await openFileTask(page, 'Олена');
  const source = 'import os\nwith open("data.txt") as f:\n    print(f.read())\n';
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'hello_idle.py', mimeType: 'text/x-python', buffer: Buffer.from(source, 'utf8') });

  const notice = page.getByRole('alert').filter({ hasText: 'Hilka поки що не вміє' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  // A platform limitation, stated as one — never a wrong answer.
  await expect(notice).toContainText('не твоя помилка');
  await expect(notice).toContainText('Рядок 1: модуль os');
  await expect(notice).toContainText('Рядок 2: конструкція with');
  await expect(notice).toContainText('читай через input()');
  await expect(page.getByRole('button', { name: 'Здати' })).toBeDisabled();

  // Fixing it and sending it again clears the notice and lets Check through.
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'hello_idle.py', mimeType: 'text/x-python', buffer: Buffer.from('print("Привіт, IDLE!")\n', 'utf8') });
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Здати' })).toBeEnabled({ timeout: 30_000 });
});

/**
 * Identical uploaded files across students (docs/AI_CONTEXT.md, "Cheating and
 * Trust", point 4): the hash is computed server-side, and the teacher sees a
 * neutral list — a fact, never a verdict.
 */
test('two students passing with the same file are listed for the teacher', async ({ page }) => {
  const shared = Buffer.from('# спільний файл\nprint("Привіт, IDLE!")\n', 'utf8');
  for (const name of ['Олена', 'Соломія']) {
    await openFileTask(page, name);
    await page.locator('input[type="file"]').setInputFiles({ name: 'hello_idle.py', mimeType: 'text/x-python', buffer: shared });
    await expect(page.getByRole('button', { name: 'Здати' })).toBeEnabled({ timeout: 30_000 });
    const [attemptResponse] = await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/attempts') && response.request().method() === 'POST'),
      page.getByRole('button', { name: 'Здати' }).click()
    ]);
    expect(attemptResponse.status()).toBe(201);
    await expect(page.getByRole('heading', { name: 'Готово!' })).toBeVisible({ timeout: 20_000 });
    // The name choice is kept per session in sessionStorage; clear it so the next student can pick.
    await page.evaluate(() => sessionStorage.clear());
  }

  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill('demo-teacher@hilka.dev');
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered');
  await page.goto(href);
  await openDemoSessionFromDashboard(page);

  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Однакові файли' }) });
  await expect(section).toBeVisible();
  await expect(section.getByRole('listitem').filter({ hasText: TASK_TITLE })).toContainText('Олена, Соломія');

  // Bulk download of the submitted files. Fetched in-page for the same
  // origin/cookie reason dashboard.spec.ts gives for the CSV export.
  const filesUrl = await page.getByRole('link', { name: 'Завантажити файли учнів (ZIP)' }).getAttribute('href');
  if (!filesUrl) throw new Error('files link rendered with no href');
  const zip = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return { status: response.status, contentType: response.headers.get('content-type'), bytes: [...new Uint8Array(await response.arrayBuffer())] };
  }, filesUrl);
  expect(zip.status).toBe(200);
  expect(zip.contentType).toBe('application/zip');
  const archive = Buffer.from(zip.bytes);
  expect(archive.readUInt32LE(0)).toBe(0x04034b50);
  // Stored, not compressed: names and each student's latest source sit in the archive verbatim.
  const text = archive.toString('utf8');
  expect(text).toContain(`${TASK_TITLE}/Олена.py`);
  expect(text).toContain(`${TASK_TITLE}/Соломія.py`);
  expect(text).toContain(shared.toString('utf8'));
});
