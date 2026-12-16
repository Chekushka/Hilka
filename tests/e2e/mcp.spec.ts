import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * The MCP endpoint (app/api/mcp, docs/AI_CONTEXT.md, "MCP Access"): a teacher
 * mints a token at /tokens, an assistant uses it to read the classes and the
 * catalog and to create a graded lesson with a student on the support route —
 * the student then sees that route's task, exactly as with the builder — and a
 * revoked token stops working on the next call.
 */

const TEACHER_EMAIL = 'demo-teacher@hilka.dev';
const CLASS = 'Демонстраційний клас';
const MAIN = 'Квадрат';
const SUPPORT = 'Набери код: квадрат без циклу';

async function loginAsTeacher(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Електронна пошта').fill(TEACHER_EMAIL);
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  const href = await page.getByRole('link', { name: /\/api\/auth\/verify\?token=/ }).getAttribute('href');
  if (!href) throw new Error('no devLoginUrl link rendered — is the browser job unset from Vercel?');
  await page.goto(href);
}

interface ToolReply {
  isError?: boolean;
  text: string;
  data: Record<string, unknown>;
}

function client(request: APIRequestContext, token: string) {
  let id = 0;
  const rpc = async (method: string, params?: unknown) => {
    const response = await request.post('/api/mcp', {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
      data: { jsonrpc: '2.0', id: ++id, method, params }
    });
    return { status: response.status(), body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  };
  const tool = async (name: string, args: Record<string, unknown> = {}): Promise<ToolReply> => {
    const { status, body } = await rpc('tools/call', { name, arguments: args });
    expect(status).toBe(200);
    const result = body?.result as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
    return { isError: result.isError, text: result.content[0].text, data: result.structuredContent ?? {} };
  };
  return { rpc, tool };
}

test('an assistant with a teacher token creates a lesson with a route; revoking the token ends its access', async ({
  page,
  browser,
  request
}) => {
  // Without a token, or with a made-up one, nothing answers.
  const anonymous = await request.post('/api/mcp', { data: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  expect(anonymous.status()).toBe(401);
  const forged = await request.post('/api/mcp', {
    headers: { Authorization: `Bearer hilka_${'A'.repeat(43)}` },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
  });
  expect(forged.status()).toBe(401);

  // The teacher mints a token; it is shown once, with the command to connect Claude Code.
  await loginAsTeacher(page);
  await page.getByRole('link', { name: 'Доступ для Claude' }).click();
  await expect(page.getByRole('heading', { name: 'Доступ для Claude' })).toBeVisible();
  // Unique per run, so a re-run against the same database finds its own row.
  const tokenName = `e2e assistant ${Date.now()}`;
  const tokenRow = page.locator('li', { hasText: tokenName });
  await page.locator('#tokenName').fill(tokenName);
  await page.getByRole('button', { name: 'Створити токен' }).click();
  const token = ((await page.getByTestId('token-value').textContent()) ?? '').trim();
  expect(token).toMatch(/^hilka_/);
  await expect(page.getByTestId('new-token')).toContainText('claude mcp add --transport http hilka');
  await expect(tokenRow).toContainText('ще не використовувався');

  const { rpc, tool } = client(request, token);

  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
  expect(init.body?.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'hilka' } });
  const listed = await rpc('tools/list');
  const names = ((listed.body?.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
  expect(names).toEqual(expect.arrayContaining(['list_classes', 'search_tasks', 'get_tasks', 'create_session', 'update_session_routes']));
  expect(names).not.toContain('delete_session');

  // Reading: the class and its roster, then the catalog.
  const classes = (await tool('list_classes')).data.classes as { title: string; students: { name: string }[] }[];
  const demo = classes.find((klass) => klass.title === CLASS);
  expect(demo?.students.map((student) => student.name)).toEqual(expect.arrayContaining(['Тарас', 'Соломія']));

  const found = (await tool('search_tasks', { query: 'квадрат', limit: 200 })).data.tasks as { slug: string; title: string; tags: string[] }[];
  const main = found.find((task) => task.title === MAIN);
  const support = found.find((task) => task.title === SUPPORT);
  expect(main && support).toBeTruthy();
  expect(support?.tags).toContain('retype');

  const read = await tool('get_tasks', { tasks: [main!.slug] });
  expect(JSON.stringify(read.data)).toContain('"prompt"');
  expect(JSON.stringify(read.data)).not.toContain('"reference"');

  // Mistakes come back as errors the assistant can act on, naming the choices.
  const wrongName = await tool('create_session', {
    classes: [CLASS],
    tasks: [main!.slug],
    supportTasks: [support!.slug],
    studentRoutes: { Тарасик: 'support' }
  });
  expect(wrongName.isError).toBe(true);
  expect(wrongName.text).toContain('Тарас');
  const noDeadline = await tool('create_session', { classes: [CLASS], tasks: [main!.slug], kind: 'homework' });
  expect(noDeadline).toMatchObject({ isError: true, text: 'Homework needs dueAt, the deadline.' });
  const badArgs = await tool('create_session', { classes: [CLASS] });
  expect(badArgs.isError).toBe(true);
  expect(badArgs.text).toContain('arguments.tasks is required');

  // Creating: a graded lesson, Тарас on the support route, named as the teacher would.
  const created = await tool('create_session', {
    classes: [CLASS],
    tasks: [main!.slug],
    mode: 'graded',
    supportTasks: [support!.slug],
    studentRoutes: { 'тарас ': 'support' }
  });
  expect(created.isError).toBeFalsy();
  const [session] = created.data.sessions as {
    id: string;
    code: string;
    mode: string;
    joinUrl: string;
    sessionUrl: string;
    routes: { support: { students: string[]; tasks: { title: string }[] } };
  }[];
  expect(session.mode).toBe('graded');
  expect(session.routes.support.students).toEqual(['Тарас']);
  expect(session.routes.support.tasks.map((task) => task.title)).toEqual([SUPPORT]);
  expect(session.joinUrl).toContain(`/s/${session.code.toLowerCase()}`);

  // The session is a real one: on the dashboard, and Тарас sees his route's task.
  await page.goto(session.sessionUrl);
  await expect(page.getByText(session.code).first()).toBeVisible();
  const taras = await browser.newPage();
  await taras.goto(`/s/${session.code.toLowerCase()}`);
  await taras.getByRole('button', { name: 'Тарас', exact: true }).click();
  await expect(taras.getByTestId('route-tasks').getByRole('button', { name: SUPPORT })).toBeVisible();
  await taras.close();

  // Changing the routes replaces them as a whole: Тарас off, Соломія on.
  const moved = await tool('update_session_routes', {
    sessionId: session.id,
    supportTasks: [support!.slug],
    extensionTasks: [],
    studentRoutes: { Соломія: 'support' }
  });
  expect((moved.data.routes as { support: { students: string[] } }).support.students).toEqual(['Соломія']);

  // Closing stops the code; the session is still there to read.
  expect((await tool('close_session', { sessionId: session.id })).data).toMatchObject({ open: false });
  expect((await tool('get_session', { sessionId: session.id })).data).toMatchObject({ open: false, code: session.code });

  // Homework: a deadline with a zone, moved later; a past one is refused.
  const due = new Date(Date.now() + 3 * 86_400_000);
  const homework = await tool('create_session', {
    classes: [CLASS],
    tasks: [main!.slug],
    kind: 'homework',
    dueAt: due.toISOString()
  });
  const [hw] = homework.data.sessions as { id: string; kind: string; mode: string; dueAt: string }[];
  expect(hw).toMatchObject({ kind: 'homework', mode: 'graded', dueAt: due.toISOString() });
  const later = new Date(due.getTime() + 86_400_000).toISOString();
  expect((await tool('set_homework_deadline', { sessionId: hw.id, dueAt: later })).data).toMatchObject({ dueAt: later });
  const past = await tool('set_homework_deadline', { sessionId: hw.id, dueAt: '2020-01-01T10:00:00+02:00' });
  expect(past.isError).toBe(true);
  const noZone = await tool('set_homework_deadline', { sessionId: hw.id, dueAt: '2030-01-01T10:00:00' });
  expect(noZone.text).toContain('time zone offset');
  await tool('close_session', { sessionId: hw.id });

  // Pools by task type: 2 of 4 quiz tasks and 1 of 3 code tasks each; both kinds of pool at once is refused.
  const quizzes = (await tool('search_tasks', { grade: 7, type: 'quiz', limit: 4 })).data.tasks as { slug: string }[];
  const codes = (await tool('search_tasks', { grade: 7, type: 'code', limit: 3 })).data.tasks as { slug: string }[];
  const pooled = {
    classes: [CLASS],
    tasks: [...quizzes, ...codes].map((task) => task.slug),
    kind: 'homework',
    dueAt: due.toISOString(),
    poolsByType: { quiz: 2, code: 1 }
  };
  expect((await tool('create_session', { ...pooled, poolSize: 3 })).isError).toBe(true);
  const typed = await tool('create_session', pooled);
  const [typedSession] = typed.data.sessions as { id: string; poolSize: number | null; poolsByType: unknown }[];
  expect(typedSession).toMatchObject({ poolSize: null, poolsByType: { quiz: { size: 2, of: 4 }, code: { size: 1, of: 3 } } });
  await tool('close_session', { sessionId: typedSession.id });

  // Revoked in the page, the token stops working on the next call.
  // Relative to where the login link left the page (its host carries the cookie), not the base URL.
  await page.goto(new URL('/tokens', page.url()).toString());
  page.once('dialog', (dialog) => void dialog.accept());
  await tokenRow.getByRole('button', { name: 'Відкликати' }).click();
  await expect(tokenRow).toContainText('відкликано');
  expect((await rpc('tools/list')).status).toBe(401);
});
