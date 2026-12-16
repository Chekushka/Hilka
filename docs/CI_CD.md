# CI/CD and Remote Development

How this repository is built, checked, deployed, and how a Claude Code session
running in the cloud picks it up. Staged in three phases, because the stack was
not settled until `docs/SPIKE.md` was answered.

Phases A and B are live: CI runs on every PR, the app deploys to Vercel
against a Neon database, and `migrate.yml` applies `drizzle/` to production on
merge, gated by the `production` GitHub environment. Phase C is content-era.

---

## What is already in the repository

| Path | Phase | Purpose |
|---|---|---|
| `.claude/settings.json` | A | `SessionStart` hook + permission allowlist for remote sessions |
| `.nvmrc` | A | Node 22 — CI, Vercel, and local must agree |
| `scripts/guardrails.sh` | A | The non-negotiable rules of CLAUDE.md, as checks |
| `.github/workflows/guardrails.yml` | A | Runs the above on every PR |
| `.github/workflows/spike-pages.yml` | A | Publishes `spike/` to GitHub Pages |
| `spike/index.html` | A | Placeholder harness — replace with the real one |
| `.github/workflows/ci.yml` | B | typecheck, lint, unit tests, safe-subset confirmation (Skulpt vs the runner image's `python3`), migration drift, runner tests |
| `.github/workflows/migrate.yml` | B | `npm run db:migrate` against production on merge to `main`, when `drizzle/` or the schema changed; also runnable by hand (`workflow_dispatch`) |
| `.github/workflows/neon-preview-cleanup.yml` | B | Deletes Neon `preview/*` branches older than a day, hourly, and a PR's own when it closes — the Free plan's 10-branch limit (step 6) |
| `.github/workflows/reference-check.yml` | C | Re-runs every reference solution against its own checks |


---

## Manual steps — Phase A

These need repository or account access and cannot be committed.

### 1. Enable GitHub Pages

Settings → Pages → Build and deployment → Source: **GitHub Actions**.

Then run the `spike` workflow once (Actions → spike → Run workflow) and open the
resulting URL **on the weakest machine in the classroom, on the school network**.
Two of the six spike checks are about that machine, not about Skulpt, and they
cannot be measured on a dev laptop.

### 2. Protect `main`

Settings → Rules → Rulesets → New ruleset → **Import a ruleset**, and upload
`.github/rulesets/main.json`. It encodes:

- A pull request is required; zero approvals, so a solo merge still works.
- `guardrails` must pass.
- No deletion, no force push.
- Repository admins bypass (`actor_id: 5`) — a hotfix the night before a lesson
  stays possible. Remove the `bypass_actors` entry when a second person joins.

It targets `~DEFAULT_BRANCH` rather than the literal name, so it survives a
rename of `main`.

The file is the source of truth for a setting that otherwise lives only in the
web UI and drifts silently. Edit it, re-import, and the ruleset matches git again.

**In Phase B**, add `verify` to `required_status_checks` and re-import. Not
before: a required check that never reports blocks every merge, and the fix is
not obvious from the UI — the PR simply says it is waiting on a check that no
workflow produces.

Remote sessions push to `claude/*` branches. Protection on `main` is what makes
an agent's mistake a reviewable diff.

### 3. Configure the cloud environment for remote sessions

When creating the Claude Code environment:

- Network policy must reach the npm registry, `*.neon.tech`, and `*.vercel.app`.
- Set `DATABASE_URL` to a Neon **dev branch**, never production. A remote session
  holding production credentials is one bad `drizzle-kit push` from data loss.
  Put it in the environment's settings, not in a message to the session — a
  connection string pasted into a conversation is a credential in a transcript,
  and Neon role passwords are project-scoped rather than per-branch, so a
  dev-branch string is not a dev-only secret.
- Nothing else. No Vercel token, no Neon API key: a session that cannot deploy
  cannot deploy by accident.

Checked on 2026-09-15 and **not yet true**: the environment's policy blocked
both `hilka.vercel.app` and `*.neon.tech`, so a session cannot open a preview to
check a deploy or query the database, and has to ask a human what the live site
shows. Widen the policy before relying on either.

---

## Manual steps — Phase B (done, except where noted)

### 4. Workflows

All workflows are live in `.github/workflows/`. `migrate.yml` was staged in
`.github/workflows-pending/` until the `production` environment existed
(step 7), then moved across.

`migrate.yml` does **not** seed content. The database is the source of truth
for tasks and lessons; an automatic `db:seed` on merge would overwrite edits
made in the authoring UI. After merging new content in `content/`, run
`DATABASE_URL=<unpooled> npm run db:seed` by hand.

The other direction — edits made in the authoring UI back into git — is
`npm run content:write`: pass it an export downloaded from `/tasks` or
`/lessons` (`npm run content:write -- hilka-content.json`), or `--db` with a
`DATABASE_URL` to read the database directly. It rewrites only the files whose
content changed, never deletes one (it lists what `content/` has that the
export lacks), and keeps only a reference's `code`. Run it, review `git diff`,
commit — and do this **before** the next `db:seed`, which would otherwise
overwrite the UI edits with the older files. A published task edited in the UI
comes back with its new `version`. A revision still open in the UI (changes to
a published task not yet published) is not in the export, and `db:seed` closes
it: publish or discard those first.

The workflows call these scripts, which `package.json` already defines:
`typecheck`, `lint`, `test`, `test:browser`, `db:generate`, `db:migrate`,
`db:check-migration`, `db:seed`, `verify:references`.

`verify:references` runs against `playwright.references.config.ts`, not the
shared `playwright.config.ts` — the shared one waits for `/practice`, which
reads a task from the database, and this run is specifically the one meant to
work with no `DATABASE_URL` at all (`lib/checker/reference-check.ts` reads
`content/seed-tasks/*.json` directly and drives the real runner through
`/runner`, the same DB-free page `tests/runner/` uses).

`test` covers `lib/checker/`, `lib/seed/`, `lib/errors/` and `lib/db/`'s pure
mapping — node environment, no browser, no database. `test:browser` is the
browser job: it actually executes Python in a Worker, one test per curriculum
construct, plus the test proving `right(90)` and `left(270)` pass the same
`shape_equals` check.

The browser job also runs a `postgres:16` service, applies the migrations and
seeds `content/`: the workspace reads its task from the database, so without
one `/practice` is a 404 and every end-to-end test fails. Nothing there is
Neon-specific — the app speaks plain Postgres.

The migration-drift step regenerates migrations and fails if anything new
appears. A schema edit committed without its migration is otherwise invisible
until a deploy runs against the old tables.

`db:check-migration` covers what the drift check cannot: a migration that
rewrites data. It builds a scratch database at the migration before 0009
(student ids), writes old-shape rows the way that code wrote them, applies
0009 and asserts the backfill and the temporary triggers, then applies 0010
and asserts the cleanup (`scripts/db/check-student-ids-migration.ts`). It needs a server where it may
create and drop a database — the browser job's Postgres, or a local one —
never Neon.

**A migration that changes what running code reads is rolled out in two
steps.** `migrate.yml` and the Vercel deploy start on the same merge and race,
so for a few minutes old code runs against the new schema or the other way
round. Step one adds and backfills and drops nothing, keeping old code working
(0009 kept `classes.roster` in step and filled `attempts.student_id` with
triggers); step two, a release later, removes what only old code needed
(0010). Merge step two only once step one has been in production long enough
that no old code is serving and no open page still holds what step two stops
accepting.

### Working on the database locally

```sh
createdb hilka
export DATABASE_URL=postgres://localhost/hilka
npm run db:migrate    # apply drizzle/
npm run db:seed       # import content/topics.json, content/seed-tasks/ and content/lessons/
npm run db:seed:demo  # one demo teacher/class/open session, for the join and dashboard flows
```

Teacher login also needs `export AUTH_SECRET=<anything>` — it signs the cookie that marks a
request as logged in (`lib/auth/session-cookie.ts`). Any string works locally; there is no
format requirement, only that it stays the same across restarts or existing cookies stop
verifying.

After editing `lib/db/schema.ts`, run `npm run db:generate` and commit what it
writes under `drizzle/` in the same commit as the schema change. Never
`drizzle-kit push` against anything but a throwaway database — it applies
differences without recording a migration, and the drift check will then fail
for everyone else.

### 5. Vercel

**Live at <https://hilka.vercel.app>.** Production branch `main`; every other
branch, `claude/*` included, gets a preview URL. The Vercel GitHub App is
installed on `Chekushka/Hilka` and contributes its own PR status check.

The project settings that matter, and what goes wrong when they are wrong:

| Setting | Value | Why |
|---|---|---|
| Framework preset | Next.js | Auto-detected |
| Root Directory | `./` | No `src/`, no monorepo |
| Build Command | **default** — do not override | The default runs `npm run build`, which is `sync:skulpt && db:migrate:preview && next build` (the middle step migrates a preview's own database and is a no-op anywhere else — step 6). `sync:skulpt` copies Skulpt into `public/runner/`, which is gitignored and therefore only exists if the script runs. Override it with a bare `next build` and the Worker 404s on the engine: the page loads and «Готую Python…» never goes away |
| Install Command | **default** (`npm ci`) | Not `--omit=dev` — the build needs TypeScript and the `@types` packages |
| Node.js Version | **22.x** | Matches `.nvmrc`, which Vercel does not reliably read. This dropdown, or `engines.node`, is what actually decides |
| Function Region | **`fra1`** (Frankfurt) | Must equal the Neon region. Every `/practice` request is a database round trip made server-side, so a region mismatch costs more than the distance from Kyiv to the function. Hobby allows one region; the default is `iad1` |
| Environment Variables | `AUTH_SECRET` set by hand; `DATABASE_URL` from the Neon integration (step 6) | `AUTH_SECRET` has no integration to inject it — generate one (`openssl rand -hex 32`) and add it to Production, Preview and Development in Vercel's project settings. Without it, `lib/auth/session-cookie.ts` throws on the first request that touches a teacher cookie — fails closed with a 500, never a silent open door |
| Deployment Protection | decide deliberately | Standard Protection is **on by default** and puts a Vercel login in front of every preview URL. See below |

**Variables attach to a deployment when it is built.** A deployment created
before the Neon integration existed keeps running without `DATABASE_URL` — so
after linking Neon, redeploy production once. This looks exactly like a broken
database and is not one.

**Deployment Protection versus the classroom.** Preview deploys are the real
deliverable of this setup: "does the workspace read from the back row on a
washed-out 1366×768 projector" is answered by opening a preview URL on the
school's own machine, not by a test. That machine is not logged into Vercel, so
with Standard Protection on it sees a login wall. Either turn Vercel
Authentication off, or share each preview through a sharable link from the
deployment's ⋯ menu. Production on `*.vercel.app` is unaffected either way.

Do **not** deploy from GitHub Actions with `VERCEL_TOKEN`. The Git integration is
less machinery and reports its own status check.

Note: Vercel Hobby forbids commercial use. A school platform you are not paid for
is fine; if money changes hands, this needs Pro before launch.

### 6. Neon

Project in **AWS eu-central-1 (Frankfurt)**, matching the Vercel function region.

**Linking.** Neon Console → Integrations → Vercel → Install from Vercel
Marketplace. Use the **Neon-managed** integration, not the Marketplace-billed
one: the database then stays on Neon's own plan and branching stays in Neon's
console. Enable *"Create a branch for each preview deployment"* — each PR gets
its own database branch, `preview/<git-branch>`. The integration does **not**
remove it when the PR closes (see *Preview branch cleanup* below). The integration writes
`DATABASE_URL` and `DATABASE_URL_UNPOOLED` (plus legacy `PG*`) into Production
and Development, and injects a per-deployment pair for previews. Delete any
hand-made `DATABASE_URL`/`PGHOST`/`PGUSER`/`PGDATABASE`/`PGPASSWORD` first, or
it refuses with "Failed to set environment variables".

**Pooled or unpooled.** `lib/db/client.ts` keeps a `pg` pool, so the runtime
wants the **pooled** string (`-pooler` in the host) — which is what the
integration sets. Anything running DDL wants the **unpooled** one: schema
changes through a transaction pooler misbehave.

**Bootstrapping an empty database** — once per database, from a machine with the
repo checked out:

```sh
DATABASE_URL=<unpooled> npm run db:migrate   # [✓] migrations applied successfully!
DATABASE_URL=<unpooled> npm run db:seed      # topics: 13 / task: g7-turtle-square (published)
```

Then redeploy production, per the variable-attachment note in step 5. Until both
have run, `/practice` is a 500 (no tables) or the «Тут поки що порожньо» page (no
published task) — the two failure modes look different, which is how you tell
which step is missing.

**Branches are copy-on-write copies of their parent at the moment they are
made.** Create the dev branch *after* seeding production and it already has the
schema and the content; create it before, and it is empty forever.

**Role passwords are project-scoped, not per-branch.** A dev-branch connection
string opens production too, given the production host. Rotate under Roles →
Reset password, then update the Vercel variable and redeploy.

**Migrations after the first** are generated locally (`npm run db:generate`),
committed under `drizzle/`, and applied by `migrate.yml` on merge. Never at app
boot — serverless instances start concurrently and would race. CI fails if a
schema change is committed without its migration.

**Preview databases are migrated by their own build.** A preview's Neon branch is
a copy of production made when the preview is created, and `migrate.yml` only
ever touches production — so before this, a PR that added a migration deployed a
preview that crashed on the first query using it (seen with
`teachers.status`: React error #441 on `/admin`, `column "status" does not exist`
in the log). `npm run build` now runs `db:migrate:preview`
(`scripts/db/migrate-preview.ts`, rules in `lib/db/preview-migration.ts`), which
acts only when `VERCEL_ENV` is `preview`: it applies `drizzle/` to that preview's
database through `DATABASE_URL_UNPOOLED` (falling back to `DATABASE_URL`, with a
warning), under a Postgres advisory lock so two builds of one preview take turns.
Same migrator and bookkeeping table as `npm run db:migrate`, so only what
production has not got yet is applied. Production, development, CI and local
builds skip it — production still migrates only through `migrate.yml`. A preview
build with no database URL fails, with the reason, rather than deploying a site
that cannot work. A preview whose branch was created before this existed gets
migrated by its next build: push to the PR or redeploy it.

**Preview branch cleanup.** The Free plan allows **10 branches per project**,
production and the agents' dev branch included. The integration deletes a
preview branch only once its git branch is deleted *and* another preview is
deployed — even with *"Automatically delete obsolete Neon branches"* enabled —
and `claude/*` branches usually outlive their PRs, so the limit fills up and the
next preview gets no database: its build fails in `db:migrate:preview` with "no
DATABASE_URL". `.github/workflows/neon-preview-cleanup.yml` fixes that: when a
PR closes it deletes `preview/<head branch>` at once, and every hour it deletes
every `preview/*` branch created more than 24 hours ago
(`npm run db:cleanup-previews`; which branches in
`lib/db/preview-branch-cleanup.ts`, unit-tested). It never touches a branch
outside `preview/`, the default branch, a protected one or a branch with
children. One-time setup:

1. Neon Console → Organization (or Account) settings → API keys → create a
   key, **project-scoped** to this project if the console offers it, so the
   key cannot reach anything else. Add it to GitHub
   as the repository **secret** `NEON_API_KEY` (Settings → Secrets and
   variables → Actions → Secrets).
2. Neon Console → the project → Settings → General → *Project ID* (e.g.
   `wispy-sun-12345678`). Add it as the repository **variable**
   `NEON_PROJECT_ID` (same page, Variables tab) — it is not a secret.
3. Actions → neon-preview-cleanup → Run workflow, with *dry run* ticked: the
   log lists what would be deleted. Run it again unticked to free the slots
   now instead of within the hour.

Until both are set, every run passes with a warning and deletes nothing. A PR
still open after a day loses its preview database too: its preview deployment
fails its queries until the next push or a redeploy, which makes a fresh branch
from production and migrates it. The key is a repo secret rather than on the
`production` environment
because the job runs unattended every hour.

**`pg` and `sslmode=require`.** Connecting prints a warning: `pg` currently
treats `sslmode=require` as `verify-full`, and in `pg` v9 it will fall back to
libpq semantics, which verify nothing. Harmless today; when that upgrade lands,
the connection strings need `sslmode=verify-full` or the platform silently stops
verifying Neon's certificate.

### 7. Secrets

| Where | Name | Used by |
|---|---|---|
| GitHub environment `production` | `DATABASE_URL` — Neon's **unpooled** string (no `-pooler` in the host) | `migrate.yml` |
| Cloud environment for agents | `DATABASE_URL` (Neon **dev** branch) | remote sessions |
| Repo secrets | `NEON_API_KEY` | `neon-preview-cleanup.yml` — deletes preview branches through the Neon API (step 6). Vercel and Neon themselves are wired through their apps |
| Repo variables | `NEON_PROJECT_ID` | `neon-preview-cleanup.yml` — which Neon project; not a secret |
| Vercel project settings | `AUTH_SECRET` | teacher login (`lib/auth/session-cookie.ts`) — no integration sets this one, see step 5 |
| Vercel project settings | `SUPERUSER_LOGIN`, `SUPERUSER_PASSWORD_HASH` | the superuser at `/admin`, who approves teacher sign-ups (`lib/auth/superuser.ts`). The hash comes from `npm run superuser:hash` (reads the password without echoing it; 12 characters at least) and has no `$` in it, so it pastes as is. Changing it logs the superuser out everywhere. Without both — or without `AUTH_SECRET`, which signs the superuser's cookie — `/admin/login` shows a notice naming the missing variable instead of the form, and the login API answers 503 with the reason in the log; nobody can approve new teachers, but existing ones keep working. Remember a redeploy after adding a variable (step 5) |
| Vercel project settings | `SUPERUSER_EMAIL` (optional) | where a new teacher's access request is announced (`lib/auth/access-email.ts`), through the same `RESEND_API_KEY`/`EMAIL_FROM`. Unset, requests still arrive at `/admin`, just without an email. Teachers are emailed when they gain access regardless of this one |
| Vercel project settings | `RESEND_API_KEY`, `EMAIL_FROM` | magic-link email (`lib/auth/login-email.ts`). `EMAIL_FROM` must be on a domain verified in Resend (e.g. `Hilka <login@your-domain>`); Resend's `onboarding@resend.dev` only delivers to the Resend account owner's own address. Without both, nothing is sent on Vercel and the route logs an error |
| `.github/workflows/ci.yml` | `AUTH_SECRET` (throwaway, hard-coded) | the `browser` job only; not a real secret, just needs to be *some* value |
| `.github/workflows/ci.yml` | `SUPERUSER_LOGIN`, `SUPERUSER_PASSWORD_HASH` (throwaway, hard-coded) | the `browser` job only, for `tests/e2e/teacher-access.spec.ts`; the hash of `ci-superuser-password`. Locally, export the same two to run that spec |

Create the `production` environment under Settings → Environments and add a
required reviewer. Then a migration against the real database is a button you
press, not something a merge does behind your back.

---

## Phase C — content era

`reference-check.yml` is active: `content/seed-tasks/` holds one published
task and `verify:references` exists. It runs nightly and on any change to
`lib/runner/`, `lib/checker/`, `content/seed-tasks/`, `lib/lessons/` or
`content/lessons/` — the last two because every «Як думаєш?» card in a lesson's
theory is run too (`tests/references/lessons.spec.ts`).

Add to `scripts/guardrails.sh` as the schema grows; it already rejects
`stdout_equals` on any seed task that has `cases` (TASK_SCHEMA.md).

---

## The guardrails, and why each exists

`scripts/guardrails.sh` mechanizes CLAUDE.md. Each check is a search that must
find nothing; checks whose directories do not exist yet pass silently.

| Check | Rule it protects |
|---|---|
| Skulpt imported or used outside `lib/runner` | The adapter boundary — the only thing that makes swapping in Pyodide possible. Matches code, not comments: `lib/errors/` has to discuss Skulpt's wording |
| `eval` / `new Function` in checker or runner | Checks are data; the evaluator must run unchanged server-side |
| Explicit `any` in checker or runner | Same two modules, same reason |
| `lib/db` imported by a component, the runner, or the checker | Only route handlers and server components touch the database |
| Cyrillic literal in a component | User-facing text belongs in `messages/uk.json` |
| Hard-coded hex in a component | Colours come from the CSS custom properties |

Run it locally with `bash scripts/guardrails.sh`.

These are the rules that get broken silently at 2am by a session that is
otherwise doing good work. A failing check is cheaper than finding out three
commits later.
