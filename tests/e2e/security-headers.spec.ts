import { expect, test } from '@playwright/test';

/** next.config.ts: what a page may load, and that Python still runs under it. */
test('pages carry the security headers, and Python runs with nothing blocked', async ({ page }) => {
  const blocked: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) blocked.push(message.text());
  });

  const headers = (await page.goto('/practice/g7-29-turtle/g7-turtle-square'))?.headers() ?? {};
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['content-security-policy']).not.toContain('unsafe-eval');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['x-powered-by']).toBeUndefined();

  // The page itself may not evaluate text; the runner's Worker may, and must.
  // (Through a timer: what page.evaluate runs directly is exempt from the policy.)
  await page.evaluate(() => void setTimeout('window.__evaluated = true' as unknown as () => void, 0));
  await expect.poll(() => blocked.length).toBe(1);
  expect(await page.evaluate(() => '__evaluated' in window)).toBe(false);
  blocked.length = 0;
  await page.goto('/runner');
  await page.waitForFunction(() => '__runner__' in window);
  const result = await page.evaluate(async () => {
    const hooks = (window as unknown as { __runner__: { run(code: string, o: object): Promise<{ stdout: string }> } }).__runner__;
    return hooks.run('print(6 * 7)', { mode: 'headless' });
  });
  expect(result.stdout.trim()).toBe('42');
  expect(blocked).toEqual([]);
});
