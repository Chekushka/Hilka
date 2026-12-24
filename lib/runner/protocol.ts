/** Messages between the adapter on the main thread and the worker. */
import type { Dot, GridRun, GridWorld, ParseResult, PyError, PyValue, Segment, StopReason } from './types';

export interface RunRequest {
  type: 'run';
  id: number;
  code: string;
  mode: 'interactive' | 'headless';
  stdin: string[];
  timeoutMs: number;
  randomSeed: number | null;
  exprs: string[];
  grid: GridWorld | null;
}

export interface InputResponse {
  type: 'input';
  id: number;
  value: string;
}

export interface ParseRequest {
  type: 'parse';
  id: number;
  code: string;
}

/** Is the worker still able to answer? Sent when a run is long past its limit. */
export interface PingRequest {
  type: 'ping';
}

export type ToWorker = RunRequest | InputResponse | ParseRequest | PingRequest;

export interface ReadyMessage {
  type: 'ready';
}

/** The engine did not load, or broke outside any program: nothing more will come from this worker. */
export interface CrashedMessage {
  type: 'crashed';
  message: string;
}

export interface StdoutMessage {
  type: 'stdout';
  id: number;
  chunk: string;
}

export interface InputRequestMessage {
  type: 'input-request';
  id: number;
  prompt: string;
  /** The program line whose `input()` is waiting, or null if it could not be found. */
  line: number | null;
}

export interface DoneMessage {
  type: 'done';
  id: number;
  stdout: string;
  error: PyError | null;
  drawing: Segment[];
  dots: Dot[];
  grid: GridRun | null;
  timedOut: boolean;
  stopReason: StopReason | null;
  inputsConsumed: number;
  elapsedMs: number;
  vars: Record<string, PyValue>;
  exprResults: Record<string, boolean>;
}

export interface ParsedMessage {
  type: 'parsed';
  id: number;
  result: ParseResult;
}

export interface PongMessage {
  type: 'pong';
}

export type FromWorker =
  | ReadyMessage
  | CrashedMessage
  | StdoutMessage
  | InputRequestMessage
  | DoneMessage
  | ParsedMessage
  | PongMessage;
