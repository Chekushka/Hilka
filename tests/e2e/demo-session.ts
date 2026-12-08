import type { Page } from '@playwright/test';

/**
 * From the dashboard, opens the demo session DEMO01 (npm run db:seed:demo).
 * The overview shows only each class's newest sessions, and other specs add
 * sessions to the demo class, so this goes through the class's own view,
 * which lists them all.
 */
export async function openDemoSessionFromDashboard(page: Page) {
  const card = page.locator('li[data-class-id]').filter({ has: page.getByRole('heading', { name: 'Демонстраційний клас' }) });
  const classId = await card.getAttribute('data-class-id');
  // Same origin as the login landed on: its cookie is scoped there (AI_CONTEXT.md, Gotchas).
  await page.goto(new URL(`/dashboard?class=${classId}`, page.url()).toString());
  await page.getByRole('link', { name: /DEMO01/ }).click();
}
