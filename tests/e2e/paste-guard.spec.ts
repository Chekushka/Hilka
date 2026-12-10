import { expect, test, type Page } from '@playwright/test';

/**
 * Pasting code into the editor (lib/task/paste-guard.ts), asked for by the
 * project owner after grade 9 pasted whole programs instead of working through
 * them. A session refuses code from outside the editor unless the teacher
 * allows it; the student's own code can still be copied and moved. The
 * teacher can switch it on the session page; a reloaded room follows.
 * The class comes from scripts/db/seed-demo-session.ts.
 */

const TEACHER_EMAIL = 'demo-teacher@hilka.dev';
const TASK = 'Квадрат';
const PROGRAM = 'import turtle\nfor i in range(4):\n    turtle.forward(100)\n    turtle.right(90)\n';

async function loginAsTeacher(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered — is the browser job unset from Vercel?');
  await page.goto(href);
}

/** A paste event the way a browser delivers Ctrl+V. */
async function paste(page: Page, text: string) {
  await page.locator('.cm-content').evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** Copies the editor's selection the way Ctrl+C does, without needing clipboard permissions. */
async function copySelection(page: Page) {
  await page.locator('.cm-content').evaluate((element) => {
    element.dispatchEvent(new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
  });
}

async function clearEditor(page: Page) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
}

test('a session refuses pasted code until the teacher allows it; own code still moves', async ({ page, browser }) => {
  await loginAsTeacher(page);
  await page.getByRole('link', { name: 'Нове заняття' }).click();
  await page.locator('#class').selectOption({ label: 'Демонстраційний клас' });
  await page.locator('#taskSearch').fill('квадрат');
  await page
    .getByRole('listitem')
    .filter({ has: page.getByText(TASK, { exact: true }) })
    .getByRole('checkbox')
    .check();
  await expect(page.getByTestId('builder-allow-paste')).not.toBeChecked();
  await page.getByRole('button', { name: 'Створити заняття' }).click();
  await expect(page.getByText('Заняття створено. Код для учнів:')).toBeVisible({ timeout: 10_000 });
  const code = ((await page.locator('p.font-mono.text-2xl').textContent()) ?? '').trim();

  const student = await browser.newPage();
  await student.goto(`/s/${code.toLowerCase()}`);
  await student.getByRole('button', { name: 'Олена', exact: true }).click();
  await student.getByRole('button', { name: new RegExp(`^${TASK}`) }).first().click();
  const editor = student.locator('.cm-content');
  await expect(editor).toBeVisible();
  await clearEditor(student);

  // A whole program from elsewhere: refused, and the student is told why.
  await paste(student, PROGRAM);
  await expect(student.getByTestId('paste-blocked')).toBeVisible();
  await expect(editor).not.toContainText('turtle.forward');

  // A phone keyboard's clipboard inserts it as if typed: refused too.
  await student.keyboard.insertText(PROGRAM);
  await expect(editor).not.toContainText('turtle.forward');

  // Typed by hand, it goes in; a line copied from the editor can be pasted back.
  await student.keyboard.type('import turtle');
  await student.keyboard.press('Enter');
  await student.keyboard.type('turtle.forward(100)');
  await student.keyboard.press('Home');
  await student.keyboard.press('Shift+End');
  await copySelection(student);
  await student.keyboard.press('End');
  await student.keyboard.press('Enter');
  await paste(student, 'turtle.forward(100)');
  await expect(editor.locator('.cm-line', { hasText: 'turtle.forward(100)' })).toHaveCount(2);
  await expect(student.getByTestId('paste-blocked')).toHaveCount(0, { timeout: 10_000 });

  // The teacher allows pasting; the reloaded room accepts the program.
  await page.getByRole('link', { name: 'Переглянути заняття' }).click();
  const toggle = page.getByTestId('paste-toggle');
  await expect(toggle).not.toBeChecked();
  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.ok());
  await toggle.check();
  await saved;

  await student.reload();
  await student.getByRole('button', { name: new RegExp(`^${TASK}`) }).first().click();
  await clearEditor(student);
  await paste(student, PROGRAM);
  await expect(editor).toContainText('turtle.right(90)');
  await expect(student.getByTestId('paste-blocked')).toHaveCount(0);
});
