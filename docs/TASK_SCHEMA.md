# Task Schema — Data Contract

The single source of truth for task payloads, checks, run cases, and parameterization. The
authoring UI, the checker evaluator, and the task components all conform to this file. Any new
check kind is added here in the same commit as its evaluator.

## Task

```ts
interface Task {
  id: string;                  // uuid, assigned by the database
  slug: string;                // stable content key, e.g. 'g7-turtle-square'
  topicId: string;
  type: TaskType;
  title: string;
  payload: Payload;            // type-specific, below
  checks: Check[];             // all must pass
  cases?: RunCase[];           // input-driven tasks; one run per case
  reference?: Reference;       // required for every task that executes Python
  hints: string[];             // ordered, progressively more explicit
  params?: ParamSpec;          // parameterized variants
  difficulty: 1 | 2 | 3 | 4 | 5;
  gradeTags: number[];         // e.g. [7, 8]
  tags?: TaskTag[];            // kind of work, for choosing tasks; see "Tags"
  version: number;
  status: 'draft' | 'published' | 'archived';
}

type TaskType = 'quiz' | 'predict' | 'parsons' | 'fill' | 'code' | 'fix';
```

A task passes when **every** check passes, for **every** case. With no `cases`, the code is run
once with no stdin.

### As content in git

`content/seed-tasks/*.json` is the export format and the handoff format, and `npm run db:seed`
imports it. A content file carries `slug` and `topicSlug` instead of `id` and `topicId` — uuids
belong to one database and mean nothing in another — and the importer resolves the topic and
rejects a file whose checks fail `validateTaskChecks`. Topics themselves are in
`content/topics.json`.

### Tags

```ts
type TaskTag = 'retype' | 'easy-start' | 'challenge';   // lib/task/tags.ts
```

What kind of work a task is, for the teacher choosing tasks for a particular student — beside
`difficulty`, which weighs a task in a grade and says nothing about the kind of work. A closed
vocabulary: the seed and the JSON import reject an unknown tag, and a reader drops one.

| Tag | Shown as | Meaning |
|---|---|---|
| `retype` | «Набери код» | The prompt carries a fenced program; the student types it out and runs it. For a student who is lost in the topic or not engaging: busy with something finishable, real Python under their fingers. The workspace shows a note and makes the sample unselectable — a nudge, not a lock |
| `easy-start` | «Легкий старт» | One idea, one step, a sure first success |
| `challenge` | «Виклик» | Beyond the lesson's core, for a student who finished early |

A retype task is an ordinary `code` task: `stdout_equals` (no input), cases with
`last_line_equals` (input), or `shape_equals` (turtle) against the reference, which is the very
program in the prompt. Retype tasks also carry `easy-start`.

Tags are metadata, not content: no answer depends on them, so they change on a draft and on a
published task alike (`PUT /api/tasks/[id]/tags`), without a new version. Students never see a
tag as such. Session routes are filled from them (docs/AI_CONTEXT.md, "Routes").

## Payloads

```ts
type Payload =
  | { type: 'quiz';    prompt: string; options: string[]; multiple: boolean }

  | { type: 'predict'; prompt: string; code: string;
      answerMode: 'text' | 'choice';
      options?: string[];        // text options
      imageOptions?: number;     // N reference variants rendered as pictures (turtle)
    }

  | { type: 'parsons'; prompt: string;
      lines: { text: string; indent: number }[];
      distractors?: string[];
      indentMode: 'given' | 'chosen';   // 'chosen' = student sets indentation too
    }

  | { type: 'fill';    prompt: string; template: string   // gaps as {{1}}, {{2}}
      grid?: GridWorld                                 // present = the gaps drive the grid robot
      bank?: string[] }                                // present = drag mode: cards, not typing

  | { type: 'code';    prompt: string; starter: string;
      surface: 'console' | 'turtle' | 'grid';
      delivery?: 'inline' | 'file'; file?: FileSpec    // delivery default 'inline'
      grid?: GridWorldSpec }                           // required iff surface is 'grid'; may hold {name} placeholders

  | { type: 'fix';     prompt: string; broken: string;
      surface: 'console' | 'turtle' | 'grid';
      delivery?: 'inline' | 'file'; file?: FileSpec    // delivery default 'inline'
      grid?: GridWorld }                               // required iff surface is 'grid'
```

`code` and `fix` execute Python. `fill` executes Python after substitution. `quiz`, `predict`
(text/choice mode), and `parsons` do not execute anything and stay instant on weak hardware. In a
session the server judges these three, and their checks are never sent to the student
(`lib/task/judge.ts`; AI_CONTEXT.md, "Cheating and Trust"): an authored `message` is shown only
after a failed Check. A new type that needs no Python belongs there too.

`delivery: 'file'` is only meaningful on `code` and `fix` — see "File Delivery" below. It is
invalid on `quiz`, `predict`, `parsons`, and `fill`; the authoring API rejects it there. `fill`
in particular already executes Python after substitution, but the substitution *is* the
editing surface, so there is no separate file to hand out.

Notes:
- **`prompt` is plain text, with one piece of markup.** Lines break as written. A block between
  two lines of ```` ``` ```` is a *sample* — output to reproduce, a picture made of characters —
  and is shown in the code face with every space kept (`lib/task/prompt.ts`,
  `components/task/PromptText.tsx`). Deliberately not Markdown: "a * b" in a prompt must stay
  "a * b". An unclosed fence stays literal text. The file-delivery starter file drops the fence
  lines from its comment. `grade7-code-ascii-house` is the reason: collapsed spaces in a
  proportional face turned its house into a different drawing from the one it checks for.
- `parsons.indentMode: 'chosen'` is the harder variant and the only one that teaches Python
  indentation. Default to `'given'` for a topic's first Parsons task and `'chosen'` later. Every
  line starts flat in `components/task-types/ParsonsTaskView.tsx`; the student sets each one's
  indent with Indent/Outdent buttons on the answer row, graded by `order_equals`'s
  `checkIndent`/`indents` against `payload.lines[i].indent` — the same value that already IS the
  correct answer either way (`lib/task/parsons.ts`'s `parsonsCanonicalSubmission`).
- Two `parsons` lines that look the same are the same line: whichever copy the student takes first
  gets the first place (`fromBankOrder`), so equal lines are never "swapped".
- `predict.imageOptions` renders N turtle reference programs as pictures and asks which one the
  shown code produces. The author writes N short programs; the platform renders them. No
  hand-drawn assets anywhere.
- `predict.answerMode: 'choice'` picks one of `options` — the candidate predicted outputs —
  graded with a single `choice_equals` check, same mechanism as `quiz`'s single-answer mode.
  `payload.code` IS the reference solution either way; in choice mode the publish gate both
  confirms `choice_equals` is structurally sound (exactly one index, in range —
  `lib/task/predict.ts`'s `validatePredictChoiceChecks`) and runs the code once to confirm the
  chosen option's own text actually equals its real stdout
  (`lib/checker/reference-check.ts`'s `evaluatePredictionChoiceAgainstOwnRun`) — the same rule 5
  guarantee text mode gets from `evaluatePredictionAgainstOwnRun`, applied to a chosen option
  instead of a typed string. `components/task-types/PredictTaskView.tsx` renders radio options
  instead of a text input when `answerMode === 'choice'`.
- `fill.bank` is **drag mode**: the student drags cards onto the gaps (or taps them in) instead
  of typing. Each card goes into the code at most once; a gap that appears twice in the template
  takes the same card in both places; cards beyond what the gaps need are distractors. Between
  one card per gap and `MAX_BANK_CARDS` (12), each a non-empty single line with no spaces at its
  edges (`lib/task/fill.ts`'s `isFillBankValid`, in the payload guard). Shown in an order
  shuffled by the task id (`bankDisplayOrder`), the same for everyone. **The reference must be
  the template filled from the bank** (`fillFromBank`, ignoring trailing spaces): otherwise the
  task could pass its own publish gate and still be impossible to solve by dragging. The
  publish route refuses it with `bank_cannot_build_reference`; content is held to it by
  `lib/task/fill-bank-content.test.ts`. No new check kind: what runs and is checked is the
  substituted code, exactly as if it had been typed. Choose distractors that *fail* a check
  (`or` where the expected output is `False`, `"20"` where `60` is expected) — a distractor
  that happens to pass is a second right answer.
- **Not built**: `predict.imageOptions`. Its data shape — where the N reference programs
  themselves would be stored on the payload — is not decided yet, so there is nothing to author
  or render for it.

## File Delivery

Not a seventh task type. `delivery: 'file'` on `code` or `fix` changes how the student receives
and returns the code; the same `Check[]` and `RunCase[]` grade it, through the same runner.
`lib/checker/` does not know delivery mode exists. Full rationale is in AI_CONTEXT.md's "File
Delivery" section; this is the data contract.

```ts
interface FileSpec {
  filename: string;        // expected name, e.g. "bmi.py"
  headerComment: boolean;  // inject taskId/version/seed header
  maxBytes: number;        // default 65536
}
```

### Starter file generation

For a file-delivery task, the download the student receives is generated, never hand-authored:

1. A header comment, present when `file.headerComment` is true, carrying `taskId`, `version`,
   and `seed` — the same triple that already identifies an attempt. It is a plain `#`-comment
   block, not metadata IDLE would choke on.
2. The task text (`payload.prompt`), as comments, so the file is self-contained once it leaves
   the browser tab.
3. `payload.starter` (for `code`) or `payload.broken` (for `fix`), unchanged.

The header's machine lines are `# hilka-task: <taskId>`, `# hilka-version: <n>` and, only when
the server resolved a seed, `# hilka-seed: <n>`, preceded by one Ukrainian line asking the student
not to edit them (`lib/task/file.ts`). They are read only from the file's leading comment block.
The browser never learns a parameterized task's seed (the session route resolves it server-side
and strips `params`), so a file downloaded from the task view carries no seed line today.

The header is what makes the upload path able to identify which task a returned file belongs to
without the student typing anything. See "Upload validation" step 8 for what happens when it is
missing or edited.

### Upload validation

Applied in order, top to bottom, first failing step wins. Every rejection is phrased as an
instruction for what to do next, never as a verdict on the student's code — the student did
nothing wrong by working in IDLE, which is the point of the mode.

| # | Check | Outcome |
|---|---|---|
| 1 | Extension is not `.py` | Reject, with a named message asking for the `.py` file saved from IDLE |
| 2 | Content is binary / not text (`.docx`, `.zip`, `.pdf` renamed to `.py`, etc.) | Reject, with a named message asking to save as plain text from IDLE, not another program |
| 3 | Encoding is not UTF-8 | Try `cp1251` (the common Windows-Ukrainian fallback); if that decodes cleanly, accept with a warning shown to the student |
| 4 | UTF-8 BOM present | Strip silently |
| 5 | CRLF line endings | Normalize to `\n` silently |
| 6 | File exceeds `file.maxBytes` (default 65536) | Reject, with a named message |
| 7 | Filename differs from `file.filename` | Accept, with a warning — content is what is graded, the name is a convenience for the student's own folder |
| 8 | Header comment missing or altered (its `taskId`/`version`/`seed` unparseable) | Fall back to manual task selection — the student is shown a picker rather than told the file is broken, because a missing header is at least as likely to be a copy-paste as tampering |
| 9 | Parsed AST contains a construct outside the safe subset (below) | Reject as `FILE_UNSUPPORTED` (below) |

Steps 4–5 run before step 6's byte count, since a BOM and CRLF padding are not part of what the
student wrote. Step 9 runs last because it is the only check that requires a successful parse,
which steps 1–3 exist to guarantee.

Steps 1–8 are `lib/task/file.ts`'s `validateUpload`. Two implementation choices: step 2 is "starts
with a zip/PDF/OLE/PNG/JPEG signature, or contains a NUL byte"; step 5 also normalizes a bare
`\r`. Step 8's picker only applies where the task is not already known — uploading from inside a
task's own screen already names the task, so there a missing or altered header is a quiet note
and a header naming a *different* task is a warning; the file is graded against the open task
either way. Step 9 is `lib/task/file-lint.ts` (below).

### Safe subset (v1)

Automatic rewriting of student code is rejected outright: checking code the student did not
write destroys trust in the grade. Instead, v1 restricts what a file-delivery task may require —
an allow-list confirmed empirically, not assumed from documentation. A construct outside it fails
upload validation step 9, never silently produces a wrong result.

**The evidence is a corpus, not a list.** `scripts/safe-subset/corpus.ts` holds programs that
each exercise a group of constructs; `npm run confirm:safe-subset` runs every one on Skulpt (with
Hilka's own stubs, via `lib/runner/node.ts`) and on real CPython, and compares stdout. The
allow-list itself is `SAFE_SUBSET` in `lib/task/file-lint.ts`, and the script **fails** if any
entry on it lacks a corpus program that both matched and — read through the linter's own
`collectUsage` — actually exercises it. CI runs it on every change (`ci.yml`), so a Skulpt
upgrade that breaks a construct turns red instead of letting it through. Results and the CPython
version they were taken against are in SPIKE.md check 1, "File-delivery safe subset".

What it covers, as of that run:

| Kind | Allowed |
|---|---|
| Syntax | Assignment and augmented assignment; `if`/`elif`/`else`, `while`, `for` (with `else`), `break`, `continue`, `pass`; `def` with defaults and keyword arguments, `return`, `global`, `lambda`; list/tuple/dict/set literals, subscripts, slices, `del`, starred unpacking; list/dict/set comprehensions and generator expressions; `try`/`except`/`else`/`finally`, `raise`, `assert`; `import`, `import … as`, `from … import` (including `*`); every arithmetic, comparison, boolean and bitwise operator except `@`; f-strings with `!r`/`!s` |
| Modules | `math`, `random`, `time`, `turtle` — nothing else, and a relative import is out (v1 is single-file) |
| Module attributes | `math`: `sqrt pi e floor ceil pow fabs trunc hypot factorial gcd radians degrees sin cos tan log log10`; `random`: `randint random choice shuffle uniform randrange sample seed`; `time`: `sleep time`; `turtle`: `TURTLE_SUBSET` below |
| Builtins | `print input int float str bool len range abs round max min sum sorted reversed enumerate zip list dict tuple set type isinstance any all chr ord divmod pow map filter`, and the exceptions `Exception ValueError TypeError ZeroDivisionError IndexError KeyError NameError AssertionError` |
| Methods | `str`: `upper lower capitalize strip lstrip rstrip split join replace find index count startswith endswith isdigit isspace isalpha isalnum isupper islower istitle title swapcase center ljust rjust zfill format` (the letter/case ones patched in the runner, SPIKE.md); `list`: `append extend insert remove pop clear sort reverse copy`; `dict`: `keys values items get update setdefault` |
| Format specs | `.Nf`, `d`, a width with optional `<`/`>`/`^` or a leading `0` (and `W.Nf`), `,` and `,.Nf`, `%`/`.N%`, `e`/`.Ne` |

`turtle` is confirmed separately — CPython's `turtle` needs a display, so it cannot run in the
corpus. `TURTLE_SUBSET` is SPIKE.md check 7's 14 functions and their aliases, `setx`/`sety` (same
signature in CPython's `turtle.py`), and calls that only affect the window rather than the graded
drawing, which the stub accepts and ignores: `hideturtle`/`showturtle`, `shape`, `done`,
`mainloop`, `exitonclick`, `Turtle`, `Screen`, and `setup`/`bgcolor`/`title`/`tracer`/`update`.
`begin_fill`/`end_fill` are in on the same grounds — IDLE fills the shape, Hilka draws its
outline, and the outline is what the checks compare. Call forms the stub does not implement are
rejected even for allowed names: `goto`/`setpos` with other than two positional arguments,
`pencolor`/`color` with other than one, `pensize`/`width` with none (CPython returns the width),
`circle` with `steps`, `dot` with a colour.

**What the linter never flags.** A name CPython does not know either — `math.sqr`, `prnt`,
`"a".uper()`, `import mth` aside — is a typo, the student's own error, and is left to fail at
runtime with a humanized message; `lib/task/cpython-names.json` (generated by
`scripts/safe-subset/cpython_names.py` from the real interpreter) is how the linter tells the two
apart. Reporting a platform limitation for a mistake would be as wrong as the reverse. A file
that fails to parse for an ordinary reason is the student's SyntaxError and runs as such.

**Outside the safe subset**, each from a confirmed divergence or deliberately out of scope:

| Construct | Why it is excluded | Replacement to suggest |
|---|---|---|
| `f"{x=}"` | SyntaxError in Skulpt | `f"x={x}"` |
| `:=` | SyntaxError in Skulpt | Assign on its own line first |
| `match` | SyntaxError in Skulpt | `if`/`elif`/`else` |
| Format specs outside the table above, or a spec computed at runtime (`f"{x:{w}}"`) | Not run | `round(x, 2)`, or one of the confirmed specs |
| `with`, `open()` | No filesystem in Skulpt | Read data with `input()` |
| `class` | Out of scope, not a divergence — the corpus's one class ran identically. Excluded because nothing in the curriculum needs one and a class would break the linter's assumption that any `.method()` on a value is a built-in type's | Functions and dicts |
| Any other module, builtin, method or module attribute CPython has | Not run | — |

Skulpt cannot parse `:=`, `match` or `f"{x=}"` at all, so there is no tree to read; the linter
recognizes those three from the source text, and only after the parse has already failed — a
false match can only turn an already-broken file's SyntaxError into this message.

This table grows only from a confirmed divergence — never from a guess about what Skulpt might not
support — and the allow-list only from a corpus entry that matched.

**A file-delivery task must itself pass.** `tests/references/verify.spec.ts` lints every
file-delivery seed task's reference and starting code through the real runner's parse.

**Known limits.** String formatting through `.format()` or `%` is not linted (it matched in the
corpus for plain `{}`/`%d %s %.2f`, but its spec strings are not checked). Two divergences cannot
be linted at all because they depend on values, not syntax, and are accepted: float repr (Skulpt
prints `0.1 + 0.2` as `0.3`, CPython as `0.30000000000000004`) and `.Nf` on an exact binary tie
(`f"{2.5:.0f}"` is `3` in Skulpt, `2` in CPython). Neither affects grading — the reference runs on
the same engine as the student's file — only what the student sees differs between IDLE and
Hilka.

### `FILE_UNSUPPORTED`

Distinct from every error class in `lib/errors/`. A `PyError` means the student's program is
wrong or crashed; `FILE_UNSUPPORTED` means the program is valid Python that Hilka's engine
cannot run. The message must say exactly that — a platform limitation, not a mistake — name the
unsupported construct, offer the replacement from the table above when one exists, and tell the
student to report it to the teacher. It is never phrased as a wrong answer, and it is raised
before the program runs at all: the AST is parsed on upload, ahead of any execution.

Implemented as `lintFile` (`lib/task/file-lint.ts`), a pure function over the engine-neutral
tree `PythonRunner.parse` returns (`PyAstNode`, shaped like CPython's own `ast`, so a v2
server-side CPython dump feeds it unchanged). Each finding carries its kind, the construct as
the student wrote it, its line, and a replacement key; `components/task/FileDelivery.tsx`
renders them from `messages/uk.json` (`file.unsupported`, `file.replacement`). A rejected file is
not an attempt. If the parse itself cannot complete (the engine restarted), the upload is
refused with a retry message — a file the linter never saw is not let through.

### Worked example — grade 8 `fix`, file delivery

```json
{
  "type": "fix",
  "payload": { "type": "fix", "surface": "console",
               "prompt": "Програма мала обчислити ІМТ, але видає помилку. Виправ її в IDLE.",
               "broken": "w = input()\nh = input()\nprint(w / h ** 2)",
               "delivery": "file",
               "file": { "filename": "bmi_fix.py", "headerComment": true, "maxBytes": 65536 } },
  "cases": [
    { "label": "звичайний випадок", "stdin": ["70", "1.75"],
      "checks": [{ "kind": "number_close", "value": 22.86, "tol": 0.05, "which": "last" }] }
  ],
  "checks": [],
  "reference": { "code": "w = float(input())\nh = float(input())\nprint(w / h ** 2)" }
}
```

The student downloads `bmi_fix.py` (header comment plus the prompt plus `broken`), fixes the
missing `float()` conversions in IDLE, saves, and uploads the result. The upload runs through
validation above, then the same `RunCase`/`Check` evaluation as an inline `fix` task — the
`broken` string above must still fail at publish, exactly as for inline delivery.

## Grid

`surface: 'grid'` puts the task on an 8×8 field with a robot (`code` and `fix` only). The world
is task data, in the payload:

```ts
interface GridWorld {
  start: { x: number; y: number; dir: 'N' | 'E' | 'S' | 'W' };  // N is up, toward row 0
  goal:  { x: number; y: number };                              // the battery
  rocks: { x: number; y: number }[];
}
```

Columns `x` and rows `y` run 0–7 from the top-left corner. `lib/task/grid.ts`'s
`isValidGridWorld` is the shape check the authoring routes apply: every cell on the field, a
direction to face, the goal not on the start, no rock on either. A grid task is always inline —
IDLE has no `robot` module, so `delivery: 'file'` is rejected on it.

The student program drives the robot through a module of our own (`lib/runner/modules/robot.ts`),
not a CPython one:

```python
import robot                 # or: from robot import *
robot.forward()              # one cell; robot.forward(3) for three
robot.left(); robot.right()  # quarter turns on the spot
robot.at_goal()              # True on the battery — for while/if
robot.can_move()             # False when a rock or the edge is straight ahead
```

A move into a rock or off the field **does not raise**: the robot stays put, the step is recorded
as a bump, and the program carries on. The run reports `RunResult.grid` — every step from the
start state on, the bump count, and whether the last step stands on the goal — or `null` when the
program never imported `robot`. More than 2000 steps stops the run as a timeout (a `while` that
never reaches the goal). The world travels with every run of the task: Check, Run, the reference
warm-up, the authoring editors' reference and broken runs, and `npm run verify:references`.

**On `fill`.** `fill` has no `surface` field, so a world on its payload is the switch:
`payload.grid` present puts the gaps on the grid, and every run carries it, exactly as for `code`
and `fix`. The template imports `robot` itself, since the gaps are the only thing the student
writes. The authoring forms offer it as «Робот на полі 8×8» under the template.

**Parameterized worlds.** On a `code` task with `params`, any coordinate or the start direction
may be a `{name}` placeholder instead of a value — `"goal": { "x": "{gx}", "y": "{gy}" }` — so
each student's battery (or robot, or rock) sits where their seed puts it, and a neighbour's path
does not fit. The stored shape is `GridWorldSpec` (`lib/seed/grid.ts`); `resolveGridWorld`
substitutes with the same values as the prompt and `reference.code`, and `resolveTaskParams`
refuses a variant whose world is invalid rather than hand it to a student. The reference usually
needs the same parameters (`robot.forward(6 - {gy})`). Two proofs run in CI: every combination's
world is valid (`lib/task/grid-params.test.ts`, no Python), and the reference solves every one
(`npm run verify:references`). A draft editor opening such a task shows a note instead of the
field editor and keeps the placeholders on save. `fix` and `fill` take no `params`, so their
worlds must be concrete; the authoring routes reject placeholders there.

`grid_goal` passes when the robot ends on the goal **with no bumps** — a path that only got there
after walking into a rock worked by luck. It has no fields; the goal is the world's.

## Run cases

```ts
interface RunCase {
  stdin: string[];             // consumed in order by input()
  checks: Check[];             // in addition to the task-level checks
  label?: string;              // shown to the student after submission
  hidden?: boolean;            // not shown before submission (graded mode)
}
```

For grade 8 projects, two to four cases is the right number: a typical one, a boundary one, and
one that catches the obvious wrong branch. Label them in Ukrainian — the case list doubles as
the «таблиця тестування» the grade 9 programme asks for.

## Checks

```ts
type Check = { message?: string } & (
  // --- no execution -------------------------------------------------------
  | { kind: 'choice_equals';   indices: number[] }
  | { kind: 'order_equals';    lines: number[]; checkIndent?: boolean; indents?: number[] }
  | { kind: 'text_equals';     value: string; normalize?: 'trim' | 'loose' }

  // --- console output -----------------------------------------------------
  | { kind: 'stdout_equals';   value: string; trim?: boolean }   // no-input tasks only
  | { kind: 'stdout_contains'; value: string; ignoreCase?: boolean }
  | { kind: 'last_line_equals';value: string; normalize?: 'trim' | 'loose' }
  | { kind: 'number_close';    value: number; tol: number; which?: 'last' | 'first' | number }
  | { kind: 'numbers_equal';   values: number[]; tol: number }
  | { kind: 'matches_reference'; compare: 'numbers' | 'last_line'; tol?: number;
                               normalize?: 'trim' | 'loose' }   // vs the reference's own output

  // --- program state ------------------------------------------------------
  | { kind: 'var_equals';      name: string; value: unknown }
  | { kind: 'expr';            python: string }        // must evaluate truthy after the run

  // --- turtle -------------------------------------------------------------
  | { kind: 'shape_equals';    tolerance?: number;
                               normalize?: ('translate' | 'rotate' | 'scale')[] }
  | { kind: 'shape_contains';  segments: Segment[]; tolerance?: number }
  | { kind: 'shape_props';     closed?: boolean; segmentCount?: number | [number, number];
                               totalLength?: [number, number];
                               bbox?: [number, number, number, number];
                               colors?: string[] }

  // --- source constraints -------------------------------------------------
  | { kind: 'uses';            any?: string[]; all?: string[] }   // AST node / call names
  | { kind: 'forbids';         names: string[] }

  // --- grid (see "Grid") --------------------------------------------------
  | { kind: 'grid_goal' }
);
```

### Implementation status

`lib/checker/` evaluates these today: `choice_equals`, `order_equals`,
`text_equals`, `stdout_equals`, `stdout_contains`, `last_line_equals`,
`number_close`, `numbers_equal`, `matches_reference`, `shape_equals`, `shape_contains`,
`shape_props`, `uses`, `forbids`, `var_equals`, `expr`, `grid_goal`.

`matches_reference` is the console counterpart of `shape_equals`: the expected output is never
typed, it is what the reference solution prints **for the same case's input**, run alongside the
student's program (`lib/task/check-code.ts` runs the reference per case when a check of this kind
is present; `Evidence.reference.stdout` carries it). `compare: 'numbers'` compares every number
in the output with the reference's, in order, within `tol` (default 1e-6) — like `numbers_equal`,
so a prompt that prints a number counts too; `'last_line'` compares the last lines, normalized
as asked. Never an exact `stdout` comparison, so it is allowed on tasks with input (rule 6). It
is what makes a parameterized console task checkable at all: a typed value is right for one
variant, the reference's output is right for every one ("Parameterization"). With no reference
output to compare with, it fails rather than passes.

`order_equals` compares `submission.orderedLines[i].index` against `check.lines[i]` always, and
additionally `.indent` against `check.indents[i]` when `checkIndent` is true — `indents` is the
field TASK_SCHEMA previously lacked, now what `parsons.indentMode: 'chosen'` is graded with. A
`checkIndent: true` with no `indents` (or a mismatched length) never passes — an authoring
mistake, not a lenient default.

`uses`/`forbids` run against `Submission.code` through `lib/checker/ast.ts`, a
small Python tokenizer (not a full parser) that skips string and comment
contents and tracks dotted attribute chains, so `while` cannot be satisfied by
a variable named `whileCount` or by the word appearing inside a string, and
`turtle.forward` can be matched as a call name in addition to its parts.

`var_equals` and `expr` need the runner to expose program state, which
`lib/runner/` now does: `RunResult.vars` holds the module's global variables
after a run that finished without an error (restricted to plain data — no
functions, classes, or imported modules), and `RunResult.exprResults` holds
one boolean per string the caller passed as `RunOptions.exprs`, evaluated in
the same global scope right after the program's own code, each wrapped in its
own `try/except` so one bad expr cannot take down the ones after it or the
run itself. The checker only reads these two maps; it still never executes
anything itself. See "Python Runner" in AI_CONTEXT.md and the `name_$rw$`
gotcha before reading `RunResult.vars` from anywhere new.

Every kind has an evaluator now. `evaluateCheck` still keeps an `unsupported` path — a kind
listed there is never reported as a pass — for the next kind documented before it is built.

### Rules that are not optional

**`stdout_equals` ignores what the student cannot see.** With `trim` (the default, `true`),
spaces at the end of every line are dropped and the whole output is trimmed before comparing
(`lib/checker/text.ts`'s `normalizeOutput`). Trailing spaces are invisible on screen, so an ASCII
picture padded with spaces after its slashes — seen in class on the grade 7 house — passes when
it looks right. Leading spaces stay significant from the second line on: they are the picture.
`trim: false` compares byte for byte.

**`stdout_equals` is banned on any task with `cases`.** Prompt wording varies legitimately
between correct solutions; exact matching fails students who are right. Use `number_close`,
`numbers_equal`, `last_line_equals` or `matches_reference` instead. Enforce this in the authoring UI, not by
convention.

**`shape_equals` compares normalized segment sets, never command logs.** Normalization: round
coordinates to 1 px (`tolerance` default 1), order each segment's endpoints canonically, drop
zero-length segments, deduplicate, compare as sets. `right(90)` and `left(270)` must both pass.

**`normalize: ['rotate']`** allows a square drawn starting from a different heading.
**`['translate']`** allows a different starting position. Use them unless the task text
actually pins the position down.

**`uses` and `forbids` operate on a parsed AST, not on string search.** `forbids: ['while']`
must not fire on a variable named `whileCount`, and `uses: { all: ['for'] }` must not be
satisfied by the word `for` inside a string literal. Use them sparingly — a task that demands a
specific construct is teaching syntax, not problem solving, and only a few topics need that.

**`expr` is the escape hatch.** Every `expr` is Python that must run, which makes the task
slower and the checker harder to reason about. Prefer a fixed kind.

### Messages

`message` is shown verbatim when that check fails, before any generic fallback. Write it as
guidance, not as a verdict: «Периметр правильний, але фігура не замкнена» beats «Неправильно».
A check with no `message` falls back to a calm generic line for its kind.

### Criteria

Before a graded task, the student reads what it is judged on (`lib/task/criteria.ts`): one line per
requirement, generated from `checks` and `cases`, never typed by the author. The rules:

- **Never the answer.** A check holding the expected value (`choice_equals`, `text_equals`,
  `stdout_equals`, the value of `var_equals`, `number_close`'s number) is described by the kind of
  requirement only. `uses`/`forbids` names and `var_equals`'s variable name are requirements, so
  they are shown.
- **Cases:** the count, the labels of visible cases, and only the count of hidden ones.
- **Exhaustive.** `describeCheck` switches over every `Check['kind']`, so a new kind does not
  compile until it says what it asks; its line goes into `messages/uk.json` under
  `criteria.items` in the same commit.

## Reference solutions

```ts
interface Reference {
  code: string;                // the author's correct solution
  computedAt: string;
  artifacts: {
    perCase: { stdout: string; numbers: number[]; vars: Record<string, unknown> }[];
    drawing?: Segment[];
    error: null;
  };
}
```

Artifacts are derived by executing `reference.code`, never hand-written.

**Publish is rejected if the reference solution does not pass the task's own checks.** This one
rule removes most authoring mistakes before a class sees them. It also catches tasks broken by
a runner upgrade: re-running all references is a single job.

For `fix` tasks, `payload.broken` and `reference.code` are both required, and publish
additionally verifies that `broken` **fails** — a "broken" program that passes is a bug in the
task.

**`parsons` has no `reference` at all.** Nothing executes, so there is nothing to run and derive
artifacts from — `payload.lines` is already stored in the correct order, and that order *is* the
reference. `lib/task/parsons.ts`'s `parsonsCanonicalSubmission` builds the submission that order
implies, and the publish route (`app/api/tasks/[id]/publish/route.ts`) evaluates it against the
task's own checks entirely server-side, with no client run to post first. The same rule as
above still holds: publish is rejected if that canonical submission does not pass.

**`quiz` has no `reference` either, and no canonical submission to build one from.** The correct
answer isn't implied by anything in `payload` — it lives entirely in `checks`
(`choice_equals.indices`). So there is nothing to *run* against the checks; instead
`lib/task/quiz.ts`'s `validateQuizChecks` confirms the checks are internally consistent with the
payload — every index actually names an option, and a single-answer quiz (`multiple: false`)
names exactly one. That is what the publish gate checks, entirely server-side.

## Parameterization

```ts
interface ParamSpec {
  [name: string]: { int: [number, number] }
                | { choice: string[] }
                | { float: [number, number]; step: number };
}
```

Placeholders are written `{a}` in `payload` text, in `cases[].stdin`, and in `reference.code`
— on `code` (`prompt`, `starter`, a grid world), `fix` (`prompt`, `broken`) and `fill` (`prompt`,
`template`; a gap `{{1}}` is never a placeholder). Never in checks, hints or check messages: those
are shown as written, so a message must not mention `{a}`.
Values are derived from `seed = hash(sessionId + seedKey + taskId)` (the student's roster id, or
their name for a student on a roster before ids — `lib/classes/roster.ts`, `seedKeyOf`) via a seeded PRNG in
`lib/seed/`, so the same student always sees the same variant and a teacher's report reproduces
it exactly.

There is no server-side Python (AI_CONTEXT.md, "Python Runner"), so "expected artifacts" are
never precomputed or cached — `GET /api/sessions/[code]/tasks/[taskId]` substitutes the
placeholders server-side (`lib/task/params.ts`'s `resolveTaskParams`) and hands the browser an
otherwise-ordinary task; `lib/task/use-task-runner.ts`'s existing warm-up run (which already
re-executes `reference.code` fresh on every page load, parameterized or not) does the rest with
no changes of its own.

This means only checks whose expected value comes from *running* the reference work —
`shape_equals`/`shape_contains` (turtle), `matches_reference` (console: the reference runs on the
same case's input and its output is the expected one), and anything with no fixed value at all
(`shape_props`, `uses`, `forbids`, `grid_goal`). A check with a hand-typed expected value —
`number_close`/`text_equals`/`stdout_equals`/`last_line_equals`/`var_equals`/`expr` — stays fixed
across every variant, so it is very likely wrong for at least one combination.
`npm run verify:references` (which checks *every* combination, not a sampled seed) catches this
immediately as a normal reference-check failure — it is a real authoring mistake, not a special
case to detect separately. (An earlier version of this section said placeholders inside an
`expr` were substituted; `resolveTaskParams` has never substituted checks, so they are not.)

For a parameterized `fix`, the verification also runs the broken program for **every**
combination and every case, with that case's input and checks: each variant must fail somewhere,
or the student given that variant would start from a program that already passes.

Keep parameter spaces small and every combination valid. A range that can produce a division by
zero or a negative square root will produce it, in a graded session, for exactly one student.
`lib/seed/params.ts`'s `enumerateParamCombinations` throws past 500 combinations rather than
silently taking a long time to verify or publish.

Placeholders also work in a grid task's world (`payload.grid`), where a coordinate or the start
direction may be a `{name}` — see "Grid", "Parameterized worlds".

Worked examples in `content/`: `g7-code-turtle-star-variant` (turtle `code`),
`g7-grid-own-battery` (a grid world), `g7-fill-polygon-variant` (turtle `fill`: the number of
sides) and `g8-fix-discount-variant` (console `fix` with `matches_reference`: the percentage).

**Not built**: an authoring UI — a parameterized task is hand-authored JSON in
`content/seed-tasks/`, the same way `cases` started (docs/TASKS.md); `params` on `predict` (its
expected answer is the shown program's output, which would have to be computed per variant at
publish time — there is no server-side Python to do it on request); placeholders in a `fix` or
`fill` grid world. `/practice` has no session or student identity, so a parameterized task must
only ever be assigned to a session, never opened there.

## Randomness and determinism

Grade 9 uses the `random` module. The runner seeds it from `RunOptions.randomSeed` when one is
given, so a run can be reproduced; without one the seed is random. **No check passes a seed**:
the student's run and the reference's run each get their own random numbers, so their outputs
differ and `matches_reference` cannot check a random program (see AI_CONTEXT.md, Gotchas).

A task whose answer genuinely depends on randomness is therefore checked by what must hold for
*any* numbers: `expr` on variables the prompt names (`len(rolls) == 30`,
`heads == flips.count('орел')`, a winner consistent with the two scores), `uses`, or
`shape_props` — never by an exact expected value. The grade 9 random tasks are all built so.

## Worked examples

### Grade 8 — BMI (input-driven)

```json
{
  "type": "code",
  "payload": { "type": "code", "surface": "console",
               "prompt": "Прочитай вагу і зріст, обчисли ІМТ і виведи його.",
               "starter": "" },
  "cases": [
    { "label": "звичайний випадок", "stdin": ["70", "1.75"],
      "checks": [{ "kind": "number_close", "value": 22.86, "tol": 0.05, "which": "last" }] },
    { "label": "менша вага", "stdin": ["50", "1.60"], "hidden": true,
      "checks": [{ "kind": "number_close", "value": 19.53, "tol": 0.05, "which": "last" }] }
  ],
  "checks": [],
  "reference": { "code": "w = float(input())\nh = float(input())\nprint(w / h ** 2)" }
}
```

No check touches prompt text. A student who prints «Введіть вагу:» and one who prints nothing
both pass.

### Grade 7 — square (turtle)

```json
{
  "type": "code",
  "payload": { "type": "code", "surface": "turtle",
               "prompt": "Намалюй квадрат зі стороною 100.", "starter": "import turtle\n" },
  "checks": [
    { "kind": "shape_equals", "normalize": ["translate", "rotate"] },
    { "kind": "shape_props", "closed": true, "segmentCount": 4,
      "message": "Фігура має складатися з чотирьох сторін." }
  ],
  "reference": { "code": "import turtle\nfor i in range(4):\n    turtle.forward(100)\n    turtle.right(90)" }
}
```

A student who writes four `forward`/`left(270)` pairs passes. One who draws a rectangle fails on
`shape_equals` with a picture that visibly differs from the translucent target.

### Grade 7 — Parsons, loop

```json
{
  "type": "parsons",
  "payload": { "type": "parsons", "indentMode": "given",
               "prompt": "Склади програму, що малює трикутник.",
               "lines": [
                 { "text": "import turtle", "indent": 0 },
                 { "text": "for i in range(3):", "indent": 0 },
                 { "text": "turtle.forward(100)", "indent": 1 },
                 { "text": "turtle.right(120)", "indent": 1 }
               ],
               "distractors": ["turtle.right(90)"] },
  "checks": [{ "kind": "order_equals", "lines": [0, 1, 2, 3] }]
}
```

No execution, no syntax errors possible, instant feedback. This is the entry point for a
reluctant student and should be the first task of most topics.
