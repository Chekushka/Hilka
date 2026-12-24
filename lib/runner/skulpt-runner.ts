/**
 * The Skulpt adapter. The only implementation of PythonRunner today; the
 * interface exists so it does not have to be the only one forever.
 */
import { WATCHDOG_GRACE_MS, WATCHDOG_PING_MS } from './limits';
import type { FromWorker, RunRequest, ToWorker } from './protocol';
import type { ParseResult, PythonRunner, RunOptions, RunResult, StopReason } from './types';

const DEFAULT_TIMEOUT_MS = 5000;

interface Pending {
  resolve: (result: RunResult) => void;
  reject: (error: Error) => void;
  options: RunOptions;
  /** What the program has printed so far: all that is left of a run whose worker has to be ended. */
  stdout: string;
  timeoutMs: number;
  /** Set while the program is running, unset while it waits in `input()`. */
  watchdog: ReturnType<typeof setTimeout> | null;
  /** When the watchdog was last started, and the running time counted before that. */
  since: number;
  ranMs: number;
  /** The worker answered the watchdog's ping. */
  answered: boolean;
}

export class SkulptRunner implements PythonRunner {
  private worker: Worker | null = null;
  private pending: Pending | null = null;
  /** Keyed by request id: parses are independent of the one run in flight. */
  private parses = new Map<number, { resolve: (result: ParseResult) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private ready: Promise<void> | null = null;
  private markReady: (() => void) | null = null;
  private markFailed: ((error: Error) => void) | null = null;

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }
    this.ready = new Promise<void>((resolve, reject) => {
      this.markReady = resolve;
      this.markFailed = reject;
    });
    // Whoever waits on it still sees the failure; this only keeps one nobody waits on from being reported as unhandled.
    this.ready.catch(() => undefined);
    const worker = new Worker(new URL('./worker.ts', import.meta.url));
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      // A terminated worker's last message can still be on its way.
      if (this.worker === worker) this.receive(event.data);
    };
    worker.onerror = (event) => {
      if (this.worker === worker) this.fail(new Error(event.message || 'The Python worker failed to load'));
    };
    this.worker = worker;
    return worker;
  }

  /**
   * The worker is gone: its script or Skulpt did not load, or it crashed.
   * Everything waiting on it is told, and the next call starts a new one.
   */
  private fail(error: Error): void {
    const pending = this.pending;
    if (pending) this.unwatch(pending);
    const markFailed = this.markFailed;
    this.pending = null;
    this.dispose();
    markFailed?.(error);
    pending?.reject(error);
  }

  /**
   * The program's own limit (`Sk.execLimit`) is checked between its steps, so
   * one step that never ends keeps the worker busy for good. This clock is on
   * the page: it starts when the engine takes the run, stands still during
   * `input()`, and ends the worker when the limit is long over.
   */
  private watch(pending: Pending): void {
    this.unwatch(pending);
    pending.since = Date.now();
    pending.watchdog = setTimeout(() => {
      // A page that was itself busy, or a computer that slept, may have the
      // result waiting in its queue: the ping's delay lets it arrive first.
      pending.answered = false;
      this.worker?.postMessage({ type: 'ping' } satisfies ToWorker);
      pending.watchdog = setTimeout(() => {
        // A worker that still answers is not frozen, only asleep in time.sleep().
        this.stop(pending.answered ? 'time' : 'frozen');
      }, WATCHDOG_PING_MS);
    }, Math.max(0, pending.timeoutMs + WATCHDOG_GRACE_MS - pending.ranMs));
  }

  private unwatch(pending: Pending): void {
    if (pending.watchdog === null) return;
    clearTimeout(pending.watchdog);
    pending.watchdog = null;
    pending.ranMs += Date.now() - pending.since;
  }

  warmUp(): Promise<void> {
    this.ensureWorker();
    return this.ready ?? Promise.resolve();
  }

  private receive(message: FromWorker): void {
    if (message.type === 'ready') {
      this.markReady?.();
      this.markReady = null;
      this.markFailed = null;
      return;
    }
    if (message.type === 'crashed') {
      this.fail(new Error(message.message));
      return;
    }
    if (message.type === 'parsed') {
      this.parses.get(message.id)?.resolve(message.result);
      this.parses.delete(message.id);
      return;
    }
    if (!this.pending) {
      return;
    }
    const pending = this.pending;
    if (message.type === 'pong') {
      pending.answered = true;
      return;
    }
    if (message.type === 'stdout') {
      pending.stdout += message.chunk;
      pending.options.onStdout?.(message.chunk);
      return;
    }
    if (message.type === 'input-request') {
      const ask = pending.options.onInputRequest;
      if (!ask) {
        // Nothing is listening, so answering with an empty line beats hanging
        // until the timeout with no explanation.
        this.worker?.postMessage({ type: 'input', id: message.id, value: '' } satisfies ToWorker);
        return;
      }
      this.unwatch(pending);
      void ask(message.prompt, message.line).then((value) => {
        // Answered after the run was stopped: the question is gone with it.
        if (this.pending !== pending) return;
        this.watch(pending);
        this.worker?.postMessage({ type: 'input', id: message.id, value } satisfies ToWorker);
      });
      return;
    }
    this.unwatch(pending);
    this.pending = null;
    pending.resolve({
      stdout: message.stdout,
      error: message.error,
      drawing: message.drawing,
      dots: message.dots,
      grid: message.grid,
      timedOut: message.timedOut,
      stopReason: message.stopReason,
      inputsConsumed: message.inputsConsumed,
      elapsedMs: message.elapsedMs,
      vars: message.vars,
      exprResults: message.exprResults
    });
  }

  run(code: string, options: RunOptions): Promise<RunResult> {
    if (this.pending) {
      return Promise.reject(new Error('A run is already in progress'));
    }
    const worker = this.ensureWorker();
    const request: RunRequest = {
      type: 'run',
      id: this.nextId++,
      code,
      mode: options.mode,
      stdin: options.stdin ?? [],
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      randomSeed: options.randomSeed ?? null,
      exprs: options.exprs ?? [],
      grid: options.grid ?? null
    };
    return new Promise<RunResult>((resolve, reject) => {
      const pending: Pending = {
        resolve,
        reject,
        options,
        stdout: '',
        timeoutMs: request.timeoutMs,
        watchdog: null,
        since: 0,
        ranMs: 0,
        answered: false
      };
      this.pending = pending;
      worker.postMessage(request satisfies ToWorker);
      // Loading the engine is not the program's time. A failed load is reported by `fail`.
      this.ready?.then(
        () => {
          if (this.pending === pending) this.watch(pending);
        },
        () => undefined
      );
    });
  }

  async parse(code: string): Promise<ParseResult> {
    const worker = this.ensureWorker();
    await this.ready;
    const id = this.nextId++;
    return new Promise<ParseResult>((resolve, reject) => {
      this.parses.set(id, { resolve, reject });
      worker.postMessage({ type: 'parse', id, code } satisfies ToWorker);
    });
  }

  cancel(): void {
    this.stop('user');
  }

  /**
   * Hard stop. Sk.execLimit handles a runaway loop cooperatively; this is for
   * when that is not enough, and costs a worker restart (~80 ms) — begun at
   * once, so the student's next Run does not wait for it.
   */
  private stop(stopReason: StopReason): void {
    if (!this.pending) {
      return;
    }
    const pending = this.pending;
    this.unwatch(pending);
    this.pending = null;
    this.dispose();
    // No connection right now is not this run's problem; the next call tries again and says so.
    this.warmUp().catch(() => undefined);
    pending.resolve({
      stdout: pending.stdout,
      error: null,
      drawing: [],
      dots: [],
      grid: null,
      timedOut: true,
      stopReason,
      inputsConsumed: 0,
      elapsedMs: pending.ranMs,
      vars: {},
      exprResults: {}
    });
  }

  dispose(): void {
    if (this.pending) this.unwatch(this.pending);
    // A parse cut off by a restart can never be answered. Rejecting, not
    // resolving as a failed parse: that would read as "unparseable" and let
    // the file skip the linter.
    this.parses.forEach(({ reject }) => reject(new Error('Runner restarted during parse')));
    this.parses.clear();
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.markReady = null;
    this.markFailed = null;
  }
}
