# Python Learning Platform — AI Context File

> **Read order for any session:** CLAUDE.md, which says which sections of this file and of
> TASKS.md to read.
> Read TASK_SCHEMA.md before touching task types, checks, or the authoring UI.
> Read CURRICULUM.md before planning content or the execution layer.
> Update TASKS.md as work progresses. Do not update this file for routine progress —
> only when architecture or conventions actually change.
>
> **Status: built and live.** TASKS.md is the truthful map of what is built. Anything here that
> no code implements yet is a decision, not a description. What was verified about the engine is
> in SPIKE.md.

## What This Project Is

A browser-based platform for teaching Python to school students aged 12–15 (grades 7–9,
Ukrainian curriculum) who are **not motivated to learn programming**. Students solve short
tasks of six kinds, run real Python in the browser, and get non-punitive feedback. Teachers
author tasks in a dashboard, run timed graded sessions, and read results.

Core loop: read a short task → produce an answer (click / drag / type / write code) → run →
see result in ~1 s → advance. The design bet is that *frequency of small wins* matters more
than depth of feedback.

Three use contexts, deliberately different in strictness:
- **Practice** — anonymous. Progress lives in `localStorage`; a student can press save to
  mint a **progress code** and restore it later on any machine. See "Progress Codes".
- **Session** — teacher-created, joined by 6-character code, student picks their name from a
  class roster. Results persist and are gradable. No passwords, no email, no personal data
  beyond a display name the teacher entered.
- **Homework** — a session with `kind: 'homework'`: the same entry, open for days with a
  deadline, late credit, fixes and improvement tasks, and every device marked. See
  docs/HOMEWORK.md and "Homework" below.

The interface language is Ukrainian; the codebase, comments, and docs are English.

## Tech Stack

| Tool | Purpose | Note |
|---|---|---|
| Next.js (App Router) + TypeScript | App, API routes, single deploy target | Chosen for AI-assisted development speed, not familiarity |
| Vercel Hobby | Hosting | Free tier is not a constraint at this scale (~25 concurrent users) |
| Neon Postgres | Database | Serverless, cold start ~1 s, does **not** pause permanently on inactivity |
| Drizzle ORM | Schema + queries | Schema-as-TypeScript, migrations checked into repo |
| node-postgres | Database driver | Nothing Neon-specific, so tests and CI run on a plain Postgres. `lib/db/client.ts` is the one place to swap in Neon's HTTP driver if per-request connect cost turns out to matter |
| Skulpt | In-browser Python execution | See "Python Runner" |
| CodeMirror 6 | Code editor | Lighter than Monaco, better low-RAM behaviour |
| Tailwind + CSS custom properties | Styling | Design tokens as CSS vars, Tailwind config maps to them |
| dnd-kit | Parsons drag & drop | Keyboard-accessible drag, unlike most alternatives |

Explicitly **not** used, and why:
- **No ASP.NET Core / Angular.** Reusing the chekuns-dev stack would force two hosts and
  eliminate the single-deploy benefit.
- **No Pyodide** in v1. See "Python Runner".
- **No Skulpt turtle renderer.** The module is stubbed. See "Turtle".
- **No authentication for students.** No accounts, no passwords, no email. Teacher auth only.
- **No server-side Python execution** in v1. See "Cheating and Trust".
- **No offline/PWA support.** Dropped deliberately — the product requires network access.
- **No real-time (WebSocket/SSE) teacher view** in v1. Dashboard polls every 10 s.

## Architecture

Single Next.js app. Three surfaces sharing one data layer:

```
/(student)      practice + session runner   → mostly client components
/(teacher)      dashboard, authoring        → mostly server components
/api            route handlers              → the only place that touches the DB
```

Rules:
- **Only route handlers and server components touch the database.** Client components call
  `/api/*`. No DB access from the runner or editor code.
- **Python never executes on the main thread.** Always inside a Web Worker.
- **Checkers are declarative data, never executable code.** A checker is a JSON object
  interpreted by a shared evaluator, so the same evaluator can run client-side (fast feedback)
  and later server-side (trusted grading) without rewriting anything. Storing JS in the
  database and `eval`-ing it would permanently block server-side verification and is forbidden.
- **The runner is behind an interface.** Nothing outside `lib/runner/` may import Skulpt
  directly, so Pyodide can be swapped in for an advanced track without touching the app.
- **Task content is versioned.** An attempt stores `task_version`, never just `task_id`.
- **Nothing compares student output to a stored picture or a stored expected string produced
  by hand.** Expected results are produced by executing the author's reference solution. See
  "Reference Solutions".

## Folder Map (planned)

```
app/
  (student)/
    practice/            anonymous practice mode
    s/[code]/            session join + task runner
  (teacher)/
    dashboard/           class overview, session monitor
    tasks/               task authoring UI
    sessions/            session builder
  api/
    sessions/            create, join, close
    attempts/            submit, list
    tasks/               CRUD (teacher-only)
    progress/            mint and restore progress codes
    export/              CSV
lib/
  runner/                Python execution — Skulpt worker, module stubs, adapter
                         (the only place importing Skulpt)
  checker/               declarative checker evaluator (isomorphic: client + server)
  errors/                Python error → Ukrainian humanized message
  seed/                  deterministic PRNG + task parameterization
  device/                the school-computer mark (school.ts pure, school-client.ts browser)
  game/                  the class race: points and standings from a session's attempts (race.ts, pure)
  mcp/                   the MCP protocol (tools only, stateless JSON over HTTP) — pure; the tools
                         themselves are app/api/mcp/tools.ts
  meta/                  XP, levels, topic progress and garden stages, derived from completed tasks;
                         the character's unlocks (character.ts)
  db/                    Drizzle schema, migrations, queries
components/
  task-types/            one component per task type
  editor/                CodeMirror wrapper, error line marking
  canvas/                turtle canvas renderer + playback; the 8×8 grid view (GridView.tsx)
  meta/                  XP, topic progress, garden, the character
content/
  seed-tasks/            JSON export of tasks, checked into git as backup + handoff format
```

## Database Schema (Drizzle / Postgres)

```
topics
  id, slug, title, order, grade_tags int[], curriculum_ref text, theory_md text

tasks
  id, slug, topic_id, type, title,
  payload jsonb,          -- type-specific, see TASK_SCHEMA.md
  checks jsonb,           -- Check[]
  cases jsonb,            -- RunCase[] | null (input-driven tasks)
  reference jsonb,        -- { code, computedAt, artifacts } | null
  hints jsonb,            -- string[] (ordered, progressively more explicit)
  params jsonb,           -- ParamSpec | null (parameterized variants)
  difficulty smallint,    -- 1..5
  grade_tags int[],
  tags text[],            -- 'retype' | 'easy-start' | 'challenge' (lib/task/tags.ts); metadata,
                          --   editable on a published task without a version bump
  version int,            -- bumped on publish, not on save
  status text,            -- 'draft' | 'published' | 'archived'
  revision jsonb          -- TaskRevision | null: a published task's pending next version
                          --   (lib/task/revision.ts); never read by student-facing queries

teachers
  id, email, role ('teacher' | 'admin'), status ('pending' | 'active' | 'disabled'), created_at

teacher_login_tokens
  id, teacher_id, token_hash, expires_at, used_at, created_at

teacher_api_tokens
  id, teacher_id, name, token_hash, prefix,  -- personal access tokens for /api/mcp ("MCP Access"):
  created_at, last_used_at, revoked_at       --   stored hashed, shown once; prefix only for the list

classes
  id, teacher_id, title,
  students jsonb,                          -- [{ id, name, seed? }]: display names with random ids,
                                           --   nothing more (lib/classes/roster.ts)
  grade smallint | null                    -- 7..9; the session builder opens on it

sessions
  id, class_id, code char(6), mode ('practice' | 'graded'),
  kind ('lesson' | 'homework' | 'check'), -- homework and check are always mode 'graded'
  checks_session_id uuid | null,          -- a class check: the homework it checks
  task_ids uuid[], improvement_task_ids uuid[],
  time_limit_s int | null, hints_enabled bool,
  student_starts jsonb,   -- {[roster id]: ISO time}: when each student's time began (time limit only)
  shuffle bool, pool_size int | null,      -- each student gets pool_size of task_ids
  task_pools jsonb,                        -- [{ key: task type, size, taskIds }]: separate pools, each drawn
                                           --   on its own ("15 of the quiz tasks, 3 of the code tasks");
                                           --   when any is set, pool_size is null
  support_task_ids uuid[], extension_task_ids uuid[],
  student_routes jsonb,                    -- { [roster id]: 'support' | 'extension' } — see "Routes"
  game bool,                               -- lessons only: the class race (lib/game/race.ts) — points
                                           --   for solved tasks and a leaderboard; never part of a grade
  allow_paste bool,                        -- false (the default): the code editor refuses code pasted from
                                           --   outside it (lib/task/paste-guard.ts)
  opens_at, closes_at, due_at, created_at

progress_codes
  code char(8) primary key,   -- human-readable alphabet, no 0/O/1/I/l
  state jsonb,                -- { completedTaskSlugs, look? }; XP and the level are derived from the
                              --   slugs, never stored; look is the character's chosen items
  created_at, updated_at, last_seen_at

attempts
  id, session_id, task_id, task_version,
  student_id text,        -- the roster entry's id: everything keys on it
  student_name text,      -- the name when the attempt was made; never rewritten
  seed bigint,            -- the variant seed the task was served under; null before 0009
  submitted_answer jsonb, passed bool,
  score numeric, hints_used int, duration_ms int,
  flags jsonb,            -- {sourceHash} on file tasks; {activity: {edits, largestPasteChars,
                          --   largestPasteLines}} on homework (counts only); {arrivedAfterS} on one
                          --   that a lost connection kept past the end of the time
  device_id text,         -- random per-browser id from a cookie; not a fingerprint
  voided_at,              -- set when a teacher cancels one device's attempts
  created_at

lessons
  id, slug, grade, order, kind ('mandatory' | 'practice'), title, curriculum_ref,
  explanation_md text, core_task_ids uuid[], additional_task_ids uuid[]

unmatched_errors
  id, type, message,      -- a PyError no lib/errors/ rule matched
  occurred_at,             -- client's Date.now() when it happened
  created_at
```

Non-obvious invariants:
- `classes.students` is a plain list of display names, each with a random id (12 hex
  characters, minted by the server, unique within the class) and nothing else. It is **not** a
  table of students and must never grow into one — the "no registration" constraint depends on
  this staying trivial. The id exists so the name can change: attempts, variants and pools key
  on it, so a rename is one field and moves nothing. Display names stay distinct within a class,
  because students pick themselves by name. A name that was on a roster when ids were introduced
  (migration 0009) carries `seed` — that name — which keeps seeding its variants and pools, so
  nothing moved under anyone mid-homework; everyone added later seeds from the id
  (`seedKeyOf`). A removed student's attempts keep their id and the name stored on them.
- `attempts` is append-only. A retry is a new row. "Best attempt" is a query, not an update.
  The one exception is `voided_at`: a teacher cancels what one device did under a student's name
  (docs/HOMEWORK.md, section 2). A voided row keeps its content, is shown marked on the student
  card, and is left out of everything that counts — `listAttemptsForSession`, the rules and grades.
  One teacher action reaches past the row level, decided as a whole-assignment operation,
  never an edit of one result: **deleting a session** (or a whole class) removes its attempts
  with it, and a homework's class checks with theirs (`deleteSession`, `deleteClass`).
- `sessions.code` is unique only among currently open sessions. Codes are recycled.
- **A lesson and a class check close themselves 24 hours after they were created** (decided with
  the project owner): nobody closed them by hand, and a working code shows the class's names.
  Homework is closed only by the teacher. No scheduler does it — "open" is worked out when asked
  (`lib/session/lifetime.ts`, and `whereOpen` in `lib/db/session-open.ts` for SQL), so never test
  `closes_at is null` alone. The unique index still does, so whoever takes a code releases it
  from a session past its day first (`releaseCode`). The teacher can open a closed lesson again
  for another day — one made in advance — which sets `opens_at`.
- `tasks.version` is bumped on publish. Draft edits are invisible to students — this is what
  makes it safe to edit a task while a class is working. A published task is never edited in
  place: edits go to `tasks.revision`, which passes the same publish gate before its fields
  replace the live columns as the next version. Its `type` never changes, because earlier
  attempts' answers are read by type.
- `reference.artifacts` is derived, never hand-written. It is recomputed on publish.
- `tasks.slug` exists because task content lives in git as JSON and is imported
  (`npm run db:seed`). A re-import into a fresh database must update the same rows rather than
  duplicate them, and uuids are not stable across databases. `topics.slug` is the same idea.
  It is a content key, not an identifier: foreign keys still use uuids.
- `lessons.*_task_ids` cannot carry a foreign key. The seed validates every reference before
  writing, and every reader skips ids that are missing or unpublished.
- `unmatched_errors` carries no student, session or task reference on purpose — it is
  telemetry to grow `lib/errors/`'s rule base from, not an attempt record, and rule 8 rules
  out anything that could identify who hit it.

## Progress Codes

Practice-mode progress is saved without accounts. First save mints an 8-character code and
writes a `progress_codes` row; entering that code on any machine restores the state.

- `localStorage` stays the primary store. The code is portability and backup — on the same
  machine the student resumes with no code involved.
- Alphabet excludes visually ambiguous characters (`0 O 1 I l`). Displayed grouped
  (`ABCD-EFGH`), accepted case-insensitively, dashes and spaces stripped on input.
- Codes are random, never sequential, and the entry endpoint is rate-limited — an 8-character
  code is a bearer credential for someone else's progress.
- Restoring **merges** rather than replaces: union of completed tasks; the character's look has
  no union, so this device's wins and a device that never changed it takes the code's. XP is derived from that
  set by task difficulty (`lib/meta/progress.ts`), so it needs no merge rule of its own. A student
  who practised on two machines must not lose one by entering a code in the wrong order.
- `last_seen_at` exists so abandoned rows can be pruned later. Nothing prunes them yet.

On a school computer none of this stays in `localStorage` — see "School Computers".

Known weakness, accepted: a lost code is unrecoverable and students in this age group will lose
them. Mitigate in the UI — show the code again on every save, make it copyable, and let a
teacher attach a code to a roster name in the dashboard. The eventual fix is roster-linked
practice progress, after which codes become a fallback rather than the mechanism.

## School Computers

Decided with the project owner: classroom PCs are shared, and the next student must not see,
continue or overwrite the last one's practice. A browser **marked as a school computer** leaves
nothing about a student behind; every other browser behaves as before.

- **The mark** is the cookie `hilka_school=1` (`lib/device/school.ts`), set or cleared at `/school`
  — a teacher opens it once on each classroom PC; the dashboard links it. A cookie rather than
  `localStorage` so the server sees it too. It describes the machine, never a student (rule 8),
  and marking or unmarking clears practice data from both storages.
- **Practice progress** and its code live in `sessionStorage` (`lib/practice/local-progress.ts`),
  so they end with the browser. A browser left open between lessons is the common case, so they
  are also dropped after `SCHOOL_IDLE_MS` (20 min) with no key press or click — checked on every
  read, every key press or click, and once a minute (`SchoolComputerBar`).
- **Every change is saved to the progress code at once** (debounced, minting a code on the first
  change). Dropping the local copy therefore loses nothing the code cannot bring back. The bar
  under the app bar shows the code; «Завершити» saves, shows it once more, wipes and goes home.
- **Teacher login** on a marked PC is a browser-session cookie, signed for 8 hours instead of
  30 days, for browsers that restore session cookies (`createTeacherCookie`).
- **What stays, on purpose:** the device mark (`hilka_device`, "Homework") is a random id for the
  PC, not the student, and is what lets a teacher see that two names worked on one machine; the
  theme choice; and the session room's chosen name in `sessionStorage`, which is per tab and per
  session code — with the unfinished answers typed in that room (`lib/task/draft.ts`), also in
  `sessionStorage`. Practice drafts follow practice progress: dropped on idle, and «Завершити»
  takes every draft, a session's included.
- **Unsent attempts** (below) are in `sessionStorage` too. «Завершити» forgets them, but first says
  that a handed-in answer is not stored yet and would be lost.
- The progress endpoints' rate limits are a classroom's worth per IP, since a class sits behind
  one school address and every student now saves and restores through them
  (`lib/practice/progress-rate-limiter.ts`).

## Public Endpoints

Several routes answer anyone: attempts, progress codes, sign-up, both logins, unmatched errors.
What holds for each of them:

- The body is read by `readJson` (`lib/http/body.ts`), which stops at a size limit and answers 413.
- Each has a rate limit (`lib/http/rate-limit.ts`) sized for a whole class behind one school
  address. Over it is 429; for an attempt that only means later, since the outbox sends it again.
- An attempt's body goes through `parseAttemptBody` (`lib/session/attempt-body.ts`), which refuses
  only what cannot be an attempt. Odd counts are brought into range and characters Postgres
  refuses are replaced, because a 500 would make the browser send the same answer again for ever.
- The task version an attempt claims is capped at the published one. An older one is honest when a
  task was republished during the lesson, so it is kept — and the teacher's re-check lists by name
  every attempt it could not judge.
- An id from a URL is checked by `isUuid` (`lib/uuid.ts`) inside the query that takes it, so a bad
  one is a 404 wherever it is used.

**Response headers** are set in `next.config.ts`: a Content-Security-Policy on every page (scripts
from this site only, no `eval`, no framing), and the usual small ones everywhere. Skulpt needs
`eval` and keeps it, because a Worker follows the policy sent with its own script and
`/_next/static` carries none — a policy added there would stop Python. A new outside resource (an
image host, a script, an API called from the browser) must be added to the policy or it is blocked.
`app/(dev)/` pages answer 404 when `VERCEL_ENV` is `production`.

## Unsent attempts

The room shows a program's result from the browser's own checker, before the server has the
attempt; a quiz, a prediction and a parsons answer wait for the server's verdict, which comes back
through the same outbox ("Cheating and Trust"). So every attempt goes through an outbox (`lib/session/outbox.ts`, pure; browser side
`use-attempt-outbox.ts`) that keeps it in `sessionStorage` until the server has answered for it,
and sends it again after a lost connection, a timeout or a 5xx.

- **Sent twice, stored once.** The browser mints the attempt's uuid and it becomes the row's id.
  `POST /api/attempts` answers 200 for one it already has, 201 for a new one.
- **Only this app's own answer is final** (`outcomeOf`): `stored`, 409 `no_checks_left`,
  `task_changed` or `time_up`, 403 `invalid_session`, 400 `invalid_body`, 413. A school proxy's 200 or 403 page is not an answer.
- **Order holds per task**, since a graded task counts its first attempt; one stuck task does not
  hold up the others.
- **The student is told** by `SaveStatus` from the first failed send, never about one still on
  its way. An unsent Check counts as used, also after a reload (`own-attempts.ts`). One with no
  verdict yet is neither a pass nor a miss: the task says it is waiting, its answer cannot be
  changed, and the student can work on another.
- **The server dates the attempt when it arrives.** Homework handed in offline before the deadline
  and stored after it counts as late: the browser's clock cannot be trusted with that. The student
  card shows the time; the teacher decides.
- Closing the tab loses what is unsent; the browser asks first. `localStorage` would survive that,
  but would leave a student's answer on a shared computer.

## Teacher Auth

Magic link, no passwords — `~5 accounts total; anything heavier is over-engineering`
(CLAUDE.md). A teacher requests a link for their email; `teacher_login_tokens` stores it
**hashed** and single-use (`used_at`), expiring after 15 minutes. Verifying the token starts a
session that is **not** a database row: `lib/auth/session-cookie.ts` signs
`teacherId.expiresAtMs` with `AUTH_SECRET` (HMAC-SHA256) and reads it back the same way, so
logging in costs one insert and one update, never a session table to prune.

**Email goes through Resend** (`lib/auth/login-email.ts`, plain `fetch`, no SDK), configured by
`RESEND_API_KEY` and `EMAIL_FROM` — a sender on a domain verified in Resend. The send runs in
Next's `after()`, past the response, so timing does not reveal whether an address is a teacher's,
and a failed send is logged, never surfaced. Outside a real Vercel deployment
(`process.env.VERCEL`) the route also returns the link as `devLoginUrl` and logs it — this is
what lets CI and the Playwright suite log in without an inbox, since both build and `next start`
in production mode too, where `NODE_ENV` alone can't tell a real deployment from a test run. On
Vercel the link is never logged: it is a bearer credential. Without the two variables on Vercel,
nothing is sent and the route logs an error — login fails closed.

**Sign-up with approval** — decided with the project owner, replacing "teachers are provisioned
directly in the database". A teacher asks for access at `/signup`, which stores the address as a
`pending` row; the superuser approves it (`active`), rejects it (the row is deleted, so the
address may ask again), or later disables it (`disabled` — classes and sessions kept, login
refused). Only `active` teachers get a login link, and `getCurrentTeacher` treats any other status
as logged out, so disabling takes effect on the teacher's next request, not when their 30-day
cookie runs out. `request-link` and `signup` both answer identically whatever the address's state,
so neither can be used to find out who has an account; `signup` is rate-limited, since each new
address writes a row. `request-link` is limited twice, since each request may send an email: 30 per
15 minutes from one network address, and 5 emails per teacher in the same time, counted in
`teacher_login_tokens` so it holds across instances. A teacher over the limit gets the usual
answer. Both limits apply only where emails are really sent, so CI can log in as often as it needs. Addresses are stored trimmed and lowercase (`lib/auth/email.ts`).

**The superuser** manages that, at `/admin`. It is deliberately not a teacher row and not a magic
link: a login and a scrypt password hash in the environment (`SUPERUSER_LOGIN`,
`SUPERUSER_PASSWORD_HASH`, made by `npm run superuser:hash`, `lib/auth/superuser.ts`), so it works
on an empty database and when email delivery does not. This is the one password in the system.
Its session is its own signed cookie (`hilka_admin`, `lib/auth/admin-cookie.ts`): 8 hours,
`SameSite=Strict`, and signed over the current password hash as well as `AUTH_SECRET`, so changing
the password ends every superuser session at once. Five failed logins per 15 minutes per address,
then nothing is checked until the window passes (successful logins do not count). Unset or
malformed variables — or a missing `AUTH_SECRET`, which signs its cookie — mean there is no
superuser: fail closed, but gracefully, unlike the teacher side. `/admin/login` shows a notice
naming the missing variable (names only, never values) instead of the form, the login API answers
503 and logs the reason, the admin API answers 401 (`superuserReadiness`). The
unused `role: 'admin'` column predates this and does not grant anything.

**Access notifications** go through Resend like the magic link (`lib/auth/access-email.ts`, sent
after the response by `lib/auth/deliver-email.ts`). A new request is announced to
`SUPERUSER_EMAIL` — optional, and only an address to write to, never a login — with a link to
`/admin`; only a request that actually created a row is announced, so repeating one sends
nothing. A teacher who gains access (approved, re-enabled, or added directly) gets a link to
`/login`, never a login link itself, since that expires in 15 minutes. Rejecting and disabling
send nothing. Outside Vercel with no Resend settings the email is logged instead.

## MCP Access

Decided with the project owner: an assistant (Claude Code) may act **as a teacher** to prepare
their classes' work from a description — choose tasks from the catalog, create a lesson or a
homework, put particular students on a route, move a deadline, close a session. It does not author
tasks or lessons: publishing needs the reference run in a browser ("Reference Solutions"), and the
catalog is shared content, so that stays in the authoring UI and in `content/`.

- **The endpoint** is `POST /api/mcp`, a route handler (rule 4), speaking the Model Context
  Protocol over stateless Streamable HTTP: one JSON-RPC message in, plain JSON out, no SSE stream
  and no session state — what a serverless function can offer. The protocol is
  `lib/mcp/protocol.ts` (pure, hand-written: `initialize`, `ping`, `tools/list`, `tools/call`, and
  an argument check against each tool's JSON Schema), the tools are `app/api/mcp/tools.ts`.
- **The credential is a personal access token**, not the cookie: `Authorization: Bearer hilka_…`,
  256 random bits, stored as a SHA-256 hash (`teacher_api_tokens`, `lib/auth/api-token.ts`,
  `lib/db/api-tokens.ts`), shown once at `/tokens` with the `claude mcp add` command that uses it.
  The teacher names and revokes tokens there (at most 10 active). A token whose teacher is no
  longer `active` stops working on the next call, as the cookie does. Tokens are minted and
  revoked **with the cookie only**, so a leaked token cannot mint another; and the endpoint reads
  **only** the bearer token, never the cookie, so no page in the teacher's browser can make it act
  for them. OAuth, which claude.ai and the desktop app's connectors expect, is not built — Claude
  Code accepts a header, and that is what the owner uses.
- **The same rules as the browser.** `create_session` and `update_session_routes` go through the
  functions `POST /api/sessions` and the dashboard's routes editor call
  (`lib/session/create-request.ts`'s `parseCreateSessionRequest`, `createSessionsForTeacher`,
  `saveSessionRoutes`): own classes only, published tasks only, a task in one list only, students
  from that roster only. The difference is in naming: the form only ever sends ids it was given,
  an assistant names classes, tasks (by slug) and students — so the tools resolve names and
  **refuse** what does not resolve, listing the choices, instead of silently dropping it.
- **What the assistant sees**: the teacher's classes with the students' display names (the owner
  agreed — routes are set by name; nothing new is stored, rule 8 is unchanged, but those names do
  reach the assistant's provider), the published catalog with each task's lessons and whether it is
  practice material (`findNonGradedTasks`), a task's text as the student sees it — never its
  checks or reference solution — and the teacher's sessions.
- **What it cannot do**: delete a session or anything recorded in one (that removes attempts —
  a decision for the dashboard), touch another teacher's classes, author or publish content, or
  read results (not built yet).

## Python Runner

**Skulpt, in a Web Worker, behind an adapter.**

```ts
interface PythonRunner {
  run(code: string, opts: {
    mode: 'interactive' | 'headless';
    stdin?: string[];              // headless: queue consumed by input()
    timeoutMs: number;             // default 5000, excludes time spent waiting for input
    randomSeed?: number;           // headless: makes `random` deterministic
    exprs?: string[];              // `expr` check bodies, evaluated after the run
    onStdout?(chunk: string): void;
    onInputRequest?(prompt: string): Promise<string>;   // interactive only
  }): Promise<RunResult>;
  // Parse only, nothing executes: file delivery's upload linter reads the tree first.
  // The tree is engine-neutral and CPython-`ast`-shaped (PyAstNode), not Skulpt's.
  parse(code: string): Promise<ParseResult>;
  // Stops the run in progress, one waiting in input() included; it resolves with stopReason 'user'.
  cancel(): void;
  // warmUp() and run() reject only when the engine itself is gone; the next call starts a new one.
}

interface RunResult {
  stdout: string;
  error: PyError | null;     // { type, message, line, col }
  drawing: Segment[];        // turtle output, empty when unused
  grid: GridRun | null;       // the robot's steps, bumps, reachedGoal; null when unused
  timedOut: boolean;          // did not finish — stopped, for the reason below
  stopReason: 'time' | 'frozen' | 'output' | 'drawing' | 'user' | null;  // set exactly when timedOut is
  inputsConsumed: number;
  vars: Record<string, PyValue>;        // module globals after the run — powers var_equals
  exprResults: Record<string, boolean>; // opts.exprs, keyed by their own text — powers expr
}
```

Why Skulpt over Pyodide: ~1.5 MB vs 8–12 MB, which matters on school connections and 4 GB
machines; `input()` is a supported suspension hook; infinite-loop protection is built in
(`Sk.execLimit`). Cost: Skulpt implements a subset of Python, not CPython.

Execution must go through `Sk.misceval.asyncToPromise`, not the synchronous path. Suspensions
are what make `input()`, `time.sleep`, and cooperative timeout handling possible, and they work
inside a Worker over `postMessage` — no `SharedArrayBuffer`, so no COOP/COEP headers on Vercel.

`Sk.execLimit` is wall-clock. It must be **paused while waiting for input**, or a slow typist
gets "your program stopped responding". `time.sleep` does count: a program may not sleep past
its limit.

**A run always ends.** Three things stop a program, and each says which it was (`stopReason`), so
the student is told what happened rather than "too long" for everything:

- **Its own limits, inside the Worker.** `Sk.execLimit` for time, and caps on what it may print
  and draw (`lib/runner/limits.ts`: 100 000 characters, 20 000 turtle marks). A program that never
  stops printing used to hand the page a megabyte of text, and an endless turtle loop 700 000
  segments, which froze or crashed the tab after the program itself had ended. What was produced
  up to the cap is kept and shown.
- **A watchdog on the page** (`skulpt-runner.ts`). `execLimit` is checked between the program's
  steps, so one step that never ends — `10 ** 10 ** 10`, `[0] * 10 ** 10` — is out of its reach.
  1.5 s past the limit, not counting `input()`, the page pings the Worker and half a second later
  ends it: no answer means `frozen`, an answer means it was only asleep in `time.sleep` (`time`).
  What had been printed is kept, because every chunk is posted as it is printed.
- **The student.** «Зупинити» takes the place of Run once a program has run for half a second,
  including while it waits in `input()`. A stopped Check judges nothing and uses no attempt.

Module stubs live in `lib/runner/modules/`, alongside `str-unicode.ts`, which patches Skulpt's
ASCII-only `str` letter/case methods at load. `turtle` and `random` are replaced (see below);
`math` and `time` pass through. `time.sleep` must yield a suspension rather than block.

Verification of Skulpt's actual language coverage, turtle behaviour, and input loop is the
first task of the project. See SPIKE.md — everything else assumes it passes.

## Turtle

Turtle is the curriculum's own visual layer — grade 7 is built on it and grade 9 returns to it
(CURRICULUM.md). It is therefore the **primary** visualization, and the invented 8×8 grid world
is secondary.

The grid was built after turtle, on request, and stays secondary: additional tasks in the
linear-algorithm, loop and debugging lessons, never a lesson's core. It follows turtle's shape —
a module stub of our own (`lib/runner/modules/robot.ts`, `import robot`) records what happened
and draws nothing; the world is task data (`payload.grid`) handed to the runner with every run
so `can_move()` can answer and a rock can stop the robot; the checker only reads the recorded
facts (`grid_goal`). Bumps do not raise — the picture shows them. Details in TASK_SCHEMA.md,
"Grid".

**Skulpt's turtle renderer is not used.** It draws into a DOM element, which does not exist in
a Worker, and it would put rendering on the wrong side of the runner boundary. Instead
`lib/runner/modules/turtle.ts` provides a stub implementing the same surface
(`forward`, `backward`, `left`, `right`, `goto`, `setheading`, `penup`, `pendown`, `pencolor`,
`pensize`, `circle`, `speed`, `home`, `dot`) that records geometry and draws nothing.

Output is a segment log, pen-down movements only:

```ts
interface Segment { x1: number; y1: number; x2: number; y2: number;
                    color: string; width: number; line: number | null }
```

`line` is the source line that produced the segment, used for playback highlighting. Obtaining
it from the Skulpt frame is **unverified** — if it fails, fall back to call order, which is
equivalent for the linear code grade 7 writes.

**API fidelity is a hard constraint, not a nice-to-have.** File-delivery tasks (see "File
Delivery") mean code written in Hilka must run unchanged in IDLE, on real CPython's real `turtle`
module. The stub's function signatures — `forward`, `backward`, `left`, `right`, `goto`,
`setheading`, `penup`, `pendown`, `pencolor`, `pensize`, `circle`, `speed`, `home`, `dot`, and
their aliases — must match CPython's `turtle` exactly: same names, same parameter order, same
defaults. No convenience functions of the stub's own, however small, because a student who takes
their program home and finds it broken against real turtle has suffered the same trust failure
as being handed a wrong grade. SPIKE.md carries the signature comparison for the functions grade
7 actually uses.

Rendering happens on the main thread from this log. One renderer draws both the student's
result and the target, so they are guaranteed to share scale, theme, and coordinate system.

### Comparison rules

Never compare command logs. `right(90)` and `left(270)` produce identical pictures and
different logs; failing a correct-but-different solution is exactly the event that makes a
reluctant student close the tab.

Normalize before comparing: round coordinates to 1 px, order each segment's endpoints
canonically, drop zero-length segments, and treat the result as a **set**. Check kinds are
`shape_equals`, `shape_contains`, and `shape_props` — specified in TASK_SCHEMA.md.

### On screen

The target renders as a translucent outline **underneath** the student's drawing. Divergence
becomes visible before any message appears — a geometric mistake is seen, not explained.

Because playback comes from our own log, each segment can be tied to its source line and
replayed with a scrubber, highlighting the line as it draws. That covers grade 7 lesson 40
(«покрокове виконання») without an interpreter-level stepper.

## Input

Two execution modes, and the difference is pedagogical rather than technical.

**Run → interactive.** A real input line inside the output panel, with a caret, no modal. The
program blocks, the student types, execution resumes. The grade 8 PyPizza project only makes
sense if the pizza can actually be ordered.

**Check → headless test cases.** The task stores several input sets; the code runs once per
set with `stdin` pre-queued, and each run carries its own checks. That is the same «добір
тестових даних» the grade 9 programme teaches at lesson 37 — encountered a year earlier as
platform mechanics rather than as a dry topic.

### The comparison trap

Exact `stdout` comparison is fatal here. One student writes `print("Введіть вагу:")`, another
writes `input("Вага: ")`, a third prints nothing at all. All three are correct and all three
fail an exact match.

For input-driven tasks, checks ignore prompt text and look only at results: `number_close`,
`numbers_equal`, `last_line_equals`. `stdout_equals` survives only for tasks with no input,
where the required output is stated verbatim in the task text.

### Error rule that matters most

The single most common mistake in grade 8 is arithmetic on the string `input()` returns. The
humanization rule for it must be first in the rule base and must not read like a traceback:

> `input()` завжди дає текст, навіть коли ти ввів число. Щоб рахувати, оберни його:
> `int(input())`.

If `TypeError: can only concatenate str (not "int") to str` reaches a student, half the class
is lost on the first project of the year.

## File Delivery

Grade 8 lesson 43 («Середовища для написання коду. Транслятори») and the grade 9 project lessons
(31–44) require students to work with real `.py` files in a real editor, not a browser sandbox.
The classroom machines have IDLE installed and colleagues already teach with it, so IDLE is the
target — Hilka adapts to IDLE, it does not recommend a replacement (CURRICULUM.md). A
file-delivery task lets a student download a `.py` file, edit it in IDLE, and upload it back to
be checked.

This deliberately breaks the ~1 s feedback loop the rest of the product is built around. That
cost is accepted, not overlooked: the goal of this mode is teaching students to work with files
outside a browser sandbox, which the curriculum requires at these two points and nowhere else.
Every other task stays inline for exactly this reason — file delivery is the exception, not a
new default.

**Sequencing rule.** A file-delivery task may only follow a task on the same concept the student
has already passed in-browser. The humanized error layer (`lib/errors/`) never reaches a student
working in IDLE — IDLE shows CPython's own traceback, unfiltered — so a student meeting a new
concept for the first time inside a file task has no safety net if it goes wrong. The in-browser
task is what teaches the concept; the file task is what teaches working with it outside the
sandbox. The two are not interchangeable and the second must not substitute for the first.

The rule is **enforced where tasks are ordered, never as a lock** — decided with the project owner.
A hard lock would rest on practice progress, which lives in one browser's `localStorage`, and would
shut out a student who did the in-browser task on another machine; a teacher who assigns a file task
on its own does so on purpose. So the lesson form and the session builder warn about a file task
with no prerequisite before it (without refusing the save), a unit test holds `content/` to the rule,
and a student who opens a file task before passing its prerequisite sees a note pointing at it while
the task stays usable. "The same concept" is approximated as the same topic, and "passed in-browser"
as a task where the student writes code (`code`, `fix`, `fill`): `lib/task/prerequisite.ts`.

**Engine divergence.** There is no "Skulpt format" — Skulpt executes ordinary `.py` files, the
same bytes IDLE would run. The problem is coverage: Skulpt implements a subset of Python, so code
that runs correctly in IDLE (real CPython) can fail in Hilka, and the reverse is just as bad — a
task that only works because of a Skulpt quirk would fail the same student's file when they take
it home. Automatic rewriting of student code to paper over the gap is rejected outright: checking
code the student did not write destroys trust in the grade. Two stages:

- **v1 — safe subset + compatibility linter.** A documented allow-list of constructs confirmed
  empirically by SPIKE.md (TASK_SCHEMA.md has the list). On upload, the AST is parsed before
  anything runs; a construct outside the list is rejected with a message naming the replacement
  (e.g. an unverified format spec like `f"{x:>8}"` → `round(x, 2)` or `+`) and stating plainly that this is a limitation of Hilka's
  engine, not a mistake by the student. See TASK_SCHEMA.md's `FILE_UNSUPPORTED`.
- **v2 — server-side CPython, for file tasks only.** The planned completion of this feature, not
  a vague possibility to revisit later — without it the linter is easy to mistake for the final
  design and grow instead of retire. A sandboxed serverless function runs the uploaded file on
  real CPython and returns stdout and program state; the same declarative `Check[]` evaluates the
  result, unchanged. This removes engine divergence entirely, and as a side effect closes the
  devtools-tampering hole in "Cheating and Trust" below for exactly the tasks that are graded —
  a file already went through a real interpreter server-side, so there is nothing left in the
  client to tamper with. The 2–4 s latency this brings (the same cold-start cost already accepted
  elsewhere in "Cheating and Trust") is irrelevant here: the student has already spent minutes in
  IDLE before uploading, not seconds waiting on a Run button.

**Storage.** The uploaded source is stored verbatim in `attempts.submitted_answer`, the same
column every other task type already writes its answer to — a teacher reviewing a session sees
exactly the file the student returned, not a re-serialized approximation of it.

**v1 scope limit.** Single file only. Multi-file projects with local imports (`import` of a
sibling module) are out of scope for v1 — grade 9's project lessons may eventually need this, but
nothing in the curriculum requires it before the file-delivery mode itself exists.

### CPython vs Skulpt

Differences that matter for grades 7–9 file-delivery content. This list is a summary for
orientation, not the source of truth — **SPIKE.md is authoritative**, because "doesn't support
X" and "supports X but reports it differently" lead to different decisions, and only a check that
actually ran the code can tell them apart.

- No filesystem, no `os`, no `sys` — a file-delivery program that tries to read another file or
  inspect `sys.argv` runs in IDLE and fails in Hilka, silently if not caught by the linter.
- Limited standard library — `math` and `random` are covered (SPIKE.md check 1); most of the rest
  is unverified and therefore outside the safe subset by default.
- Built-in types are not subclassable the way CPython allows.
- f-string format specs: `.Nf`, widths, alignment, `,`, `%` and `e` are confirmed (SPIKE.md
  check 1, "File-delivery safe subset"), but `.Nf` rounds an exact binary tie away from zero where
  CPython rounds to even — `f"{2.5:.0f}"` is `3` in Hilka, `2` in IDLE.
- Skulpt's own `str.isalpha`/`isalnum`/`isupper`/`islower`/`istitle`/`title`/`swapcase` are
  ASCII-only; the runner replaces them with CPython-matching versions (see Gotchas).
- Float repr is shorter: `0.1 + 0.2` prints `0.3`, where IDLE prints `0.30000000000000004`.
- `:=`, `match` and `f"{x=}"` are SyntaxErrors.
- Error message text differs from CPython's (see the Gotchas entry on `str + int`) — irrelevant
  inside Hilka, where `lib/errors/` matches Skulpt's wording, but it means a student cannot use
  Hilka's error message to debug the same program in IDLE, and vice versa.
- Execution is slower than CPython — irrelevant for the short programs this curriculum assigns.

## Reference Solutions

Every task that executes Python stores `reference.code` — the author's correct solution.
On publish, the platform runs it and stores the derived artifacts: expected stdout per case,
expected segment set for turtle, expected variable values.

This matters for three reasons: hand-typed expected values drift from reality; a task whose
reference stops passing after a runner upgrade is caught automatically; and the `fix` task type
needs both a broken and a correct version anyway.

**A publish is rejected if the reference solution does not pass the task's own checks.** This
single rule removes most authoring errors before a class ever sees them.

## Error Humanization

`lib/errors/` maps `PyError` to a Ukrainian message. Rule-based: match on error type plus a
pattern over the message, produce `{ title, explanation, hint, line }`. Falls back to a generic
calm message rather than ever surfacing a raw traceback.

This layer is the highest-value part of the product for the target audience and the one that
decays silently — every unmatched error reaching a student as raw text is a dropout risk. Log
unmatched errors so the rule base grows from real classroom data.

A program that was stopped is not an error in the student's eyes and must not be phrased as one:
`humanizeStop(stopReason)` says what happened and where to look, without blame.

A rule is tested by running the mistake itself through Skulpt (`humanize.test.ts`), so a pattern
written from memory of CPython's wording fails the test instead of never firing in class.

## Cheating and Trust

**In a session the server judges what needs no Python** — `quiz`, `predict`, `parsons`
(`lib/task/judge.ts`, the same evaluator, in `POST /api/attempts`). The browser sends only what the
student chose and gets the verdict and the check messages back. It never holds the answer:
`withoutAnswer` leaves out the checks and a prediction's computed output, and a parsons program's
lines go out sorted by their text, numbered by that order (`parsonsBank`), because the author's
numbering *is* the answer. The server turns bank numbers back into the author's before storing, so
everything the teacher sees reads as before. What a task is judged on (`lib/task/criteria.ts`) is
worked out on the server for the same reason. Only the published version can be judged, so an
answer to a replaced one is `task_changed`: no try is used and the room loads the new version.
Practice keeps judging in the browser with the full task: nothing there is graded, and any answer
can be tried until it passes. So a published task used in a test can be met in practice first.

**The server keeps the time limit** (`lib/session/time-limit.ts`). A student's clock starts when the
server first hands them a task, not when they pick a name, so a wrong name picked by mistake costs
nobody anything; `sessions.student_starts` holds it, so a new tab or browser does not restart it.
After the end no task is given and no Check taken, except one handed in on time and kept back by
the connection: up to 15 minutes, on the browser's word, and marked on the student card. The
teacher can give a student the whole time again there; opening a closed lesson again does it for all.

For the tasks that run Python the checker is still the browser's, so a student with devtools can
mark one passed. Mitigated rather than solved:

1. **Parameterized variants.** `tasks.params` defines placeholder ranges; concrete values are
   derived from `seed = hash(session_id + seed_key + task_id)` (`lib/seed/`), where the seed key
   is the student's roster id — or, for a student on a roster before ids, their name then
   (`seedKeyOf`); the seed is stored on each attempt for the re-check. Deterministic,
   so a teacher's report reproduces what the student saw, and different at adjacent desks. This
   defeats copying from a neighbour, which is the realistic threat. Built for `code`, `fix` and
   `fill`, session-only: `GET /api/sessions/[code]/tasks/[taskId]` resolves and substitutes the
   variant server-side before the response reaches a browser. A console variant checks with
   `matches_reference`, whose expected output is the reference's own on the same input (still
   not built: an authoring UI, `predict` variants — docs/HOMEWORK.md, section 5b).
2. **Task shuffling and per-student pools** in any session (`lib/seed/assignment.ts`, seeded like
   variants): each student may get K of the N tasks, in their own order — or K of each task
   type's tasks, a separate pool per type (`sessions.task_pools`, `lib/session/type-pools.ts`).
   The server holds a student to their own tasks.
3. **Pasting refused** in every session unless the teacher allows it (`sessions.allow_paste`,
   decided with the project owner after grade 9 pasted whole programs). The code editor refuses
   text pasted, dropped or inserted at once from outside it; the student's own code still moves
   (`lib/task/paste-guard.ts`). It makes copying cost typing — which is the point, since typing a
   program is where reading it starts — and does not stop retyping from a phone.
4. **Behavioural facts** on homework attempts: the largest paste and the edit count, counts only
   (`lib/task/activity.ts`). With similar code and constructs not taught yet, they are shown to
   the teacher as facts (docs/HOMEWORK.md, section 5a). The teacher decides. The system never
   accuses anyone.

Devtools tampering with a program's result is detectable, not prevented: the teacher's re-check re-runs every stored
passed answer in the teacher's browser through the same `lib/task/check-code.ts` the room uses,
and lists any that does not pass (docs/HOMEWORK.md, section 5a). The intended full fix is still a
serverless function re-running the declarative checks on final submission (cold start 2–4 s is
acceptable once per task, not per run). The architecture is already shaped for this — checks are
data and the evaluator is isomorphic. Do not introduce anything that breaks that.

5. **File-delivery tasks add their own threat.** A file is easier to pass around than typed code
   — forwarding a `.py` attachment costs nothing, where copying code by hand at least costs
   effort. Mitigations are the same parameterized-variant mechanism as above (a passed-around
   file still carries the sender's seed, and their output will not match the receiver's task),
   plus storing a hash of the uploaded source per attempt and flagging identical hashes across
   different students in the same session. The flag goes to the teacher, same as every other
   behavioural flag here — the system never accuses anyone, it surfaces a fact and lets a human
   decide. v2 (server-side CPython, "File Delivery" above) closes devtools tampering specifically
   for graded file tasks; it does not address file-sharing, which stays mitigated rather than
   solved.

For parameterized turtle and input tasks, the reference solution is executed per-seed at
publish time only if the parameter space is small; otherwise expected artifacts are computed
on demand and cached.

## Course Structure

Decided by the teacher (docs/CURRICULUM.md, "Scale of the addressable content"): content is not
tied to the timetable, because lessons are lost to power cuts and air-raid alerts. A grade's
content is an ordered list of **mandatory lessons** (an explanation of a key idea plus core
tasks — the only material a graded session should draw from) and **practice lessons**
(skippable, not recommended to skip), each practice lesson carrying **additional tasks**. Fast
students work in the same topics, going deeper through those additional tasks — there is no
separate advanced track.

**Data model: a `lessons` row**, not a tag on topics or tasks. A lesson holds its grade, its
order (the ministry lesson number, a reference and a sort key, never a date), its kind, a
Markdown explanation, and two ordered uuid arrays — core and additional task ids. Arrays rather
than a join table for the same reason as `sessions.task_ids`: order is the point, and a task may
appear in more than one lesson. Content lives in `content/lessons/` and is imported by slug like
tasks. Explanations show static code only — nothing on the explanation screen runs Python.
`topics.theory_md` is superseded by the lesson explanation and unused by students.

**The explanation is a deck of cards** (project owner, after students skipped the page): `---`
splits it into cards, and two fenced blocks add the interactive part — a «Як думаєш?» card
(code and the outputs to choose from; always answered before moving on, never punished) and a
«Запам'ятай» rule, which is also what the task panel shows. Still nothing runs on the student's
screen: a guess's answer is the author's mark, proven by running the code in the teacher's
browser before a save and in `verify:references` for content — rule 5 the way `predict`'s choice
mode already satisfied it. Finishing a deck earns XP in practice; it is never graded.

## Routes

Requested by the teacher: a student who is lost in the topic or not engaging needs something to
do that they can finish; one who finished early needs more. Decided as **routes in one session**,
not a label on the student:

- A session may carry two extra task lists — the **support** route («Крок за кроком»: retype and
  easy-start tasks, placed *before* the main tasks) and the **extension** route («Глибше»:
  challenges, *after* them) — and `student_routes`, which roster ids are on which. Everyone else
  sees the main tasks only. Same topics as the lesson, so this is not an advanced track.
- **Never on the roster.** A persistent "needs support" or "advanced" mark on a roster entry would
  be a judgement about a child that follows them from lesson to lesson — personal data in the
  sense of CLAUDE.md rule 8, and the first step of `classes.students` growing into a students
  table. A route records what work was handed out today; the builder can copy the class's last
  routes («Як минулого разу»), which is a choice made again each time. If a teacher later asks for
  a standing mark, that is a rule-8 decision for the project owner, not an extension of this.
- **Never graded, never limited.** Route tasks are free practice inside any session
  (`lib/homework/rules.ts`, `routeTaskIds`): unlimited Checks even in a graded lesson or homework,
  left out of progress, results and grades, like additional tasks (see "Grading").
- **Neutral to the class.** Students never see a route's name; the room shows one heading for
  either («Ще завдання для тебе»). Only the student's own route tasks reach their browser
  (`GET /api/sessions/[code]/me`), never the session's whole route map; `POST /api/attempts` and
  the task route accept a route task only from a student on that route.
- The builder fills routes from the bank, or suggests tasks by tag on the main tasks' topics
  (`suggestRouteTasks`). Routes can also change on an open session's page, since a teacher
  often sees only in class who needs one; the server cleans them the same way. The class table marks each routed student with the route and how many of
  its tasks they solved; the student card lists them.
- **Several classes at once** share the route tasks, not the students: a route's tasks are about
  the lesson, so every class's session gets them; who is on a route names one roster, so with
  several classes nobody is yet, and the teacher picks students on each class's session page
  (the created screen links there).

## Homework

Designed and decided with the project owner in docs/HOMEWORK.md; this is the architecture.

- **Not a subsystem.** A session with `kind: 'homework'`, `mode: 'graded'`, a `due_at`, and
  `improvement_task_ids` beside `task_ids`. Builder, room, attempts, dashboard and exports are the
  session's own, branching on `kind`.
- **One set of rules, applied twice.** `lib/homework/rules.ts` (pure) says what a student may still
  do on a task in any session: a practice lesson never limits, a graded lesson allows one Check,
  homework allows a first Check and two fixes, an improvement task one Check once a main task's
  first Check failed. The room derives everything it shows from it; `POST /api/attempts` applies
  the same function to the stored attempts inside a transaction holding a per-(session, name,
  task) advisory lock, and refuses with 409. The room reads the student's attempts back on entry
  (`GET /api/sessions/[code]/me`), so state survives reloads and devices in every session.
- **Identity is free; devices are marked.** No secret behind a roster name (rule 8, and decided:
  option D). A random id in an httpOnly cookie marks every attempt; the student is told; the
  teacher sees devices per name and can void one device's attempts. Nothing is ever blocked on a
  device, and the system never concludes who did what.
- **Late is judged when read.** Lateness comes from each attempt's time against the current
  `due_at`, never stored, so moving a deadline re-judges past work.
- **A class check is a session that grades another.** `kind: 'check'` with `checks_session_id`
  pointing at the homework: an ordinary graded session in class, with no grade of its own. The
  homework's grade reads the checks' attempts and lowers a task whose check failed to the fix
  credit; nothing about a check is stored on the homework itself.

## Grading

Decided with the teacher. Hilka **suggests** a grade; the teacher decides. Students see the
**rules and the scale before they start** — by the school's rules they must know what they get and
for what (project owner, 2026-11; this replaced "students never see anything of the grade"). They
do not see the suggested number itself: their results say which tasks they solved.

- **What students are shown is generated, never written twice.** The rules and the 12-point
  scale come from `lib/grading/config.ts` through `lib/grading/explain.ts`; each graded task's
  criteria come from its checks and cases through `lib/task/criteria.ts` and never contain an
  expected value. Every Check that still counts is confirmed in a modal first
  (`components/task/CheckGate.tsx`).

- Only **graded sessions** produce a grade, and they should draw only from mandatory lessons
  ("Course Structure"). Practice and additional tasks never lower anyone's grade.
- **First Check only.** A graded session locks each task to its first Check
  (`lib/homework/rules.ts`, enforced by the room and by `POST /api/attempts`); a Check whose
  program crashes is not an attempt.
- **Points by difficulty**: 1–2 → 1 point, 3 → 2, 4–5 → 3.
- **Partial credit**: a task with input cases earns the share of cases it passed
  (`attempts.score`, reported by `lib/task/use-task-runner.ts`; a pass is always 1).
- **Hints** stay the session's on/off switch; a task solved after opening a hint earns 75%.
- **Share → grade**, three grades per level, the middle widened on purpose:
  початковий 1–3 up to 15%, середній 4–6 up to 60%, достатній 7–9 up to 75%, високий 10–12
  above, evenly spaced inside each level.
- **10–12 needs a fully solved task of difficulty 4–5**; otherwise the grade stops at 9. A session
  with no such task says so on the dashboard.
- **Nothing submitted → no grade** (the teacher's «н»), never an automatic 1.

- **Homework** (`lib/homework/grade.ts`): a main task earns the best of its first Check and two
  fixes, a fix at 70%; each Check also takes the hint credit and the late credit of its moment —
  up to two days late 70%, later 50%. Improvement tasks count on their first Check and only
  recover lost points; the 10–12 band needs a hard task passed on a first Check, never a fix. A
  task failed in a class check of the homework is capped at the fix credit and opens no band;
  passing it, or not being checked, changes nothing.

The numbers live in `lib/grading/config.ts` as data, not inlined in the logic — teachers disagree
about grading, and a per-session override is the planned next step.

## Conventions

- Code, comments, identifiers, commit messages, and all `.md` docs: **English**.
- All user-facing strings: **Ukrainian**, in `messages/uk.json`. No inline Ukrainian in JSX.
  Error-humanization rules and task content are data, not code, and are the exception.
- IDs are UUIDs except `sessions.code` and `progress_codes.code`.
- Design tokens are CSS custom properties defined once; Tailwind config references them. No
  hard-coded hex values in components.
- Every task type implements one shared component interface. Adding a seventh type must not
  require touching the runner, the session flow, or the dashboard.
- Any new check kind is added to TASK_SCHEMA.md in the same commit as its evaluator.

## Gotchas

Fills in from real bugs found in this project. Do not pre-populate with generic advice.
Unverified assumptions live in SPIKE.md until confirmed, then move here if they turn out to be
traps.

**A module stub cannot see the source line.** Skulpt's compiler emits `$currLineNo` as a local
of the compiled function, not as a global, so a JS module such as the turtle stub has no way to
read it; `Sk.currLineNo` is only populated at suspensions. `Segment.line` is therefore always
null in practice and playback highlighting uses call order. Equivalent for the linear code grade
7 writes, but it rules out line highlighting for anything with branches.

**A suspending builtin *can* see its line — through the suspension, not the frame.** `input()`
returns a promise, which Skulpt turns into a suspension that every compiled frame wraps in its
own, each recording `$filename` and `$lineno`. A `'Sk.promise'` handler passed to
`asyncToPromise` that returns nothing observes that chain without taking it over; the innermost
`<stdin>.py` frame is the `input()` line (`lib/runner/suspension-line.ts`). The handler runs
after `inputfun` returns, so the worker posts `input-request` in a microtask, once the line is
known. Turtle calls never suspend, which is why this does not rescue `Segment.line`.

**In the browser tests a teacher is logged in on `localhost`, not on the base URL.** Playwright's
`baseURL` is `http://127.0.0.1:3000`, but `next start` builds `devLoginUrl` from its own idea of
the origin, `http://localhost:3000`, so after the login link the teacher cookie belongs to
`localhost`. A later `page.goto('/something')` lands on `127.0.0.1`, with no cookie, on the login
page. Navigate by clicking, or with `new URL(path, page.url())`, as `tests/e2e/mcp.spec.ts` does.

**Skulpt's error text is not CPython's.** The grade 8 archetype `input()` + `+ 1` gives
`TypeError: cannot concatenate 'str' and 'int' objects`, where CPython 3 says `can only
concatenate str (not "int") to str`. No shared substring, so the rules in `lib/errors/` match
Skulpt's wording. A future engine swap invalidates the whole rule base, not just its edges.

**A browser's own error arrives as Skulpt's `ExternalError`.** `"a" * 2 ** 30` or `"{:.200f}"`
fail inside JavaScript, and Skulpt wraps that as `ExternalError: RangeError: Invalid string
length`. `lib/runner/describe-error.ts` unwraps it, so a rule matches on `RangeError`; some of
Skulpt's own `TypeError`s (`abs("a")`) come the same way.

**A program's `except:` catches Skulpt's `TimeLimitError` too.** Throwing it once is not enough to
stop `while True: try: print() except: pass`. Whoever throws it also sets `Sk.execStart` to the
past, so the next loop step throws again outside the `try`, and records the reason in a flag
instead of reading it from the exception that finally arrives.

**A key press that opens a dialog also presses the button it focuses.** Enter in the prediction
field opens the confirm question, which focuses «Ні»; without `preventDefault` on the keydown the
browser then activates that button and the question closes before anyone sees it.

**`Math.min(...array)` overflows the stack on a long array.** Around 120 000 arguments in Chromium.
Measuring a drawing goes through `boundingBox` in `lib/checker/geometry.ts`, which is a loop.

**Skulpt reports one message for every syntax mistake.** A missing colon, a
line that should be indented, an indent with nothing above it and an unclosed
quote all arrive as `SyntaxError: bad input`. The message cannot distinguish
them, so the rules in `lib/errors/` read the student's own source line to tell
which mistake it was. There is no `IndentationError` type at all.

**`col` is null for SyntaxError.** `traceback[0].lineno` is reliable; `colno` is 0 for runtime
errors and absent for syntax errors. The editor can mark a line, not a column.

**`sslmode=require` does not mean what libpq means by it.** `pg` currently treats
`require`, `prefer` and `verify-ca` as aliases for `verify-full`, and warns on every
connection that `pg` v9 will switch them to libpq semantics, which verify no certificate at
all. Nothing is wrong today, but the upgrade that changes it will silently stop verifying
Neon's certificate unless the connection strings say `verify-full` by then.

**Skulpt does not echo an `input()` prompt.** With `inputfunTakesPrompt = true` the text arrives
at `inputfun`, but nothing writes it to output. The output panel must print the prompt itself,
or the student sees a bare cursor where the question should be.

**A global named `name`, `length`, `for`, `class`, … is stored mangled.** Skulpt's compiler
(`fixReserved` in its `compile.js`) suffixes any Python identifier that collides with a JS
reserved word or an `Object`/`Function` prototype member — `name`, `length`, `constructor`,
`toString`, `for`, `class`, and about seventy others — with `_$rw$` before using it as a
property key, because the compiled module scope is a plain JS object and bare `name` or
`length` would hit the real `Function.prototype`/`Object.prototype` member instead of storing
the student's value. `lib/runner/py-values.ts` reads the finished program's globals for
`var_equals` and strips that suffix (`$` is not a legal character in a Python identifier, so
the strip is always unambiguous) — anyone reading `module.$d` directly for a future check kind
needs the same unmangling, or a task whose reference solution happens to use a variable called
`name` silently reports it as `undefined`.

**A parsons task's checks reference lines by position, not by content.** `payload.lines[i]`'s
index *is* the identifier `order_equals.lines` and `Submission.orderedLines[].index` use —
there is no separate id field. `lib/task/parsons.ts`'s `parsonsPool` extends the same index
space for `distractors`, at `payload.lines.length + i`, specifically so a distractor can never
collide with a real line's index and always fails the length/order comparison in
`evaluate.ts`'s `order_equals` case. Editing `payload.lines` — reordering, inserting, deleting —
without recomputing every check's `lines` array silently breaks a published task; there is no
runtime check for this because the checker only sees `Submission`, never `payload`. The publish
gate (`app/api/tasks/[id]/publish/route.ts`, `parsonsCanonicalSubmission`) does catch it before
anything reaches a student, but a `PATCH` to a draft's checks alone, without touching the
lines, will not.

**`request.url` inside a route handler does not reflect the Host header it was actually sent
to, at least under `next start` in this sandbox.** A request to `http://127.0.0.1:3000/api/x`
and one to `http://localhost:3000/api/x` both report `request.url` as `http://localhost:3000/...`
— confirmed with curl against both hosts. Any route building an absolute URL from it (the
magic-link's `devLoginUrl` in `app/api/auth/request-link/route.ts`, via
`new URL(path, request.url)`) always redirects to the `localhost` origin, so the browser's
teacher-session cookie ends up scoped to `localhost`, never to whatever origin the page was
actually loaded from. Harmless for a normal click-through login — the redirect just carries the
browser there too — but it breaks anything that assumes the *current* page origin matches
`playwright.config.ts`'s `baseURL` (`127.0.0.1`) after logging in: `page.request` always targets
that configured baseURL for a relative path, regardless of where `page.goto` actually navigated,
so a `page.request` call made after login silently drops the cookie and reads back as logged
out. `tests/e2e/task-authoring.spec.ts` uses an in-page `fetch` (via `page.evaluate`) for every
authenticated call instead, the same way the student flow's own `/api/attempts` call already
does — that always matches the page's real current origin.

**`/api/progress`'s rate limiter is in-memory, so it only limits per warm serverless
instance, not globally.** `lib/http/rate-limit.ts`'s `createFixedWindowLimiter` keeps its
counters in a `Map` at module scope — correct within one instance, but Vercel can and does run
several instances of the same function concurrently, each with its own counters, so the
effective limit on guessing a progress code is `maxAttempts × (instances currently warm)`, not
`maxAttempts`. Acceptable at this project's scale (~25 concurrent users, and 31^8 codes to
guess even per instance), but it is not the hard global guarantee the name suggests. A durable
store (a Postgres table, Upstash) would close the gap if the scale ever changes.

**Skulpt's letter and case methods are ASCII-only — patched.** Unpatched, `"абв".isalpha()`,
`"ж1".isalnum()`, `"ЖУК".isupper()` and `"жук".islower()` are all `False`, and `"кіт".title()`
and `.swapcase()` leave Cyrillic alone: silently wrong grades on any Ukrainian string task.
`lib/runner/modules/str-unicode.ts` replaces those seven at load, in both the Worker and the Node
loader. A method descriptor keeps its function in **two** places — `$meth` (called via the type,
`str.isalpha(s)`) and `d$def.$meth` (what a bound method `s.isalpha` is built from) — and patching
only one leaves the other path ASCII. `upper`, `lower`, `capitalize` were already Unicode-aware;
`isdigit`/`isnumeric` remain ASCII-only (harmless for Ukrainian). If the Skulpt upgrade ever
renames these internals, the corpus's `methods-str-unicode-sweep` goes red in CI.

**Skulpt's AST is not CPython's, in three non-obvious ways.** `lib/runner/ast.ts` normalizes it,
but anyone reading Skulpt's tree directly will trip on them: operators are the
`Sk.astnodes.Add` constructors themselves (name on `prototype._astname`), not node instances;
contexts (`Load`/`Store`) carry no name at all and are only recognizable by identity with
`Sk.astnodes.Load`; and every expression inside an f-string reports **line 1**, not its own
line. Also, `Sk.parse` reads the language version from `Sk.configure` — before any run has
configured the engine it parses as Python 2, so both loaders configure Python 3 at startup.

**Next.js renders its own `role="alert"` on every page.** The route announcer
(`next-route-announcer`) is an `aria-live` element with `role="alert"`, so
`page.getByRole('alert')` in a Playwright spec always finds at least one element, even on a page
that shows no alert. Scope the locator to the component (`page.locator('form').getByRole('alert')`
in `tests/e2e/lessons.spec.ts`).

**`turtle.goto` raised `AttributeError` — patched.** Skulpt's `fixReserved` applies to attribute
names too: a Python attribute whose name is a JS reserved word (`Sk.builtin.str.reservedWords_`)
is looked up under `name + '_$rw$'`. A `$builtinmodule` that only sets `mod.goto` is therefore
invisible to `turtle.goto(...)`. `goto` was the only turtle name affected, and no seed task used it
until the grade 7 animation lessons did. `lib/runner/modules/turtle.ts` now registers any
reserved name under both keys, on the module and on `Turtle`; a future JS-side module needs the
same treatment for names like `delete`, `new` or `default`.

**`getByText` matches a `<textarea>`'s server-rendered value, and "disabled" is also true mid-run.**
A React `<textarea value=…>` is server-rendered with its value as a text node, so
`page.getByText('label')` finds the textarea on first paint whenever its JSON contains that label —
long before anything the label was meant to appear in. `tests/e2e/task-authoring-ui.spec.ts`'s
hidden-case test waited on a case label that way, then asserted Publish disabled: that resolved
instantly, while the reference was still running and Publish was disabled merely because no run
had finished. The assertion was vacuous, and it hid a real bug — `DraftTaskEditor` and
`FixDraftEditor` enabled Publish on any clean run without evaluating a single check. It "flaked"
only because a warm engine sometimes finished the run before the assertion looked. Wait on
something that only exists after the outcome (an exact locator, a result message), never on
state that is also true before it.

**The code editor's caret was black in the dark theme.** `CodeEditor` does not use CodeMirror's
`drawSelection`, so the caret is the browser's native one, coloured by `caret-color` on
`.cm-content` — a `.cm-cursor` rule styles nothing. CodeMirror's base theme sets that to black for
any editor not flagged dark, and ours never is (the theme switches through CSS variables, not
through CodeMirror), so the caret vanished on the dark code background. `caretColor: 'var(--ink)'`
in the editor theme fixes it; `tests/e2e/editor-caret.spec.ts` checks both themes.

**Content inserted above a scrolled panel pushes itself out of view.** From `lg` the workspace's
task panel scrolls on its own. When a Check passes, `SuccessPanel` is inserted at the top of that
panel; if the student had scrolled it down (to the theory or a hint), the browser's scroll
anchoring keeps what they were reading in place, so the new panel lands entirely above the
visible area — viewport ratio 0, not merely off by a little. That is how students in class
"could not find" the next-task button. `SuccessPanel` scrolls the panel back to itself
(`scrollIntoView({ block: 'nearest' })`), and the way on is also on the dock bar now;
`tests/e2e/workspace.spec.ts` reproduces the scrolled case. Anything else that appears at the
top of a scrolling region in response to an action needs the same treatment.

**`next dev` does not hydrate pages opened on `127.0.0.1`.** Next 16 treats `127.0.0.1` as a
different origin from the `localhost` it serves dev resources for, so a browser pointed at
`http://127.0.0.1:3000` under `npm run dev` gets server HTML that never hydrates: the editor stays
blank, localStorage progress never shows and buttons do nothing, with nothing in the page to say
why. Production (`next start`, which Playwright uses) is unaffected. Open dev on `localhost`.
`next dev` also appends an agent-rules block to `CLAUDE.md` on start — not part of any change.

**A card in the task panel shrank and clipped its own text.** From `lg` the task panel is a flex
column with `overflow-y: auto`. A flex item's automatic minimum height is its content height —
unless the item itself has `overflow` other than visible, when it drops to zero. The statement
card has `overflow: hidden` (for its rounded header), so on a short screen the column shrank the
card instead of scrolling, and the statement's last lines disappeared under the hint block. The
panel's children are `shrink-0` now; anything added to a scrolling flex column with its own
`overflow` needs the same.

**Checks run `random` with real randomness, whatever the comments say.** The `random` stub
(`lib/runner/modules/random.ts`) and TASK_SCHEMA.md used to say that headless runs are seeded
deterministically. The worker does seed from `RunOptions.randomSeed` — but no caller outside
the `/runner` dev page passes one, so `checkTaskReference` and the student's Check fall back to
`Math.random()`. The reference and the student draw different numbers, and so do two runs of
the same reference. A random task checked against an output value passes or fails by luck;
the grade 9 ones check invariants with `expr` instead, and `npm run verify:references
--repeat-each` is how to prove one is not luck.

**The room shows a result before the attempt is stored.** `SessionRoom` posts `POST /api/attempts`
in the background ("Unsent attempts") and shows «Готово!» from the browser's own Check. A spec that closes
a student's browser right after the result can cancel that request on a slow runner, and whatever it
then asserts about stored attempts (similar code, grades, late marks) silently has one student
fewer — `homework.spec.ts`'s facts test failed in CI exactly so, with Тарас's renamed copy never
stored and nobody's code «схожий». Wait for the `/api/attempts` response before closing the page
(`attemptStored` and `checkAndPass` in `tests/e2e/homework.spec.ts`). The room itself has the same trap: the class
race card re-read its board when the room's attempt list grew, which is before the attempt is
stored, so it showed the old points until its next 10 s poll (`classroom-extras.spec.ts` failed in
CI so). It now re-reads when `POST /api/attempts` answers.
A spec that replays a posted body to test a refusal must drop its `id`: the same attempt sent
again is answered 200 as already stored, not 409.

**`worker.onerror` does not hear about a failed `importScripts`.** In the built app the bundler
evaluates the worker's module inside a promise, so an exception at its top level becomes an
unhandled rejection inside the worker and the page hears nothing: Skulpt that did not load used to
mean «Готую Python…» forever. `lib/runner/worker.ts` catches it and posts `crashed` instead. A
worker chunk that never loads is still silent, which is why `EngineLoading` offers to start over
after 20 s.

**Playwright's `keyboard.insertText` is a paste to the paste guard.** CodeMirror sees it as one typed
insertion of the whole string — exactly what a phone keyboard's clipboard strip produces — so in a
session that does not allow pasting (`sessions.allow_paste`, the default) the program never reaches
the editor and the spec fails later, at a Check that tests an empty program. A spec that enters
programs that way in a session creates it with pasting allowed (`builder-allow-paste`, or
`allowPaste: true` through the API); `keyboard.type` is unaffected, but auto-indents on Enter.
