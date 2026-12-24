/**
 * Converts a finished program's global scope into plain JS values, for
 * `var_equals`. Restricted to data Python considers simple — numbers,
 * strings, booleans, None, and lists/tuples/dicts of those, recursively —
 * because a function, a class, or an imported module is not a value a task
 * can meaningfully compare against, and leaking one out of the worker would
 * hand the checker a Skulpt internal it has no business holding.
 *
 * Only reachable after a run that completed without throwing: `module.$d` is
 * this file's whole input, and a run that raised never resolves with a
 * module to read it from.
 *
 * A value too large to be worth comparing — a list of a million numbers left
 * over from an experiment — is left out like a function is, because copying it
 * to the page is what would hang.
 */
import { MAX_STDOUT_CHARS, MAX_VAR_ITEMS } from './limits';
import type { PyValue } from './types';
import type { SkulptGlobal, SkulptModule, SkulptPyObject } from './skulpt.d';

declare const Sk: SkulptGlobal;

const DUNDER = /^__.*__$/;
const SIMPLE_TYPES = new Set(['bool', 'int', 'float', 'str']);
const MAX_DEPTH = 6;

/** How many more items this variable may still hand over: its own, so one huge list costs no other variable its place. */
interface Budget {
  items: number;
}

/**
 * Skulpt stores a global under `<name>_$rw$` when `<name>` collides with a
 * JS reserved word or an Object/Function prototype member (`name`, `length`,
 * `constructor`, `for`, …) — see `fixReserved` in Skulpt's compiler. `$` is
 * not a legal character in a Python identifier, so the suffix can never
 * belong to the name itself and stripping it is always safe.
 */
function unmangle(name: string): string {
  return name.endsWith('_$rw$') ? name.slice(0, -'_$rw$'.length) : name;
}

function convertValue(value: SkulptPyObject, depth: number, budget: Budget): PyValue | undefined {
  const tpName = (value as { 'tp$name'?: string })['tp$name'];
  if (tpName === 'NoneType') {
    return null;
  }
  if (tpName !== undefined && SIMPLE_TYPES.has(tpName)) {
    const plain = Sk.ffi.remapToJs(value) as PyValue;
    return typeof plain === 'string' && plain.length > MAX_STDOUT_CHARS ? undefined : plain;
  }
  if (depth >= MAX_DEPTH) {
    return undefined;
  }
  if (tpName === 'list' || tpName === 'tuple') {
    const items = (value as { v: SkulptPyObject[] }).v ?? [];
    budget.items -= items.length;
    if (budget.items < 0) return undefined;
    const converted: PyValue[] = [];
    for (const item of items) {
      const c = convertValue(item, depth + 1, budget);
      if (c === undefined) return undefined;
      converted.push(c);
    }
    return converted;
  }
  if (tpName === 'dict') {
    const dict = value as unknown as { $items(): [SkulptPyObject, SkulptPyObject][] };
    const out: Record<string, PyValue> = {};
    const entries = dict.$items();
    budget.items -= entries.length;
    if (budget.items < 0) return undefined;
    for (const [key, val] of entries) {
      const jsKey = Sk.ffi.remapToJs(key);
      if (typeof jsKey !== 'string' && typeof jsKey !== 'number') return undefined;
      const converted = convertValue(val, depth + 1, budget);
      if (converted === undefined) return undefined;
      out[String(jsKey)] = converted;
    }
    return out;
  }
  // A function, a class, an instance, an imported module — not exposed.
  return undefined;
}

/** Every module-level name that holds a plain value, skipping dunders. */
export function extractVars(module: SkulptModule): Record<string, PyValue> {
  const vars: Record<string, PyValue> = {};
  for (const name of Object.keys(module.$d)) {
    if (DUNDER.test(name)) continue;
    const converted = convertValue(module.$d[name], 0, { items: MAX_VAR_ITEMS });
    if (converted !== undefined) {
      vars[unmangle(name)] = converted;
    }
  }
  return vars;
}
