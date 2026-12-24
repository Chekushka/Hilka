/**
 * The MCP tools (lib/mcp/protocol.ts) — what an assistant acting for a teacher
 * can do: read their classes and the task catalog, create a lesson or a
 * homework for their classes, and change an open session's routes, deadline or
 * state. Everything is owner-scoped exactly as the dashboard is, and every
 * write goes through the same functions the browser's routes call
 * (`createSessionsForTeacher`, `saveSessionRoutes`), so the rules cannot drift.
 *
 * Unlike the builder form, which only ever sends ids it was given, an assistant
 * names things — class titles, task slugs, students — so this file resolves
 * names and refuses anything it cannot resolve, with the choices listed, rather
 * than silently dropping it the way the form's untrusted-input path does.
 *
 * No delete tool, on purpose: deleting a session removes its attempts, and that
 * stays a decision taken in the dashboard.
 *
 * Text here is read by the model, not by students or teachers, so it is English
 * (CLAUDE.md conventions); the data it returns — titles, prompts, names — is
 * whatever the database holds.
 */
import type { Teacher } from '@/lib/db/teachers';
import { listClassesForTeacher } from '@/lib/db/classes';
import { listLessonsForPicker, type LessonPickerOption } from '@/lib/db/lessons';
import {
  createSessionsForTeacher,
  listClassesForBuilder,
  listPublishedTasksForPicker,
  type BuilderClassOption,
  type TaskPickerOption
} from '@/lib/db/session-authoring';
import { closeSession, getSessionForTeacher, saveSessionRoutes, setSessionDueAt, type TeacherSessionDetail } from '@/lib/db/sessions';
import { getPublishedTask, getPublishedTaskById } from '@/lib/db/tasks';
import { listTopics } from '@/lib/db/topics';
import { findNonGradedTasks } from '@/lib/lessons/graded-warnings';
import { isUuid } from '@/lib/uuid';
import type { JsonSchema, McpServerInfo, McpTool, ObjectSchema, ToolOutcome } from '@/lib/mcp/protocol';
import { parseCreateSessionRequest } from '@/lib/session/create-request';
import { ROUTE_KEYS, type RouteKey, type StudentRoutes } from '@/lib/session/routes';
import type { SessionTaskSummary } from '@/lib/session/types';
import { TASK_TAGS } from '@/lib/task/tags';
import { TASK_TYPES, type Task } from '@/lib/task/types';

export interface McpContext {
  teacher: Teacher;
  /** The site's own origin, for links back to the dashboard and the join page. */
  origin: string;
}

const MAX_TASK_REFS = 60;
const MAX_FULL_TASKS = 25;

export const MCP_SERVER: McpServerInfo = {
  name: 'hilka',
  version: '1.0.0',
  instructions: [
    'Hilka is a platform where Ukrainian school students (grades 7-9) learn Python. You act for one teacher, on their own classes only.',
    'A session is what students join with a 6-character code: a lesson in class (kind "lesson") or homework over several days (kind "homework", always graded, needs a deadline).',
    'Typical flow: list_classes -> list_topics / search_tasks for the class grade -> get_tasks to read the ones you consider -> create_session.',
    'For a graded session prefer tasks with practiceMaterial=false: tasks marked practiceMaterial=true sit in practice lessons or are additional tasks, which students may already have solved in practice.',
    'Routes give particular students extra tasks in the same session, never graded: "support" is the step-by-step route for students who struggle (tasks tagged easy-start or retype suit it), "extension" is the go-deeper route for fast students (tasks tagged challenge suit it). Name students as they appear in list_classes.',
    'Times are in Ukraine (Europe/Kyiv). Always send dates with an offset, e.g. 2026-12-20T20:00:00+02:00.',
    'Tasks and classes may be named by id or by slug/title. After creating a session, tell the teacher the code and the session link.',
    'Sessions cannot be deleted from here; closing one stops its code from working.'
  ].join('\n')
};

// ---------------------------------------------------------------- helpers

const ok = (data: unknown): ToolOutcome => ({ ok: true, data });
const fail = (error: string): ToolOutcome => ({ ok: false, error });

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const strList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('uk');

function sessionLinks(origin: string, session: { id: string; code: string }) {
  return { sessionUrl: `${origin}/dashboard/sessions/${session.id}`, joinUrl: `${origin}/s/${session.code.toLowerCase()}` };
}

/** A date the model sent: ISO with a zone (a bare local time is ambiguous across the DST change), in the future. */
function parseDueAt(value: string): { ok: true; date: Date } | { ok: false; error: string } {
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(value.trim()) || Number.isNaN(Date.parse(value))) {
    return { ok: false, error: `dueAt "${value}" must be an ISO date with a time zone offset, e.g. 2026-12-20T20:00:00+02:00.` };
  }
  const date = new Date(value);
  if (date.getTime() <= Date.now()) return { ok: false, error: `dueAt ${date.toISOString()} is in the past.` };
  return { ok: true, date };
}

interface Catalog {
  tasks: TaskPickerOption[];
  lessons: LessonPickerOption[];
}

async function loadCatalog(): Promise<Catalog> {
  const [tasks, lessons] = await Promise.all([listPublishedTasksForPicker(), listLessonsForPicker()]);
  return { tasks, lessons };
}

/** Task references (ids or slugs) to published task ids, in order; the ones that resolve to nothing are named. */
function resolveTaskRefs(refs: string[], catalog: Catalog): { ids: string[]; unknown: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const ref of refs) {
    const task = catalog.tasks.find((candidate) => candidate.id === ref || candidate.slug === ref.trim());
    if (task) {
      if (!ids.includes(task.id)) ids.push(task.id);
    } else {
      unknown.push(ref);
    }
  }
  return { ids, unknown };
}

function lessonPlacements(taskId: string, lessons: LessonPickerOption[]): string[] {
  const placements: string[] = [];
  for (const lesson of lessons) {
    const role = lesson.coreTaskIds.includes(taskId) ? 'core' : lesson.additionalTaskIds.includes(taskId) ? 'additional' : null;
    if (role) placements.push(`grade ${lesson.grade} lesson ${lesson.order} "${lesson.title}" (${lesson.kind}, ${role})`);
  }
  return placements;
}

function describeTask(task: TaskPickerOption, lessons: LessonPickerOption[]) {
  return {
    id: task.id,
    slug: task.slug,
    title: task.title,
    topic: task.topicSlug,
    type: task.type,
    difficulty: task.difficulty,
    grades: task.gradeTags,
    tags: task.tags,
    lessons: lessonPlacements(task.id, lessons),
    practiceMaterial: findNonGradedTasks([task.id], lessons).length > 0,
    ...(task.parameterized ? { perStudentVariant: true } : {}),
    ...(task.fileDelivery ? { fileDelivery: true } : {})
  };
}

function resolveClassRefs(
  refs: string[],
  classes: BuilderClassOption[]
): { found: BuilderClassOption[]; unknown: string[] } {
  const found: BuilderClassOption[] = [];
  const unknown: string[] = [];
  for (const ref of refs) {
    const klass =
      classes.find((candidate) => candidate.id === ref) ??
      classes.find((candidate) => normalizeName(candidate.title) === normalizeName(ref));
    if (!klass) unknown.push(ref);
    else if (!found.includes(klass)) found.push(klass);
  }
  return { found, unknown };
}

const classChoices = (classes: { id: string; title: string }[]) =>
  classes.length === 0 ? 'You have no classes yet.' : `Your classes: ${classes.map((c) => `"${c.title}" (${c.id})`).join(', ')}.`;

/**
 * Students named by the model, onto a roster: `{ name or id: route }` to `{ id: route }`.
 * A name no student has, or a route that has no tasks, is an error naming the choices.
 */
function resolveStudentRoutes(
  requested: Record<string, unknown>,
  roster: { id: string; name: string }[],
  routeTaskIds: Record<RouteKey, string[]>
): { ok: true; routes: StudentRoutes } | { ok: false; error: string } {
  const routes: StudentRoutes = {};
  const unknown: string[] = [];
  for (const [ref, route] of Object.entries(requested)) {
    const student =
      roster.find((candidate) => candidate.id === ref) ??
      roster.find((candidate) => normalizeName(candidate.name) === normalizeName(ref));
    if (!student) {
      unknown.push(ref);
      continue;
    }
    if (route !== 'support' && route !== 'extension') continue;
    if (routeTaskIds[route].length === 0) {
      return { ok: false, error: `${student.name} is put on the ${route} route, but that route has no tasks.` };
    }
    routes[student.id] = route;
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `No student named ${unknown.map((name) => `"${name}"`).join(', ')} in this class. The roster: ${roster.map((s) => s.name).join(', ')}.`
    };
  }
  return { ok: true, routes };
}

function describeSession(session: TeacherSessionDetail, origin: string) {
  const names = new Map(session.roster.map((student) => [student.id, student.name]));
  const titles = (tasks: SessionTaskSummary[]) => tasks.map(({ id, slug, title, difficulty }) => ({ id, slug, title, difficulty }));
  const onRoute = (route: RouteKey) =>
    Object.entries(session.routes.studentRoutes)
      .filter(([, value]) => value === route)
      .map(([id]) => names.get(id) ?? id);
  return {
    id: session.id,
    code: session.code,
    class: session.classTitle,
    classId: session.classId,
    kind: session.kind,
    mode: session.mode,
    open: session.open,
    closesAutomaticallyAt: session.open ? session.autoClosesAt : null,
    dueAt: session.dueAt,
    race: session.game,
    allowPaste: session.allowPaste,
    shuffle: session.assignment.shuffle,
    poolSize: session.assignment.poolSize,
    poolsByType: Object.fromEntries(
      session.assignment.pools.map((pool) => [pool.key, { size: pool.size, of: pool.taskIds.length }])
    ),
    tasks: titles(session.tasks),
    improvementTasks: titles(session.improvementTasks),
    routes: {
      support: { tasks: titles(session.routes.support), students: onRoute('support') },
      extension: { tasks: titles(session.routes.extension), students: onRoute('extension') }
    },
    students: session.roster.map((student) => student.name),
    ...sessionLinks(origin, session)
  };
}

async function ownSession(sessionId: string, teacherId: string): Promise<TeacherSessionDetail | null> {
  return isUuid(sessionId) ? getSessionForTeacher(sessionId, teacherId) : null;
}

const NOT_YOUR_SESSION = 'No such session among your classes. Use list_sessions to find its id.';

/** The full text a student sees, by type — what an assistant needs to judge a task, without its answer. */
function taskContent(task: Task, topic: string | undefined) {
  const base = {
    id: task.id,
    slug: task.slug,
    title: task.title,
    type: task.type,
    topic,
    difficulty: task.difficulty,
    grades: task.gradeTags,
    tags: task.tags ?? [],
    hintCount: task.hints.length
  };
  const cases = 'cases' in task && task.cases ? task.cases : [];
  const caseSummary =
    cases.length > 0
      ? {
          testCases: {
            visible: cases.filter((c) => !c.hidden).map((c) => ({ label: c.label ?? null, input: c.stdin })),
            hidden: cases.filter((c) => c.hidden).length
          }
        }
      : {};
  const p = task.payload;
  switch (p.type) {
    case 'quiz':
      return { ...base, prompt: p.prompt, options: p.options, multipleAnswers: p.multiple };
    case 'predict':
      return { ...base, prompt: p.prompt, program: p.code, answerMode: p.answerMode, options: p.options };
    case 'parsons':
      return {
        ...base,
        prompt: p.prompt,
        lines: p.lines.map((line) => line.text),
        distractors: p.distractors ?? [],
        studentSetsIndent: p.indentMode === 'chosen'
      };
    case 'fill':
      return { ...base, prompt: p.prompt, template: p.template, wordBank: p.bank, robotGrid: p.grid !== undefined };
    case 'code':
      return { ...base, prompt: p.prompt, starter: p.starter, surface: p.surface, delivery: p.delivery ?? 'inline', ...caseSummary };
    case 'fix':
      return { ...base, prompt: p.prompt, brokenProgram: p.broken, surface: p.surface, delivery: p.delivery ?? 'inline', ...caseSummary };
  }
}

// ---------------------------------------------------------------- schemas

const taskRefs = (description: string): Extract<JsonSchema, { type: 'array' }> => ({
  type: 'array',
  description,
  items: { type: 'string', minLength: 1 },
  maxItems: MAX_TASK_REFS
});

const sessionIdSchema: JsonSchema = { type: 'string', description: 'The session id (from create_session or list_sessions).', minLength: 1 };

const studentRoutesSchema: JsonSchema = {
  type: 'object',
  description: 'Who is on which route: { "<student name or id>": "support" | "extension" }. Students not listed are on no route.',
  additionalProperties: { type: 'string', enum: ROUTE_KEYS }
};

const dueAtSchema: JsonSchema = {
  type: 'string',
  description: 'Homework deadline, ISO 8601 with a time zone offset, e.g. 2026-12-20T20:00:00+02:00 (Kyiv).',
  minLength: 1
};

const noArgs: ObjectSchema = { type: 'object', properties: {}, additionalProperties: false };

// ---------------------------------------------------------------- tools

export const MCP_TOOLS: McpTool<McpContext>[] = [
  {
    name: 'list_classes',
    title: 'List my classes',
    description:
      "The teacher's classes: id, title, grade, the students' display names (with ids) and the routes the class's latest routed session used.",
    inputSchema: noArgs,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_args, { teacher }) => {
      const classes = await listClassesForBuilder(teacher.id);
      return ok({
        classes: classes.map((klass) => {
          const names = new Map(klass.students.map((student) => [student.id, student.name]));
          return {
            id: klass.id,
            title: klass.title,
            grade: klass.grade,
            students: klass.students,
            lastRoutes: Object.fromEntries(Object.entries(klass.lastRoutes).map(([id, route]) => [names.get(id) ?? id, route]))
          };
        })
      });
    }
  },
  {
    name: 'list_topics',
    title: 'List topics',
    description: 'Curriculum topics in teaching order, with how many published tasks each has (for one grade when given).',
    inputSchema: {
      type: 'object',
      properties: { grade: { type: 'integer', minimum: 7, maximum: 9, description: 'Only topics taught in this grade.' } },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args) => {
      const grade = typeof args.grade === 'number' ? args.grade : null;
      const [topics, tasks] = await Promise.all([listTopics(), listPublishedTasksForPicker()]);
      return ok({
        topics: topics
          .filter((topic) => grade === null || topic.gradeTags.includes(grade))
          .map((topic) => ({
            slug: topic.slug,
            title: topic.title,
            grades: topic.gradeTags,
            publishedTasks: tasks.filter(
              (task) => task.topicSlug === topic.slug && (grade === null || task.gradeTags.includes(grade))
            ).length
          }))
      });
    }
  },
  {
    name: 'search_tasks',
    title: 'Search the task catalog',
    description:
      'Published tasks, filtered. Each result says its topic, type, difficulty (1-5), tags, which lessons it sits in, and practiceMaterial (true: students may have met it in practice, avoid for grading). Use get_tasks to read the full text.',
    inputSchema: {
      type: 'object',
      properties: {
        grade: { type: 'integer', minimum: 7, maximum: 9 },
        topic: { type: 'string', description: 'Topic slug, from list_topics.' },
        type: { type: 'string', enum: TASK_TYPES },
        minDifficulty: { type: 'integer', minimum: 1, maximum: 5 },
        maxDifficulty: { type: 'integer', minimum: 1, maximum: 5 },
        tag: { type: 'string', enum: TASK_TAGS },
        query: { type: 'string', description: 'Words to find in the title or slug.' },
        excludePracticeMaterial: { type: 'boolean', description: 'Only tasks fit for grading.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50.' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args) => {
      const catalog = await loadCatalog();
      const words = (str(args.query) ?? '').toLocaleLowerCase('uk').split(/\s+/).filter(Boolean);
      const matches = catalog.tasks
        .filter((task) => typeof args.grade !== 'number' || task.gradeTags.includes(args.grade))
        .filter((task) => !str(args.topic) || task.topicSlug === args.topic)
        .filter((task) => !str(args.type) || task.type === args.type)
        .filter((task) => typeof args.minDifficulty !== 'number' || task.difficulty >= args.minDifficulty)
        .filter((task) => typeof args.maxDifficulty !== 'number' || task.difficulty <= args.maxDifficulty)
        .filter((task) => !str(args.tag) || (task.tags as string[]).includes(args.tag as string))
        .filter((task) => {
          const haystack = `${task.title} ${task.slug}`.toLocaleLowerCase('uk');
          return words.every((word) => haystack.includes(word));
        })
        .map((task) => describeTask(task, catalog.lessons))
        .filter((task) => args.excludePracticeMaterial !== true || !task.practiceMaterial);
      const limit = typeof args.limit === 'number' ? args.limit : 50;
      return ok({ total: matches.length, shown: Math.min(limit, matches.length), tasks: matches.slice(0, limit) });
    }
  },
  {
    name: 'get_tasks',
    title: 'Read tasks',
    description:
      'The full text of published tasks as a student sees it (prompt, program, options, starter code, visible test inputs), by id or slug. Answers and reference solutions are not included.',
    inputSchema: {
      type: 'object',
      properties: { tasks: { ...taskRefs('Task ids or slugs.'), maxItems: MAX_FULL_TASKS, minItems: 1 } },
      required: ['tasks'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args) => {
      const [topics, refs] = [await listTopics(), strList(args.tasks)];
      const catalog = await listPublishedTasksForPicker();
      const topicSlugById = new Map(catalog.map((task) => [task.id, task.topicSlug]));
      const found = await Promise.all(
        refs.map((ref) => (isUuid(ref) ? getPublishedTaskById(ref) : getPublishedTask(ref.trim())))
      );
      const unknown = refs.filter((_, index) => found[index] === null);
      const titles = new Map(topics.map((topic) => [topic.slug, topic.title]));
      return ok({
        tasks: found
          .filter((task): task is Task => task !== null)
          .map((task) => {
            const slug = topicSlugById.get(task.id);
            return taskContent(task, slug ? `${slug} (${titles.get(slug) ?? slug})` : undefined);
          }),
        ...(unknown.length > 0 ? { notFound: unknown } : {})
      });
    }
  },
  {
    name: 'create_session',
    title: 'Create a lesson or homework',
    description:
      'Creates a session for one or more of the teacher\'s classes and returns its join code and links. One session per class, same tasks and settings. A lesson closes itself 24 hours after it is created, so make it no earlier than the day before; homework stays open until closed. Routes (supportTasks/extensionTasks with studentRoutes) can name students only when one class is given; with several, set them per session afterwards with update_session_routes. A task may appear in only one list.',
    inputSchema: {
      type: 'object',
      properties: {
        classes: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 20, description: 'Class ids or titles.' },
        kind: { type: 'string', enum: ['lesson', 'homework'], description: 'Default "lesson".' },
        mode: {
          type: 'string',
          enum: ['graded', 'practice'],
          description: 'Default "graded". Homework is always graded.'
        },
        tasks: { ...taskRefs('The main tasks, in the order students meet them (ids or slugs).'), minItems: 1 },
        timeLimitMinutes: { type: 'integer', minimum: 1, maximum: 600, description: 'Lessons only. Omit for no limit.' },
        hints: { type: 'boolean', description: 'Whether students may open hints. Default true.' },
        shuffle: { type: 'boolean', description: 'Each student gets the tasks in their own order. Default false.' },
        poolSize: {
          type: 'integer',
          minimum: 1,
          description: 'Each student gets only this many of the main tasks, chosen per student. Omit for all.'
        },
        poolsByType: {
          type: 'object',
          properties: Object.fromEntries(TASK_TYPES.map((type) => [type, { type: 'integer', minimum: 1 }])),
          additionalProperties: false,
          description:
            'Separate pools by task type, each drawn per student on its own: {"quiz": 15, "code": 3} gives every student 15 of the main quiz tasks and 3 of the main code tasks, and all main tasks of the types not named. Replaces poolSize.'
        },
        dueAt: dueAtSchema,
        improvementTasks: taskRefs('Homework only: tasks offered to a student who lost points, to win them back.'),
        supportTasks: taskRefs('Extra tasks for the support (step-by-step) route.'),
        extensionTasks: taskRefs('Extra tasks for the extension (go-deeper) route.'),
        studentRoutes: studentRoutesSchema,
        race: { type: 'boolean', description: 'Lessons only: the opt-in class leaderboard. Default false.' },
        allowPaste: {
          type: 'boolean',
          description:
            'Let students paste code from outside the editor. Default false: pasted code is refused and has to be typed.'
        }
      },
      required: ['classes', 'tasks'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (args, { teacher, origin }) => {
      const kind = args.kind === 'homework' ? 'homework' : 'lesson';
      const homework = kind === 'homework';
      if (homework && args.dueAt === undefined) return fail('Homework needs dueAt, the deadline.');
      if (!homework && args.dueAt !== undefined) return fail('dueAt is for homework only; set kind "homework" or drop it.');
      if (homework && args.timeLimitMinutes !== undefined) return fail('timeLimitMinutes is for lessons only.');
      if (homework && args.race === true) return fail('The class race is for lessons only.');
      if (!homework && strList(args.improvementTasks).length > 0) return fail('improvementTasks are for homework only.');
      if (args.poolSize !== undefined && args.poolsByType !== undefined) {
        return fail('Give poolSize (one pool for all tasks) or poolsByType (a pool per task type), not both.');
      }
      const due = typeof args.dueAt === 'string' ? parseDueAt(args.dueAt) : null;
      if (due && !due.ok) return fail(due.error);

      const classes = await listClassesForBuilder(teacher.id);
      const resolvedClasses = resolveClassRefs(strList(args.classes), classes);
      if (resolvedClasses.unknown.length > 0) {
        return fail(`Unknown class ${resolvedClasses.unknown.map((ref) => `"${ref}"`).join(', ')}. ${classChoices(classes)}`);
      }

      const catalog = await loadCatalog();
      const lists = {
        tasks: resolveTaskRefs(strList(args.tasks), catalog),
        improvementTasks: resolveTaskRefs(strList(args.improvementTasks), catalog),
        supportTasks: resolveTaskRefs(strList(args.supportTasks), catalog),
        extensionTasks: resolveTaskRefs(strList(args.extensionTasks), catalog)
      };
      const unknown = Object.values(lists).flatMap((list) => list.unknown);
      if (unknown.length > 0) {
        return fail(`No published task with id or slug ${unknown.map((ref) => `"${ref}"`).join(', ')}. Use search_tasks.`);
      }
      const seen = new Map<string, string>();
      for (const [list, { ids }] of Object.entries(lists)) {
        for (const id of ids) {
          const other = seen.get(id);
          if (other) {
            const slug = catalog.tasks.find((task) => task.id === id)?.slug ?? id;
            return fail(`Task "${slug}" is in both ${other} and ${list}; a task sits in one list only.`);
          }
          seen.set(id, list);
        }
      }

      const requestedRoutes = (args.studentRoutes ?? {}) as Record<string, unknown>;
      let studentRoutes: StudentRoutes = {};
      if (Object.keys(requestedRoutes).length > 0) {
        if (resolvedClasses.found.length > 1) {
          return fail('studentRoutes name one roster, so they work with a single class. Create the session, then call update_session_routes for each class.');
        }
        const resolved = resolveStudentRoutes(requestedRoutes, resolvedClasses.found[0].students, {
          support: lists.supportTasks.ids,
          extension: lists.extensionTasks.ids
        });
        if (!resolved.ok) return fail(resolved.error);
        studentRoutes = resolved.routes;
      }

      const request = parseCreateSessionRequest({
        classIds: resolvedClasses.found.map((klass) => klass.id),
        mode: homework ? 'graded' : args.mode === 'practice' ? 'practice' : 'graded',
        kind,
        taskIds: lists.tasks.ids,
        timeLimitS: typeof args.timeLimitMinutes === 'number' ? args.timeLimitMinutes * 60 : null,
        hintsEnabled: args.hints !== false,
        shuffle: args.shuffle === true,
        poolSize: typeof args.poolSize === 'number' ? args.poolSize : null,
        poolsByType: args.poolsByType,
        dueAt: due?.ok ? due.date.toISOString() : null,
        improvementTaskIds: lists.improvementTasks.ids,
        supportTaskIds: lists.supportTasks.ids,
        extensionTaskIds: lists.extensionTasks.ids,
        studentRoutes,
        game: args.race === true,
        allowPaste: args.allowPaste === true
      });
      if (!request) return fail('The session settings are not valid.');

      const outcome = await createSessionsForTeacher(teacher.id, request);
      if (!outcome.ok) {
        return fail(
          outcome.error === 'no_deadline'
            ? 'Homework needs dueAt, the deadline.'
            : outcome.error === 'no_tasks'
              ? 'None of the tasks is published.'
              : `Unknown class. ${classChoices(classes)}`
        );
      }
      const created = await Promise.all(outcome.sessions.map((session) => getSessionForTeacher(session.id, teacher.id)));
      return ok({
        sessions: created
          .filter((session): session is TeacherSessionDetail => session !== null)
          .map((session) => describeSession(session, origin))
      });
    }
  },
  {
    name: 'list_sessions',
    title: 'List my sessions',
    description: "The teacher's sessions, newest first: id, class, code, kind, mode, open or closed, task count, deadline.",
    inputSchema: {
      type: 'object',
      properties: {
        class: { type: 'string', description: 'Only this class (id or title).' },
        includeClosed: { type: 'boolean', description: 'Default false: open sessions only.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 20.' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args, { teacher, origin }) => {
      const classes = await listClassesForTeacher(teacher.id);
      const ref = str(args.class);
      const chosen = ref
        ? classes.filter((klass) => klass.id === ref || normalizeName(klass.title) === normalizeName(ref))
        : classes;
      if (ref && chosen.length === 0) return fail(`Unknown class "${ref}". ${classChoices(classes)}`);
      const sessions = chosen
        .flatMap((klass) => klass.sessions.map((session) => ({ ...session, class: klass.title, classId: klass.id })))
        .filter((session) => args.includeClosed === true || session.open)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const limit = typeof args.limit === 'number' ? args.limit : 20;
      return ok({
        total: sessions.length,
        sessions: sessions.slice(0, limit).map((session) => ({ ...session, ...sessionLinks(origin, session) }))
      });
    }
  },
  {
    name: 'get_session',
    title: 'Read a session',
    description: "One of the teacher's sessions: its code, tasks, settings, routes with students' names, and links.",
    inputSchema: { type: 'object', properties: { sessionId: sessionIdSchema }, required: ['sessionId'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args, { teacher, origin }) => {
      const session = await ownSession(String(args.sessionId), teacher.id);
      return session ? ok(describeSession(session, origin)) : fail(NOT_YOUR_SESSION);
    }
  },
  {
    name: 'update_session_routes',
    title: "Change a session's routes",
    description:
      "Replaces an open session's routes as a whole: the tasks of each route and who is on which. Send the complete new state — omitted students end up on no route. A route task cannot also be a main or improvement task.",
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: sessionIdSchema,
        supportTasks: taskRefs('All tasks of the support route (ids or slugs); [] for none.'),
        extensionTasks: taskRefs('All tasks of the extension route (ids or slugs); [] for none.'),
        studentRoutes: studentRoutesSchema
      },
      required: ['sessionId', 'supportTasks', 'extensionTasks', 'studentRoutes'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (args, { teacher, origin }) => {
      const sessionId = String(args.sessionId);
      const session = await ownSession(sessionId, teacher.id);
      if (!session) return fail(NOT_YOUR_SESSION);
      if (!session.open) return fail('This session is closed; its routes can no longer change.');
      if (session.kind === 'check') return fail('A class check has no routes.');

      const catalog = await loadCatalog();
      const support = resolveTaskRefs(strList(args.supportTasks), catalog);
      const extension = resolveTaskRefs(strList(args.extensionTasks), catalog);
      const unknown = [...support.unknown, ...extension.unknown];
      if (unknown.length > 0) {
        return fail(`No published task with id or slug ${unknown.map((ref) => `"${ref}"`).join(', ')}. Use search_tasks.`);
      }
      const main = new Set([...session.tasks, ...session.improvementTasks].map((task) => task.id));
      const clash = [...support.ids, ...extension.ids].find((id) => main.has(id));
      if (clash) {
        const slug = catalog.tasks.find((task) => task.id === clash)?.slug ?? clash;
        return fail(`Task "${slug}" is already one of the session's main tasks; a task sits in one list only.`);
      }
      const both = support.ids.find((id) => extension.ids.includes(id));
      if (both) return fail('A task cannot be on both routes.');

      const resolved = resolveStudentRoutes(
        (args.studentRoutes ?? {}) as Record<string, unknown>,
        session.roster,
        { support: support.ids, extension: extension.ids }
      );
      if (!resolved.ok) return fail(resolved.error);
      const saved = await saveSessionRoutes(sessionId, teacher.id, {
        supportTaskIds: support.ids,
        extensionTaskIds: extension.ids,
        studentRoutes: resolved.routes
      });
      if (!saved) return fail(NOT_YOUR_SESSION);
      const updated = await getSessionForTeacher(sessionId, teacher.id);
      return updated ? ok(describeSession(updated, origin)) : fail(NOT_YOUR_SESSION);
    }
  },
  {
    name: 'set_homework_deadline',
    title: "Move a homework's deadline",
    description: "Moves an open homework's deadline. Late credit is computed when grades are read, so past attempts follow the new deadline.",
    inputSchema: {
      type: 'object',
      properties: { sessionId: sessionIdSchema, dueAt: dueAtSchema },
      required: ['sessionId', 'dueAt'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (args, { teacher, origin }) => {
      const sessionId = String(args.sessionId);
      const session = await ownSession(sessionId, teacher.id);
      if (!session) return fail(NOT_YOUR_SESSION);
      if (session.kind !== 'homework') return fail('Only homework has a deadline.');
      if (!session.open) return fail('This homework is closed.');
      const due = parseDueAt(String(args.dueAt));
      if (!due.ok) return fail(due.error);
      await setSessionDueAt(sessionId, teacher.id, due.date);
      const updated = await getSessionForTeacher(sessionId, teacher.id);
      return updated ? ok(describeSession(updated, origin)) : fail(NOT_YOUR_SESSION);
    }
  },
  {
    name: 'close_session',
    title: 'Close a session',
    description:
      'Closes a session: its code stops working and students can no longer join or submit. Results are kept. No tool opens it again (a teacher can open a lesson again on its page), so confirm with the teacher first.',
    inputSchema: { type: 'object', properties: { sessionId: sessionIdSchema }, required: ['sessionId'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: async (args, { teacher }) => {
      const sessionId = String(args.sessionId);
      const session = await ownSession(sessionId, teacher.id);
      if (!session) return fail(NOT_YOUR_SESSION);
      if (!session.open) return ok({ id: session.id, code: session.code, open: false, note: 'It was already closed.' });
      await closeSession(sessionId, teacher.id);
      return ok({ id: session.id, code: session.code, open: false });
    }
  }
];
