/** Skulpt's exception object → the engine-neutral `PyError`. */
import type { SkulptException, SkulptGlobal, SkulptPyObject } from './skulpt.d';
import type { PyError } from './types';

/**
 * A JavaScript error out of Skulpt's own code, which Skulpt wraps in an
 * `ExternalError` whose text is `RangeError: Invalid string length`. The real
 * type is what a rule in lib/errors/ can match on.
 */
const NATIVE = /^(\w*Error): ([\s\S]*)$/;

export function describeError(Sk: SkulptGlobal, error: unknown): PyError {
  const e = error as SkulptException;
  let message = '';
  const args = e.args?.v;
  if (args && args.length > 0) {
    const first = Sk.ffi.remapToJs(args[0] as SkulptPyObject);
    message = typeof first === 'string' ? first : String(first);
  }
  if (!message) {
    message = String(e);
  }
  let type = e.tp$name ?? 'Error';
  const native = type === 'ExternalError' ? NATIVE.exec(message) : null;
  if (native) {
    [, type, message] = native;
  }
  const frame = e.traceback?.[0];
  return {
    type,
    message,
    line: frame?.lineno ?? null,
    col: frame?.colno ?? null
  };
}
