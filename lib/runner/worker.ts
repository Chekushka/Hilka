/**
 * The only place Python executes. Never the main thread — a runaway loop must
 * not be able to freeze the editor the student is typing into.
 *
 * Skulpt is loaded with importScripts because it is a UMD bundle with no module
 * build; scripts/sync-skulpt.mjs copies it out of node_modules into public/.
 */
import { buildExprEpilogue, createExprRecorder, EXPR_MODULE_PATH, EXPR_MODULE_SOURCE } from './modules/expr-recorder';
import { RANDOM_MODULE_PATH, RANDOM_MODULE_SOURCE } from './modules/random';
import { createRobotRecorder, ROBOT_MODULE_PATH, ROBOT_MODULE_SOURCE, robotRun } from './modules/robot';
import { patchStrUnicode } from './modules/str-unicode';
import { createRecorder, TURTLE_MODULE_PATH, TURTLE_MODULE_SOURCE } from './modules/turtle';
import { skulptToAst } from './ast';
import { MAX_STDOUT_CHARS } from './limits';
import { suspensionLine, type SuspensionFrame } from './suspension-line';
import { describeError } from './describe-error';
import { extractVars } from './py-values';
import type { SkulptException, SkulptGlobal, SkulptModule } from './skulpt.d';
import type { DoneMessage, FromWorker, ToWorker } from './protocol';
import type { PyError, PyValue, StopReason } from './types';

declare const Sk: SkulptGlobal;

const scope = self as unknown as {
  importScripts: (...urls: string[]) => void;
  __turtle__: ReturnType<typeof createRecorder>;
  __robot__: ReturnType<typeof createRobotRecorder>;
  __randomSeed__: number;
  __exprRecorder__: ReturnType<typeof createExprRecorder>;
};

try {
  scope.importScripts('/runner/skulpt.min.js', '/runner/skulpt-stdlib.js');
} catch (error) {
  // Said out loud: the bundler evaluates this module inside a promise, so the
  // page's `worker.onerror` never hears of an exception thrown here.
  post({ type: 'crashed', message: String(error) });
  throw error;
}

let recorder = createRecorder();
scope.__turtle__ = recorder;

let robotRecorder = createRobotRecorder();
scope.__robot__ = robotRecorder;

let exprRecorder = createExprRecorder();
scope.__exprRecorder__ = exprRecorder;

// Replacing the modules before execution is what makes the stubs the thing
// `import turtle` and `import random` resolve to.
Sk.builtinFiles.files[TURTLE_MODULE_PATH] = TURTLE_MODULE_SOURCE;
Sk.builtinFiles.files[RANDOM_MODULE_PATH] = RANDOM_MODULE_SOURCE;
Sk.builtinFiles.files[EXPR_MODULE_PATH] = EXPR_MODULE_SOURCE;
Sk.builtinFiles.files[ROBOT_MODULE_PATH] = ROBOT_MODULE_SOURCE;

// Skulpt's letter and case predicates are ASCII-only; Ukrainian text needs
// CPython's Unicode behaviour (modules/str-unicode.ts).
patchStrUnicode(Sk);

// A parse can arrive before the first run; the parser reads the language
// version from the configuration, which otherwise defaults to Python 2.
Sk.configure({ __future__: Sk.python3 });

let pendingInput: ((value: string) => void) | null = null;
/** Line of the `input()` call now suspending — see suspension-line.ts. */
let inputLine: number | null = null;

function post(message: FromWorker): void {
  (self as unknown as { postMessage: (m: FromWorker) => void }).postMessage(message);
}

function read(path: string): string {
  const file = Sk.builtinFiles.files[path];
  if (file === undefined) {
    throw new Error(`File not found: '${path}'`);
  }
  return file;
}

function isTimeout(error: unknown): boolean {
  return (error as SkulptException)?.tp$name === 'TimeLimitError';
}

async function handleRun(request: Extract<ToWorker, { type: 'run' }>): Promise<void> {
  recorder = createRecorder();
  scope.__turtle__ = recorder;

  robotRecorder = createRobotRecorder(request.grid ?? undefined);
  scope.__robot__ = robotRecorder;

  exprRecorder = createExprRecorder();
  scope.__exprRecorder__ = exprRecorder;

  const code = request.code + buildExprEpilogue(request.exprs);
  const queue = request.stdin.slice();
  let inputsConsumed = 0;
  let stdout = '';
  let inputWaitMs = 0;
  let tooMuchOutput = false;

  Sk.configure({
    output(text: string) {
      const chunk = text.slice(0, MAX_STDOUT_CHARS - stdout.length);
      if (chunk.length > 0) {
        stdout += chunk;
        post({ type: 'stdout', id: request.id, chunk });
      }
      if (chunk.length < text.length) {
        tooMuchOutput = true;
        // The clock runs out too, so an `except:` in the program cannot carry on.
        Sk.execStart = new Date(0);
        throw new Sk.builtin.TimeLimitError('Program exceeded output limit.');
      }
    },
    read,
    inputfunTakesPrompt: true,
    inputfun(prompt?: string) {
      if (request.mode === 'headless') {
        if (queue.length === 0) {
          throw new Sk.builtin.EOFError('EOF when reading a line');
        }
        inputsConsumed += 1;
        return queue.shift() as string;
      }
      const started = Date.now();
      inputLine = null;
      // Posted after the current synchronous unwind: the suspension this
      // promise turns into reaches the handler below first, and that handler
      // is what knows the line.
      void Promise.resolve().then(() =>
        post({ type: 'input-request', id: request.id, prompt: prompt ?? '', line: inputLine })
      );
      return new Promise<string>((resolve) => {
        pendingInput = (value: string) => {
          const waited = Date.now() - started;
          inputWaitMs += waited;
          // The limit is wall-clock, so a slow typist would otherwise be charged
          // for thinking time and told their program stopped responding. That is
          // the worst false positive this product can produce.
          Sk.execStart = new Date(Number(Sk.execStart) + waited);
          inputsConsumed += 1;
          pendingInput = null;
          resolve(value);
        };
      });
    },
    execLimit: request.timeoutMs,
    killableWhile: true,
    killableFor: true,
    __future__: Sk.python3
  });

  // The replaced random module reads its seed from here when it is imported.
  // Headless runs are reproducible; interactive runs are genuinely random,
  // because a dice game that always rolls the same number teaches the wrong
  // thing.
  scope.__randomSeed__ =
    request.randomSeed ?? Math.floor(Math.random() * 0xffffffff);

  const started = Date.now();
  let error: PyError | null = null;
  let timedOut = false;
  let vars: Record<string, PyValue> = {};
  try {
    const finished = await Sk.misceval.asyncToPromise(
      () => Sk.importMainWithBody('<stdin>', false, code, true),
      {
        // Only observes: returning nothing leaves the promise to Skulpt.
        'Sk.promise': (suspension: SuspensionFrame) => {
          inputLine = suspensionLine(suspension);
          return undefined;
        }
      }
    );
    // Only reachable once the program — the epilogue included — ran to
    // completion, so a raised exception never leaves stale vars behind.
    vars = extractVars(finished as SkulptModule);
  } catch (caught) {
    timedOut = isTimeout(caught);
    error = describeError(Sk, caught);
  }

  const exprResults: Record<string, boolean> = {};
  request.exprs.forEach((expr, index) => {
    if (index in exprRecorder.results) {
      exprResults[expr] = exprRecorder.results[index];
    }
  });

  // Read from the flags, not from the exception: a program may have caught that one and ended.
  const stopReason: StopReason | null = tooMuchOutput
    ? 'output'
    : recorder.full
      ? 'drawing'
      : timedOut
        ? 'time'
        : null;

  const done: DoneMessage = {
    type: 'done',
    id: request.id,
    stdout,
    error,
    drawing: recorder.segments,
    dots: recorder.dots,
    grid: robotRun(robotRecorder),
    timedOut: stopReason !== null,
    stopReason,
    inputsConsumed,
    elapsedMs: Date.now() - started - inputWaitMs,
    vars,
    exprResults
  };
  post(done);
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'run') {
    handleRun(message).catch((error: unknown) => post({ type: 'crashed', message: String(error) }));
  } else if (message.type === 'parse') {
    // Synchronous and side-effect free, so it can answer between a run's
    // suspensions without disturbing the run.
    post({ type: 'parsed', id: message.id, result: skulptToAst(Sk, message.code) });
  } else if (message.type === 'ping') {
    post({ type: 'pong' });
  } else if (message.type === 'input' && pendingInput) {
    pendingInput(message.value);
  }
};

post({ type: 'ready' });
